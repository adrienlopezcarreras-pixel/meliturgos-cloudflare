import hashlib
import importlib.util
import tempfile
import unittest
from pathlib import Path

PATH = Path(__file__).resolve().parents[1] / "scripts" / "max2-physical-inventory.py"
spec = importlib.util.spec_from_file_location("max2_physical_inventory", PATH)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class PhysicalInventoryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        paths = {}
        for name in ("executable", "dll", "gguf"):
            path = Path(self.tmp.name) / name
            path.write_bytes(name.encode())
            paths[name] = str(path)
            paths[name + "_sha"] = hashlib.sha256(name.encode()).hexdigest()
        self.args = dict(source_sha="a" * 40, actual_source_sha="a" * 40,
                         model="qwen2.5-coder:7b", model_digest="b" * 64,
                         ollama_version="0.40.25", **paths)
        self.responses = {
            "version": {"version": "0.40.25"},
            "tags": {"models": [{"name": self.args["model"], "digest": "b" * 64}]},
            "show": {"template": "system\n{{ .Prompt }}\n"},
            "ps": {"models": [{"name": self.args["model"], "digest": "b" * 64,
                                "context_length": 2048}]},
        }
        self.calls = []

    def fetch(self, route, payload=None):
        self.calls.append((route, payload))
        return self.responses[route]

    def run_inventory(self):
        return module.inventory(**self.args, fetch=self.fetch)

    def test_inventory_remains_non_authorizing_and_uses_only_readonly_routes(self):
        result = self.run_inventory()
        self.assertEqual(result["allocation"], {"status": "OBSERVED", "context_tokens": 2048})
        self.assertEqual(result["source_sha"], self.args["source_sha"])
        self.assertFalse(result["operational_qualification"])
        self.assertFalse(result["preflight_authorized"])
        self.assertFalse(result["inference_performed"])
        self.assertEqual([x[0] for x in self.calls], ["version", "tags", "show", "ps"])
        self.assertEqual(self.calls[2][1], {"model": self.args["model"]})
        self.assertNotIn("system\n", str(result))

    def test_cold_model_does_not_invent_an_allocation(self):
        self.responses["ps"]["models"] = []
        self.assertEqual(self.run_inventory()["allocation"]["status"], "NOT_OBSERVED")

    def test_wrong_file_source_version_and_model_fail(self):
        for key in ("executable_sha", "dll_sha", "gguf_sha", "actual_source_sha"):
            with self.subTest(key=key):
                original = self.args[key]
                self.args[key] = "f" * len(original)
                with self.assertRaises(ValueError):
                    self.run_inventory()
                self.args[key] = original
        self.responses["version"]["version"] = "0.1.0"
        with self.assertRaisesRegex(ValueError, "OLLAMA_VERSION_MISMATCH"):
            self.run_inventory()
        self.responses["version"]["version"] = "0.40.25"
        self.responses["tags"]["models"][0]["digest"] = "c" * 64
        with self.assertRaisesRegex(ValueError, "MODEL_DIGEST_MISMATCH"):
            self.run_inventory()

    def test_invalid_or_mismatched_resident_and_template_fail(self):
        row = self.responses["ps"]["models"][0]
        for key, value in (("digest", "c" * 64), ("context_length", True)):
            with self.subTest(key=key):
                old = row[key]
                row[key] = value
                with self.assertRaises(ValueError):
                    self.run_inventory()
                row[key] = old
        self.responses["show"]["template"] = ""
        with self.assertRaisesRegex(ValueError, "TEMPLATE_UNAVAILABLE"):
            self.run_inventory()

    def test_only_allowlisted_local_routes_and_no_redirects(self):
        with self.assertRaisesRegex(ValueError, "OLLAMA_ROUTE_INVALID"):
            module.local_ollama("generate", {})
        with self.assertRaisesRegex(ValueError, "OLLAMA_REDIRECT_REFUSED"):
            module.NoRedirect().redirect_request(None, None, 302, "", {}, "http://example.test")


if __name__ == "__main__":
    unittest.main()
