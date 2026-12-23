// Qualification harness only. Compile against the exact Ollama build headers
// and import library; never assume upstream master is ABI-compatible.
#include "llama.h"
#include <cstdint>
#include <cstring>
#include <iostream>
#include <limits>
#include <string>
#include <vector>
#ifdef _WIN32
#include <io.h>
#include <fcntl.h>
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <dlfcn.h>
#endif

using BackendInitFn = void (*)();
using ModelParamsFn = llama_model_params (*)();
using ModelLoadFn = llama_model * (*)(const char *, llama_model_params);
using ModelVocabFn = const llama_vocab * (*)(const llama_model *);
using ModelFreeFn = void (*)(llama_model *);
using TokenizeFn = int32_t (*)(const llama_vocab *, const char *, int32_t,
    llama_token *, int32_t, bool, bool);
using BackendFreeFn = void (*)();

static bool valid_utf8(const char *text, size_t size) {
    size_t i = 0;
    while (i < size) {
        const unsigned char c = static_cast<unsigned char>(text[i]);
        if (c <= 0x7f) { ++i; continue; }
        size_t width;
        uint32_t min;
        if (c >= 0xc2 && c <= 0xdf) { width = 2; min = 0x80; }
        else if (c >= 0xe0 && c <= 0xef) { width = 3; min = 0x800; }
        else if (c >= 0xf0 && c <= 0xf4) { width = 4; min = 0x10000; }
        else return false;
        if (i + width > size) return false;
        uint32_t cp = c & (width == 2 ? 0x1f : width == 3 ? 0xf : 0x7);
        for (size_t j = 1; j < width; ++j) {
            const unsigned char x = static_cast<unsigned char>(text[i+j]);
            if ((x & 0xc0) != 0x80) return false;
            cp = (cp << 6) | (x & 0x3f);
        }
        if (cp < min) return false;
        if (cp >= 0xd800 && cp <= 0xdfff) return false;
        if (cp > 0x10ffff) return false;
        i += width;
    }
    return true;
}

static void print_tokens(int32_t count, const std::vector<llama_token>& tokens) {
    std::cout << "{\"tokenCount\":" << count << ",\"tokenIds\":[";
    for (int32_t i = 0; i < count; ++i) {
        if (i) std::cout << ',';
        std::cout << tokens[i];
    }
    std::cout << "]}";
}

int main(int argc, char **argv) {
    if (argc != 3) return 2;
#ifdef _WIN32
    if (_setmode(_fileno(stdin), _O_BINARY) == -1) return 2;
#endif
    constexpr size_t max_input_bytes = 16777216;
    std::string input;
    char buffer[16384];
    while (std::cin) {
        std::cin.read(buffer, sizeof(buffer));
        const auto count = static_cast<size_t>(std::cin.gcount());
        if (count > max_input_bytes - input.size()) return 2;
        input.append(buffer, count);
    }
    if (std::cin.bad() || !std::cin.eof() || !valid_utf8(input.data(), input.size())) return 2;

#ifdef _WIN32
    HMODULE library = LoadLibraryA(argv[1]);
    if (!library) return 5;
#define MAX2_SYM(type, name) reinterpret_cast<type>(GetProcAddress(library, #name))
#else
    void *library = dlopen(argv[1], RTLD_NOW | RTLD_LOCAL);
    if (!library) return 5;
#define MAX2_SYM(type, name) reinterpret_cast<type>(dlsym(library, #name))
#endif

    auto backend_init = MAX2_SYM(BackendInitFn, llama_backend_init);
    auto model_params = MAX2_SYM(ModelParamsFn, llama_model_default_params);
    auto model_load = MAX2_SYM(ModelLoadFn, llama_model_load_from_file);
    auto model_vocab = MAX2_SYM(ModelVocabFn, llama_model_get_vocab);
    auto model_free = MAX2_SYM(ModelFreeFn, llama_model_free);
    auto tokenize = MAX2_SYM(TokenizeFn, llama_tokenize);
    auto backend_free = MAX2_SYM(BackendFreeFn, llama_backend_free);
    if (!backend_init || !model_params || !model_load || !model_vocab || !model_free || !tokenize) {
#ifdef _WIN32
        FreeLibrary(library);
#else
        dlclose(library);
#endif
        return 6;
    }

    backend_init();
    llama_model_params params = model_params();
    params.vocab_only = true;
    params.n_gpu_layers = 0;
    llama_model *model = model_load(argv[2], params);
    if (!model) {
        if (backend_free) backend_free();
#ifdef _WIN32
        FreeLibrary(library);
#else
        dlclose(library);
#endif
        return 3;
    }
    const llama_vocab *vocab = model_vocab(model);
    if (!vocab) {
        model_free(model);
        if (backend_free) backend_free();
#ifdef _WIN32
        FreeLibrary(library);
#else
        dlclose(library);
#endif
        return 3;
    }

    const int32_t size = static_cast<int32_t>(input.size());
    int32_t special_needed = tokenize(vocab, input.data(), size, nullptr, 0, true, true);
    int32_t plain_needed = tokenize(vocab, input.data(), size, nullptr, 0, false, false);
    constexpr int32_t max_output_tokens = 1048576;
    if (special_needed == std::numeric_limits<int32_t>::min() ||
        plain_needed == std::numeric_limits<int32_t>::min() ||
        special_needed < -max_output_tokens || special_needed > max_output_tokens ||
        plain_needed < -max_output_tokens || plain_needed > max_output_tokens) {
        model_free(model);
        if (backend_free) backend_free();
#ifdef _WIN32
        FreeLibrary(library);
#else
        dlclose(library);
#endif
        return 4;
    }
    const bool specialNegative = special_needed < 0;
    const bool plainNegative = plain_needed < 0;
    const int32_t specialCount = specialNegative ? -special_needed : special_needed;
    const int32_t plainCount = plainNegative ? -plain_needed : plain_needed;
    std::vector<llama_token> special(static_cast<size_t>(specialCount));
    std::vector<llama_token> plain(static_cast<size_t>(plainCount));
    const int32_t specialActual = tokenize(vocab, input.data(), size, special.data(),
        static_cast<int32_t>(special.size()), true, true);
    const int32_t plainActual = tokenize(vocab, input.data(), size, plain.data(),
        static_cast<int32_t>(plain.size()), false, false);
    if (specialActual < 0 || plainActual < 0 ||
        specialActual != specialCount || plainActual != plainCount) {
        model_free(model);
        if (backend_free) backend_free();
#ifdef _WIN32
        FreeLibrary(library);
#else
        dlclose(library);
#endif
        return 4;
    }
    std::cout << "{\"special\":";
    print_tokens(specialActual, special);
    std::cout << ",\"plain\":";
    print_tokens(plainActual, plain);
    std::cout << ",\"utf8\":true}\n";

    model_free(model);
    if (backend_free) backend_free();
#ifdef _WIN32
    FreeLibrary(library);
#else
    dlclose(library);
#endif
    return 0;
}
