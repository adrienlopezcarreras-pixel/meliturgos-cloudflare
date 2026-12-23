// Qualification harness only. Compile against the exact Ollama build headers
// and import library; never assume upstream master is ABI-compatible.
#include "llama.h"
#include <iostream>
#include <iterator>
#include <limits>
#include <memory>
#include <string>
#include <vector>

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    const std::string input((std::istreambuf_iterator<char>(std::cin)), {});
    if (std::cin.bad() || input.size() > 16777216) return 2;
    llama_backend_init();
    auto params = llama_model_default_params();
    params.vocab_only = true;
    params.n_gpu_layers = 0;
    std::unique_ptr<llama_model, decltype(&llama_model_free)> model(
        llama_model_load_from_file(argv[1], params), llama_model_free);
    if (!model) return 3;
    const auto *vocab = llama_model_get_vocab(model.get());
    if (!vocab) return 3;
    const auto size = static_cast<int32_t>(input.size());
    const auto needed = llama_tokenize(vocab, input.data(), size, nullptr, 0, true, true);
    if (needed > 0 || needed == std::numeric_limits<int32_t>::min()) return 4;
    std::vector<llama_token> tokens(static_cast<size_t>(-needed));
    const auto actual = llama_tokenize(vocab, input.data(), size, tokens.data(),
        static_cast<int32_t>(tokens.size()), true, true);
    if (actual < 0 || actual != -needed) return 4;
    std::cout << "{\"tokenCount\":" << actual << ",\"tokenIds\":[";
    for (int32_t i = 0; i < actual; ++i) {
        if (i) std::cout << ',';
        std::cout << tokens[i];
    }
    std::cout << "]}\n";
    return 0;
}
