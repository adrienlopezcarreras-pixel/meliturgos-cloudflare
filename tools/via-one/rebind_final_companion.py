#!/usr/bin/env python3
"""Prepare a private VIA source package with the final approved Companion.

Run only after the integrated checkout passes preflight_final_companion.
The final base is the exact green private review 51966533752; rebind it
to pinned Mozilla 4.2.8 and the qualified simple-home source before replacing
Companion. Never regress to the historical 4.2.5/4.2.7 host.
Historical 51863522267 helpers remain for staging only. This operation never
compiles, signs, installs, launches or approves a host or release.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys
import unittest

ENGINE = "MEL-Computer-Companion.ps1"
SOURCE = "VIA.6013.mimo.review.cs"
REVIEW_RUN = 51863522267
REVIEW_SOURCE = "e7e65a267c0d58c9b81f6d533f05931f07c4f20af2b694e1708bc0044d83d310"
REVIEW_ENGINE = "c307b4bf00b20fb6f016c22f7357c8f47305666edc45a3fd4f49db6d64dbc3d7"
REVIEW_COMPONENT = "6eea7791805d0362"
# Canonical JSON digest of the complete manifest printed by the successful
# private Windows review job 160344047244 (all 33 resources, not just C#).
REVIEW_MANIFEST = "9c1714f5befbe2cf72bc15363f284462707da2a227eacf143ebf5a8314a805ae"
# Exact latest green / direct MiMo / receipt-hardened private input.
GREEN_REVIEW_RUN = 51966533752
GREEN_REVIEW_SOURCE = "4e13874a9631b99391560655c8b1e3ebbfc4fabd1c1ac57a5912252598d25788"
GREEN_REVIEW_COMPONENT = "210557182fd5ad2f"
GREEN_REVIEW_MANIFEST = "0af7b6695767f064b0615a06087b63d8fe2467ec411a86ed830e7f741809756b"
GREEN_HTML = "4b1453616a25f5f223ebf2b48ee0b2b5cc43389e19b5accdaa8de21ba7700808"
GREEN_XPI = "fc7c4a6b5b1172dda19c8c6be7377e2f5affc9f4bbe8327966658ddcce2acfca"
HTML_RESOURCE = "via.VIA-ONE.html"
XPI_RESOURCE = "via.VIA-Firefox.xpi"
LIMIT = 64 * 1024 * 1024


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def require(condition, code):
    if not condition:
        raise ValueError(code)


def canonical(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def unique(pairs):
    out = {}
    for key, value in pairs:
        require(key not in out, "VIA_REBIND_DUPLICATE_JSON")
        out[key] = value
    return out


def replace_exact(raw, old, new, count):
    require(bool(old) and raw.count(old) == count, "VIA_REBIND_SOURCE_SHAPE")
    return raw.replace(old, new)


def harden_classic_receipts(cs):
    """Bind ClassicTabs confirmations to delivered commands and exact targets.

    Apply only to the independently pinned review source (verify_review).
    The addon sends total=c.targets.length after processing every target.
    No change to addon, named pipe, UI, permissions or STOP.
    """
    begin = b"internal sealed class ClassicTabs\n{"
    end = b"internal static class MelApp"
    require(cs.count(begin) == 1 and cs.count(end) == 1, "VIA_CLASSIC_SOURCE_SHAPE")
    start = cs.index(begin)
    stop = cs.index(end, start)
    old = cs[start:stop]
    new = old
    edits = (
        (b"\tprivate object pending;", b"\tprivate object pending;\n\n\tprivate int expectedTotal;"),
        (b"\t\t\tpending = null;\n\t\t\tmessage = ", b"\t\t\tpending = null;\n\t\t\texpectedTotal = 0;\n\t\t\tmessage = "),
        (b"\t\t\tpending = null;\n\t\t\treceipt = ", b"\t\t\tpending = null;\n\t\t\texpectedTotal = 0;\n\t\t\treceipt = "),
        (b"\t\t\treceipt = Guid.NewGuid().ToString(\"N\");", b"\t\t\texpectedTotal = array.Length;\n\t\t\treceipt = Guid.NewGuid().ToString(\"N\");"),
        (b'if (receipt == "" || receipt != MissionHub.Str(d, "receipt"))', b'if (receipt == "" || pending != null || receipt != MissionHub.Str(d, "receipt"))'),
        (b"if (num < 1 || num > 30 || num2 < 0 || num2 > num)", b"if (num != expectedTotal || num < 1 || num > 30 || num2 < 0 || num2 > num)"),
        (b"\t\t\t\treceipt = \"\";\n\t\t\t\tpending = null;", b"\t\t\t\treceipt = \"\";\n\t\t\t\tpending = null;\n\t\t\t\texpectedTotal = 0;"),
    )
    for before, after in edits:
        require(new.count(before) == 1, "VIA_CLASSIC_SOURCE_SHAPE")
        new = new.replace(before, after)
    require(new.count(b"expectedTotal") == 6 and
            new.count(b"pending != null || receipt !=") == 1,
            "VIA_CLASSIC_READBACK")
    return cs[:start] + new + cs[stop:]


def persistent_firefox_install_help(cs):
    """Update only verified native install guidance for the signed XPI."""
    changes = (
        ('Dans Firefox, ouvre about:debugging#/runtime/this-firefox puis charge VIA-Firefox.xpi comme module complémentaire temporaire.',
         'Dans Firefox, ouvre about:addons, puis le menu engrenage et « Installer un module depuis un fichier… ». Sélectionne VIA-Firefox.xpi.'),
        ('Passerelle prête. Charge VIA-Firefox.xpi dans Firefox.',
         'Passerelle prête. Installe le VIA-Firefox.xpi signé depuis about:addons si nécessaire.'),
        ('Clipboard.SetText("about:debugging#/runtime/this-firefox");',
         'Clipboard.SetText("about:addons");'),
    )
    for before, after in changes:
        cs = replace_exact(cs, before.encode("utf-8"), after.encode("utf-8"), 1)
    return cs


def replace_embedded(cs, old_engine, new_engine, old_id):
    """Pure byte transformation. Caller must independently verify inputs."""
    old_sha, new_sha = digest(old_engine).encode(), digest(new_engine).encode()
    require(old_sha != new_sha and bool(new_engine), "VIA_REBIND_ENGINE_UNCHANGED")
    require(re.fullmatch(rb"[0-9a-f]{16}", old_id) is not None, "VIA_REBIND_COMPONENT_INVALID")
    old64, new64 = base64.b64encode(old_engine), base64.b64encode(new_engine)
    require(cs.count(new64) == 0 and cs.count(new_sha) == 0, "VIA_REBIND_ENGINE_ALREADY_PRESENT")
    changed = replace_exact(cs, old64, new64, 2)
    changed = replace_exact(changed, old_sha, new_sha, 1)
    blank = replace_exact(changed, old_id, b"0"*16, 2)
    component = digest(blank + b"\n" + new_sha)[:16].encode()
    require(component != old_id and changed.count(component) == 0, "VIA_REBIND_COMPONENT_COLLISION")
    changed = replace_exact(changed, old_id, component, 2)
    require(changed.count(new64) == 2 and changed.count(new_sha) == 1 and
            changed.count(component) == 2 and old_sha not in changed and
            old64 not in changed and old_id not in changed, "VIA_REBIND_READBACK")
    return changed, component.decode()


def verify_review(root, read_plain, *, manifest_sha=REVIEW_MANIFEST,
                  source_sha=REVIEW_SOURCE, component_id=REVIEW_COMPONENT):
    require(root.is_dir() and not root.is_symlink(), "VIA_REBIND_INPUT_INVALID")
    manifest = json.loads(read_plain(root / "input-proof.json", 1024*1024).decode("utf-8"),
                          object_pairs_hook=unique)
    require(digest(canonical(manifest)) == manifest_sha, "VIA_REBIND_REVIEW_MANIFEST_MISMATCH")
    require(manifest["source_sha256"] == source_sha and
            manifest["engine_sha256"] == REVIEW_ENGINE and
            manifest["component_id"] == component_id, "VIA_REBIND_REVIEW_IDENTITY_MISMATCH")
    cs = read_plain(root / SOURCE, LIMIT)
    require(digest(cs) == source_sha, "VIA_REBIND_REVIEW_SOURCE_MISMATCH")
    resources = root / "resources"
    require(resources.is_dir() and not resources.is_symlink(), "VIA_REBIND_RESOURCES_INVALID")
    expected = manifest["resources"]
    require(len(expected) == 33 and set(expected) == {"via."+p.name for p in resources.iterdir()},
            "VIA_REBIND_INVENTORY_MISMATCH")
    data = {}
    for name in sorted(expected):
        require(name.startswith("via.") and re.fullmatch(r"[A-Za-z0-9_.-]+", name[4:]) is not None
                and name[4:] not in {".", ".."}, "VIA_REBIND_RESOURCE_PATH")
        data[name] = read_plain(resources / name[4:], LIMIT)
        require(digest(data[name]) == expected[name], "VIA_REBIND_RESOURCE_MISMATCH:"+name)
    require(digest(data["via."+ENGINE]) == REVIEW_ENGINE, "VIA_REBIND_REVIEW_ENGINE_MISMATCH")
    return manifest, cs, data


def verify_green_review(root, read_plain):
    manifest, cs, resources = verify_review(
        root, read_plain, manifest_sha=GREEN_REVIEW_MANIFEST,
        source_sha=GREEN_REVIEW_SOURCE, component_id=GREEN_REVIEW_COMPONENT)
    require(digest(resources[HTML_RESOURCE]) == GREEN_HTML
            and digest(resources[XPI_RESOURCE]) == GREEN_XPI,
            "VIA_REBIND_GREEN_RESOURCE_MISMATCH")
    require(manifest["firefox_release"]["version"] == "4.2.5"
            and manifest["firefox_release"]["xpi_sha256"] == GREEN_XPI
            and manifest["firefox_release"]["mozilla_signature_verified"] is True
            and manifest["firefox_release"]["normal_restart_verified"] is True
            and manifest["direct_mimo_prompt_review"]["html_sha256"] == GREEN_HTML
            and manifest["classic_native_receipts_review"]["exact_target_total_required"] is True,
            "VIA_REBIND_GREEN_REVIEW_MISMATCH")
    require(all(manifest[k] is False for k in ("host_compiled", "host_signed",
                "release_approved", "installed")), "VIA_REBIND_APPROVAL_FLAGS")
    return manifest, cs, resources


def rebind_green(manifest, cs, resources, signed, mozilla_xpi):
    """Pure transformation after exact review and final engine gate validation."""
    require(digest(canonical(manifest)) == GREEN_REVIEW_MANIFEST
            and digest(cs) == GREEN_REVIEW_SOURCE, "VIA_REBIND_GREEN_INPUT_MISMATCH")
    require(set(resources) == set(manifest["resources"])
            and all(digest(v) == manifest["resources"][k] for k, v in resources.items()),
            "VIA_REBIND_GREEN_INVENTORY_MISMATCH")
    require(digest(mozilla_xpi) == GREEN_XPI and mozilla_xpi == resources[XPI_RESOURCE],
            "VIA_REBIND_GREEN_XPI_MISMATCH")
    new_source, component = replace_embedded(cs, resources["via."+ENGINE], signed,
                                              GREEN_REVIEW_COMPONENT.encode())
    new_resources = dict(resources)
    new_resources["via."+ENGINE] = signed
    require(all(new_resources[k] == v for k, v in resources.items() if k != "via."+ENGINE),
            "VIA_REBIND_GREEN_RESOURCE_CHANGED")
    return new_source, component, new_resources


def prepare(target, release, root, output, mozilla_xpi, mozilla_unsigned=None, mozilla_receipt=None):
    # No externally supplied proof or pin can replace the existing gate.
    sys.dont_write_bytecode = True
    import preflight_final_companion as gate
    proof = gate.preflight(target, release)
    require(proof["status"] == "VIA_FINAL_ENGINE_INPUT_VERIFIED"
            and proof["target_sha"] == target, "VIA_REBIND_PREFLIGHT_MISMATCH")
    manifest, cs, resources = verify_green_review(root, gate.read_plain)
    signed = gate.read_plain(release / "engine" / ENGINE, 4*1024*1024)
    require(digest(signed) == proof["signed_engine_sha256"], "VIA_REBIND_FINAL_ENGINE_CHANGED")
    import stage_mozilla_firefox as mozilla
    import stage_via_simple_428_host as firefox
    # Preserve the 4.2.8 native protocol and simple-home layout of the current
    # VIA 6.0.13 review. Historical 4.2.5/4.2.7 are not final inputs.
    require(firefox.pins_ready(), "VIA_REBIND_428_MOZILLA_QUALIFICATION_NOT_PINNED")
    require(mozilla_unsigned is not None and mozilla_receipt is not None,
            "VIA_REBIND_428_QUALIFICATION_INPUT_MISSING")
    manifest, cs, resources = firefox.bind_verified(manifest, cs, resources,
        gate.read_plain(mozilla_unsigned, mozilla.MAX_XPI),
        gate.read_plain(mozilla_xpi, mozilla.MAX_XPI),
        gate.read_plain(mozilla_receipt, 1024*1024))
    require(manifest["firefox_release"]["version"] == "4.2.8"
            and manifest["firefox_release"]["xpi_sha256"] == firefox.APPROVED_SIGNED_SHA
            and manifest["firefox_release"]["qualification_receipt_sha256"] == firefox.APPROVED_RECEIPT_SHA
            and digest(resources[XPI_RESOURCE]) == firefox.APPROVED_SIGNED_SHA
            and manifest["green_ui_review"]["html_sha256"] == digest(resources[HTML_RESOURCE])
            and manifest["simple_home_review"]["refresh_hook"] is True
            and manifest["simple_home_review"]["compact_actions"] is True,
            "VIA_REBIND_428_LAYOUT_PROTOCOL_MISMATCH")
    firefox_bound_source = digest(cs)
    changed, component = replace_embedded(cs, resources["via."+ENGINE], signed,
                                          manifest["component_id"].encode())
    resources["via."+ENGINE] = signed
    # Both component changes require all host/runtime qualifications again.
    manifest = dict(manifest, source_sha256=digest(changed), engine_sha256=digest(signed),
                    component_id=component, resources={k:digest(v) for k,v in resources.items()},
                    prior_review_run=GREEN_REVIEW_RUN, prior_review_source_sha256=GREEN_REVIEW_SOURCE,
                    prior_review_manifest_sha256=GREEN_REVIEW_MANIFEST, firefox_bound_source_sha256=firefox_bound_source, companion_release=proof,
                    firefox_release=dict(manifest["firefox_release"], engine_unchanged=False,
                                         live_via_qualified=False),
                    green_ui_review=dict(manifest["green_ui_review"], engine_unchanged=False,
                                         native_webview_qualified=False),
                    classic_native_receipts_review=dict(manifest["classic_native_receipts_review"],
                                         all_resources_unchanged=False, native_qualified=False),
                    direct_mimo_prompt_review=dict(manifest["direct_mimo_prompt_review"],
                                         native_qualified=False),
                    focused_relance_review=dict(manifest["focused_relance_review"], native_qualified=False),
                    simple_home_review=dict(manifest["simple_home_review"], native_qualified=False))
    # A generated input proof is never an authorization to build/release.
    require(all(manifest[k] is False for k in ("host_compiled", "host_signed",
                "release_approved", "installed")), "VIA_REBIND_APPROVAL_FLAGS")
    out = output.resolve()
    require(not output.is_symlink() and not output.exists(), "VIA_REBIND_OUTPUT_EXISTS")
    for protected in (root.resolve(), release.resolve(), gate.REPO.resolve()):
        require(out != protected and protected not in out.parents and out not in protected.parents,
                "VIA_REBIND_OUTPUT_OVERLAP")
    output.mkdir()
    try:
        (output / "resources").mkdir()
        for name, raw in resources.items():
            (output / "resources" / name[4:]).write_bytes(raw)
        (output / SOURCE).write_bytes(changed)
        (output / "input-proof.json").write_text(json.dumps(manifest, indent=2)+"\n", encoding="utf-8")
        require(gate.read_plain(output / SOURCE, LIMIT) == changed, "VIA_REBIND_OUTPUT_SOURCE_MISMATCH")
        for name, raw in resources.items():
            require(gate.read_plain(output / "resources" / name[4:], LIMIT) == raw,
                    "VIA_REBIND_OUTPUT_RESOURCE_MISMATCH:"+name)
    except Exception:
        shutil.rmtree(output)
        raise
    return manifest


class RebindTests(unittest.TestCase):
    def setUp(self):
        self.old = b"fixture old engine only"
        self.new = b"fixture replacement only"
        self.ident = b"0123456789abcdef"
        self.cs = b"|".join((base64.b64encode(self.old), digest(self.old).encode(),
                            self.ident, b"unrelated", base64.b64encode(self.old), self.ident))

    def test_persistent_firefox_install_help(self):
        original = ('Dans Firefox, ouvre about:debugging#/runtime/this-firefox puis charge VIA-Firefox.xpi comme module complémentaire temporaire.\\n'
                    'Passerelle prête. Charge VIA-Firefox.xpi dans Firefox.\\n'
                    'Clipboard.SetText("about:debugging#/runtime/this-firefox");').encode("utf-8")
        out = persistent_firefox_install_help(original)
        self.assertIn(b'Clipboard.SetText("about:addons");', out)
        self.assertNotIn(b'about:debugging', out)
        self.assertNotIn(b'temporaire', out)
        with self.assertRaisesRegex(ValueError, "SOURCE_SHAPE"):
            persistent_firefox_install_help(out)
        with self.assertRaisesRegex(ValueError, "SOURCE_SHAPE"):
            persistent_firefox_install_help(original + original)

    def test_exact(self):
        out, ident = replace_embedded(self.cs, self.old, self.new, self.ident)
        self.assertEqual(out, b"|".join((base64.b64encode(self.new), digest(self.new).encode(),
            ident.encode(), b"unrelated", base64.b64encode(self.new), ident.encode())))
        self.assertNotEqual(ident.encode(), self.ident)

    def test_deterministic(self):
        self.assertEqual(replace_embedded(self.cs,self.old,self.new,self.ident),
                         replace_embedded(self.cs,self.old,self.new,self.ident))

    def test_missing_copy(self):
        with self.assertRaisesRegex(ValueError, "SOURCE_SHAPE"):
            replace_embedded(self.cs.replace(base64.b64encode(self.old),b"missing",1),self.old,self.new,self.ident)

    def test_extra_copy(self):
        with self.assertRaisesRegex(ValueError, "SOURCE_SHAPE"):
            replace_embedded(self.cs+base64.b64encode(self.old),self.old,self.new,self.ident)

    def test_missing_digest(self):
        with self.assertRaisesRegex(ValueError, "SOURCE_SHAPE"):
            replace_embedded(self.cs.replace(digest(self.old).encode(),b"missing"),self.old,self.new,self.ident)

    def test_extra_component(self):
        with self.assertRaisesRegex(ValueError, "SOURCE_SHAPE"):
            replace_embedded(self.cs+self.ident,self.old,self.new,self.ident)

    def test_unchanged(self):
        with self.assertRaisesRegex(ValueError, "ENGINE_UNCHANGED"):
            replace_embedded(self.cs,self.old,self.old,self.ident)

    def test_already_present(self):
        with self.assertRaisesRegex(ValueError, "ALREADY_PRESENT"):
            replace_embedded(self.cs+base64.b64encode(self.new),self.old,self.new,self.ident)

    def classic_fixture(self):
        return (b"prefix\ninternal sealed class ClassicTabs\n{\n"
                b"\tprivate object pending;\n"
                b"\t\t\tpending = null;\n\t\t\tmessage = \"expired\";\n"
                b"\t\t\tpending = null;\n\t\t\treceipt = \"\";\n"
                b"\t\t\treceipt = Guid.NewGuid().ToString(\"N\");\n"
                b'if (receipt == "" || receipt != MissionHub.Str(d, "receipt"))\n'
                b"if (num < 1 || num > 30 || num2 < 0 || num2 > num)\n"
                b"\t\t\t\treceipt = \"\";\n\t\t\t\tpending = null;\n"
                b"}\ninternal static class MelApp\nsuffix")

    def test_classic_receipt_constraints(self):
        raw = self.classic_fixture()
        changed = harden_classic_receipts(raw)
        self.assertIn(b"expectedTotal = array.Length;", changed)
        self.assertIn(b"pending != null || receipt !=", changed)
        self.assertIn(b"num != expectedTotal ||", changed)
        self.assertEqual(changed.count(b"expectedTotal = 0;"), 3)
        self.assertTrue(changed.startswith(b"prefix"))
        self.assertTrue(changed.endswith(b"suffix"))

    def test_classic_wrong_shape_and_reapplication_refused(self):
        raw = self.classic_fixture()
        for bad in (raw.replace(b"private object pending;", b"private object changed;"),
                    raw + b"internal static class MelApp", harden_classic_receipts(raw)):
            with self.assertRaisesRegex(ValueError, "CLASSIC_SOURCE_SHAPE"):
                harden_classic_receipts(bad)

    def test_prepare_propagates_final_preflight_refusal(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from tempfile import TemporaryDirectory
        gate = SimpleNamespace(preflight=Mock(side_effect=ValueError("fixture gate refused")))
        with TemporaryDirectory() as root:
            out = Path(root) / "not-created"
            with patch.dict(sys.modules, {"preflight_final_companion": gate}), \
                 patch.object(sys.modules[__name__], "verify_green_review") as review:
                with self.assertRaisesRegex(ValueError, "fixture gate refused"):
                    prepare("a"*40, Path(root), Path(root), out, Path(root) / "old.xpi")
                review.assert_not_called()
            self.assertFalse(out.exists())

    def test_prepare_rejects_wrong_preflight_status_or_target(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from tempfile import TemporaryDirectory
        for proof in ({"status": "NOT_APPROVED", "target_sha": "a"*40},
                      {"status": "VIA_FINAL_ENGINE_INPUT_VERIFIED", "target_sha": "b"*40}):
            gate = SimpleNamespace(preflight=Mock(return_value=proof))
            with TemporaryDirectory() as root:
                out = Path(root) / "not-created"
                with patch.dict(sys.modules, {"preflight_final_companion": gate}), \
                     patch.object(sys.modules[__name__], "verify_green_review") as review:
                    with self.assertRaisesRegex(ValueError, "PREFLIGHT_MISMATCH"):
                        prepare("a"*40, Path(root), Path(root), out, Path(root) / "old.xpi")
                    review.assert_not_called()
                self.assertFalse(out.exists())

    def test_prepare_requires_green_review_not_legacy(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from tempfile import TemporaryDirectory
        gate = SimpleNamespace(preflight=Mock(return_value={"status": "VIA_FINAL_ENGINE_INPUT_VERIFIED",
                                                             "target_sha": "a"*40}), read_plain=Mock())
        with TemporaryDirectory() as root:
            out = Path(root) / "not-created"
            with patch.dict(sys.modules, {"preflight_final_companion": gate}), \
                 patch.object(sys.modules[__name__], "verify_review") as legacy, \
                 patch.object(sys.modules[__name__], "verify_green_review",
                              side_effect=ValueError("fixture green review refused")) as green:
                with self.assertRaisesRegex(ValueError, "fixture green review refused"):
                    prepare("a"*40, Path(root), Path(root), out, Path(root) / "old.xpi")
                green.assert_called_once_with(Path(root), gate.read_plain)
                legacy.assert_not_called()
            self.assertFalse(out.exists())

    def test_prepare_rejects_changed_signed_engine_before_rebind(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from tempfile import TemporaryDirectory
        gate = SimpleNamespace(preflight=Mock(return_value={"status": "VIA_FINAL_ENGINE_INPUT_VERIFIED",
                             "target_sha": "a"*40, "signed_engine_sha256": digest(self.new)}),
                             read_plain=Mock(return_value=self.old))
        with TemporaryDirectory() as root:
            out = Path(root) / "not-created"
            with patch.dict(sys.modules, {"preflight_final_companion": gate}), \
                 patch.object(sys.modules[__name__], "verify_green_review", return_value=({}, b"", {})), \
                 patch.object(sys.modules[__name__], "rebind_green") as rebind:
                with self.assertRaisesRegex(ValueError, "FINAL_ENGINE_CHANGED"):
                    prepare("a"*40, Path(root), Path(root), out, Path(root) / "old.xpi")
                rebind.assert_not_called()
            self.assertFalse(out.exists())

    def test_prepare_blocks_historical_protocols_until_pinned_428(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from tempfile import TemporaryDirectory
        gate = SimpleNamespace(preflight=Mock(return_value={"status": "VIA_FINAL_ENGINE_INPUT_VERIFIED",
                             "target_sha": "a"*40, "signed_engine_sha256": digest(self.new)}),
                             read_plain=Mock(return_value=self.new))
        firefox = SimpleNamespace(pins_ready=Mock(return_value=False), bind_verified=Mock())
        with TemporaryDirectory() as root:
            out = Path(root) / "not-created"
            with patch.dict(sys.modules, {"preflight_final_companion": gate,
                            "stage_via_simple_428_host": firefox}), \
                 patch.object(sys.modules[__name__], "verify_green_review", return_value=({}, b"", {})):
                with self.assertRaisesRegex(ValueError, "428_MOZILLA_QUALIFICATION_NOT_PINNED"):
                    prepare("a"*40, Path(root), Path(root), out, Path(root) / "old.xpi")
                firefox.bind_verified.assert_not_called()
            self.assertFalse(out.exists())

    def test_prepare_428_qualified_path_keeps_flags_false_fixture_only(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as td:
            d=Path(td)
            review,release,repo,out=[d/x for x in ("review","release","repo","out")]
            for folder in (review,release,repo):folder.mkdir()
            (release/"engine").mkdir()
            (release/"engine"/ENGINE).write_bytes(self.new)
            unsigned,candidate,receipt=[d/x for x in ("unsigned","candidate","receipt")]
            for path,raw in ((unsigned,b"synthetic unsigned"),(candidate,b"synthetic signed"),(receipt,b"synthetic receipt")):path.write_bytes(raw)
            flags={k:False for k in ("host_compiled","host_signed","release_approved","installed")}
            manifest=dict(flags,component_id=self.ident.decode(),
                firefox_release={"version":"4.2.8","xpi_sha256":digest(candidate.read_bytes()),
                    "qualification_receipt_sha256":digest(receipt.read_bytes())},
                green_ui_review={"html_sha256":digest(b"green fixture")},
                focused_relance_review={"native_qualified":False},
                simple_home_review={"refresh_hook":True,"compact_actions":True,"native_qualified":False},
                classic_native_receipts_review={},direct_mimo_prompt_review={})
            resources={"via."+ENGINE:self.old,XPI_RESOURCE:candidate.read_bytes(),HTML_RESOURCE:b"green fixture"}
            gate=SimpleNamespace(preflight=Mock(return_value={"status":"VIA_FINAL_ENGINE_INPUT_VERIFIED","target_sha":"a"*40,
                "signed_engine_sha256":digest(self.new)}),read_plain=lambda p,n:p.read_bytes(),REPO=repo)
            firefox=SimpleNamespace(pins_ready=Mock(return_value=True),
                APPROVED_SIGNED_SHA=digest(candidate.read_bytes()),APPROVED_RECEIPT_SHA=digest(receipt.read_bytes()),
                bind_verified=Mock(return_value=(manifest,self.cs,resources)))
            old_manifest={"fixture":"old"}
            with patch.dict(sys.modules,{"preflight_final_companion":gate,"stage_via_simple_428_host":firefox}), \
                 patch.object(sys.modules[__name__],"verify_green_review",return_value=(old_manifest,b"old source",{})):
                # Even an otherwise accepted stage must not downgrade the protocol
                # or silently omit the simple-home contract.
                for field, key, wrong in (("firefox_release","version","4.2.7"),
                    ("simple_home_review","compact_actions",False),
                    ("green_ui_review","html_sha256","0"*64)):
                    bad=dict(manifest, **{field:dict(manifest[field], **{key:wrong})})
                    firefox.bind_verified.return_value=(bad,self.cs,dict(resources))
                    with self.assertRaisesRegex(ValueError, "428_LAYOUT_PROTOCOL_MISMATCH"):
                        prepare("a"*40,release,review,out,candidate,unsigned,receipt)
                    self.assertFalse(out.exists())
                firefox.bind_verified.reset_mock()
                firefox.bind_verified.return_value=(manifest,self.cs,dict(resources))
                result=prepare("a"*40,release,review,out,candidate,unsigned,receipt)
            firefox.bind_verified.assert_called_once_with(old_manifest,b"old source",{},unsigned.read_bytes(),candidate.read_bytes(),receipt.read_bytes())
            self.assertEqual((out/"resources"/XPI_RESOURCE[4:]).read_bytes(),candidate.read_bytes())
            self.assertEqual((out/"resources"/HTML_RESOURCE[4:]).read_bytes(),b"green fixture")
            self.assertEqual((out/"resources"/ENGINE).read_bytes(),self.new)
            self.assertTrue(all(result[k] is False for k in flags))
            self.assertFalse(result["firefox_release"]["live_via_qualified"])
            self.assertFalse(result["green_ui_review"]["native_webview_qualified"])
            self.assertEqual(result["firefox_release"]["version"],"4.2.8")
            self.assertTrue(result["simple_home_review"]["compact_actions"])
            self.assertFalse(result["simple_home_review"]["native_qualified"])
            self.assertFalse(result["focused_relance_review"]["native_qualified"])

    def test_duplicate_json(self):
        with self.assertRaisesRegex(ValueError, "DUPLICATE_JSON"):
            json.loads('{"a":1,"a":2}',object_pairs_hook=unique)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target")
    parser.add_argument("--release", type=Path)
    parser.add_argument("--review", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--mozilla-xpi", type=Path)
    parser.add_argument("--mozilla-unsigned", type=Path)
    parser.add_argument("--mozilla-receipt", type=Path)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    values = (args.target,args.release,args.review,args.output,args.mozilla_xpi,args.mozilla_unsigned,args.mozilla_receipt)
    if args.self_test:
        if any(values):
            parser.error("--self-test is isolated")
        unittest.main(argv=[__file__],verbosity=2)
    else:
        if not all(values):
            parser.error("--target, --release, --review, --output, --mozilla-xpi, --mozilla-unsigned and --mozilla-receipt are required")
        print(json.dumps(prepare(*values),indent=2))

