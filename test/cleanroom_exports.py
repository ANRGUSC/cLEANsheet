"""Opt-in integration tests using two real offline containers and preinstalled pins.

Run bash test/run_cleanroom_exports.sh for the full suite. For direct invocation,
CLEANSHEET_TEST_ELAN is an absolute elan store path or a Docker volume name.
"""
import json
import os
import subprocess
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "v2/sandbox"))
import run_cleanroom
from run_cleanroom import _run_phase_b, _verify_artifacts, DEFAULT_IMAGE
from verify_exports import STANDARD, sanitized_comparator, run_checker
from review_sources import annotate, readme_targets

STORE = os.environ.get("CLEANSHEET_TEST_ELAN")
IMAGE = os.environ.get("CLEANSHEET_TEST_IMAGE", DEFAULT_IMAGE)
TC = "leanprover/lean4:v4.35.0"


def fixture_dir(parent, name):
    # Bind only this child. The outer temporary directory stays private (0700)
    # while the sandbox runs as UID 65534, distinct from the Linux CI runner.
    path = Path(parent).resolve() / name
    path.mkdir()
    path.chmod(0o755)
    return path


@unittest.skipUnless(STORE, "requires a local Docker toolchain store")
class CheckExports(unittest.TestCase):
    def build(self, solution, challenge=None, tc=TC, targets=None):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        project = fixture_dir(scratch.name, "repo")
        handoff = fixture_dir(scratch.name, "artifacts")
        (project / "lean-toolchain").write_text(tc)
        (project / "lakefile.toml").write_text('name = "sample"\ndefaultTargets = ["Solution"]\n'
            '[[lean_lib]]\nname = "Solution"\n[[lean_lib]]\nname = "Challenge"\n')
        (project / "Solution.lean").write_text(solution, encoding="utf8")
        policy = {"targets": targets or ["claim"], "toolchain": tc, "targetOrigin": "reviewer",
                  "secondary": tc == TC, "challengeOrigin": "repository"}
        if challenge:
            (project / "Challenge.lean").write_text(challenge, encoding="utf8")
            policy["comparison"] = sanitized_comparator({"solution_module": "Solution",
                "challenge_module": "Challenge", "theorem_names": policy["targets"],
                "permitted_axioms": STANDARD}, policy["targets"])
        (handoff / "policy.json").write_text(json.dumps(policy))
        for role in ("solution", "challenge"):
            f = handoff / (role + ".ndjson")
            f.touch()
            f.chmod(0o666)
        res, flags = _run_phase_b(project, STORE, None, IMAGE, ["--mode", "lake", "--export-policy",
            "/policy.json"], "2", "2g", 128, 120, handoff)
        self.assertEqual(res["build_status"], "pass", res)
        audit = res["axioms_audit"]
        self.assertIsNotNone(audit, res)
        for name in policy["targets"]:
            self.assertIn({"name": name, "module": "Solution"}, audit["audited_names"])
        return handoff, flags, tc

    def verify(self, inputs):
        handoff, flags, tc = inputs
        return _verify_artifacts(handoff, STORE, tc, IMAGE, flags, 120)

    def test_matching_and_real_kernel_rejection(self):
        inputs = self.build("theorem claim : True := True.intro", "theorem claim : True := by sorry")
        result = self.verify(inputs)
        self.assertEqual(result["proofReplay"]["status"], "accepted", result)
        self.assertEqual(result["secondChecker"]["status"], "accepted", result)
        self.assertEqual(result["secondChecker"]["sha256"], result["artifact"]["sha256"])
        self.assertEqual(result["statementComparison"]["status"], "accepted", result)
        export = inputs[0] / "solution.ndjson"
        rows = [json.loads(line) for line in export.read_bytes().splitlines()]
        thm = next(row["thm"] for row in rows if "thm" in row)
        thm["value"] = thm["type"]  # Well-formed export with a term of the wrong type.
        export.write_text("".join(json.dumps(row) + "\n" for row in rows))
        self.assertEqual(self.verify(inputs)["proofReplay"]["status"], "rejected")

    def test_comparison(self):
        for solution, challenge in [("theorem claim : 1 = 1 := rfl", "theorem claim : True := by sorry"),
            ("axiom assumed : True\ntheorem claim : True := assumed", "theorem claim : True := by sorry")]:
            with self.subTest(solution=solution):
                result = self.verify(self.build(solution, challenge))
                self.assertEqual(result["proofReplay"]["status"], "accepted", result)
                self.assertEqual(result["statementComparison"]["status"], "rejected", result)
                self.assertNotIn("Const not found", result["statementComparison"]["detail"])

    def test_reading_packet_and_coverage(self):
        inputs = self.build("structure Domain where\n  x : Nat\ndef accepts (_ : Domain) : Prop := True\n"
                            "def wrap (s : Domain) : Prop := accepts s\ntheorem claim (s : Domain) : wrap s := True.intro\n"
                            "theorem implication (P Q : Prop) : P → Q → P := fun p _ => p",
                            targets=["claim", "implication"])
        result = self.verify(inputs)
        packet = result["readingPacket"]["declarations"]
        self.assertIn("wrap", packet["claim"]["type"])
        self.assertIn("accepts", packet["wrap"]["body"])
        self.assertIn("constant True", packet["accepts"]["observation"])
        self.assertNotIn("observation", packet["implication"])
        self.assertNotIn("observation", packet["Domain"])
        policy_file = inputs[0] / "policy.json"
        policy = json.loads(policy_file.read_text())
        policy["targets"] = ["absent"]
        policy_file.write_text(json.dumps(policy))
        self.assertEqual(self.verify(inputs)["proofReplay"]["status"], "inconclusive")

    def test_controlled_build(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = fixture_dir(tmp, "repo")
            (project / "lean-toolchain").write_text(TC)
            (project / "lakefile.toml").write_text('name = "proof"\ndefaultTargets = ["Proof"]\n[[lean_lib]]\nname = "Proof"')
            (project / "Proof.lean").write_text('import Lean\nopen Lean Elab Tactic\n'
                'elab "gated" : tactic => do\n  let value ← IO.getEnv "CLEANSHEET_INPUT_GATE"\n'
                '  if value.isSome then\n    evalTactic (← `(tactic| rfl))\n  else\n    throwError "input absent"\n'
                'theorem claim : 1 = 1 := by gated\n', encoding="utf8")
            subprocess.run(["git", "init", "-q", str(project)], check=True)
            subprocess.run(["git", "-C", str(project), "add", "."], check=True)
            subprocess.run(["git", "-C", str(project), "-c", "user.name=Fixture", "-c", "user.email=test@example.org",
                            "-c", "commit.gpgsign=false", "commit", "-qm", "input fixture"], check=True)
            sha = subprocess.check_output(["git", "-C", str(project), "rev-parse", "HEAD"], text=True).strip()
            report = Path(tmp) / "result.json"
            argv = ["cleanroom", "--repo-dir", str(project), "--commit-sha", sha, "--image", IMAGE,
                    "--replay-env", "CLEANSHEET_INPUT_GATE", "--out", str(report), "--memory", "2g", "--timeout", "120"]
            # Fixture toolchains are preinstalled in the test volume. All build and verifier commands are real.
            def build(repo, _, *args):
                return _run_phase_b(repo, STORE, *args)
            with patch.object(sys, "argv", argv), patch.object(run_cleanroom, "_ensure_toolchain"), patch.object(
                    run_cleanroom, "_run_phase_b", build), self.assertRaises(SystemExit) as exit_code:
                run_cleanroom.main()
            self.assertEqual(exit_code.exception.code, 1)
            result = json.loads(report.read_text())
            self.assertEqual(result["build"]["status"], "fail_build", result["build"])
            self.assertIn("input absent", result["build"]["errorSummary"])
            evidence = result["verificationEvidence"]
            self.assertEqual(evidence["commitSha"], sha)
            observation = evidence["sourceReplay"]
            self.assertEqual(observation["ruleId"], "dynamic_source_input_difference", observation)
            self.assertEqual([o["status"] for o in observation["outcomes"]], ["fail_build", "pass"])

    def test_dependency_axiom_reachability(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = fixture_dir(tmp, "repo")
            pkg = root / "vendor" / "dep"
            pkg.mkdir(parents=True)
            (root / "lean-toolchain").write_text(TC)
            (root / "lakefile.toml").write_text('name = "project"\ndefaultTargets = ["Proof"]\n'
                '[[lean_lib]]\nname = "Proof"\n[[require]]\nname = "dep"\npath = "vendor/dep"\n')
            (pkg / "lakefile.toml").write_text('name = "dep"\n[[lean_lib]]\nname = "Deps"')
            (pkg / "Deps.lean").write_text("namespace Lib\naxiom used : True\naxiom unused : True\nend Lib")
            manifest = [{"type": "path", "name": "dep", "dir": "vendor/dep"}]
            for proof, expected in (("True.intro", []), ("Lib.used", ["Lib.used"])):
                (root / "Proof.lean").write_text("import Deps\ntheorem claim : True := " + proof)
                result, _ = _run_phase_b(root, STORE, None, IMAGE, ["--mode", "lake"], "2", "2g", 128, 120)
                self.assertEqual(result["build_status"], "pass", result)
                ax = result["axioms_audit"]
                self.assertIsNotNone(ax, result)
                self.assertEqual(ax["axioms_by_theorem"]["claim"], expected)
                evidence = {"targets": ["claim"]}
                annotate(evidence, ax, root, root, manifest, None, "test", "project", "a"*40)
                if expected:
                    entry, = evidence["dependencies"]["proofTermAssumptions"]
                    self.assertEqual((entry["theorem"], entry["definition"]["package"],
                                      entry["definition"]["module"]), ("claim", "dep", "Deps"))

    def test_old_pin(self):
        result = self.verify(self.build("theorem claim : True := True.intro", tc="leanprover/lean4:v4.14.0"))
        self.assertEqual(result["proofReplay"]["status"], "unavailable", result)


class PolicyAndAttribution(unittest.TestCase):
    def test_budgets_and_expected_targets(self):
        self.assertEqual(run_checker([sys.executable, "-c", "import time; time.sleep(1)"], 0.01)["status"], "resource_limit")
        self.assertEqual(run_checker(["missing-cleansheet-checker"], 1)["status"], "unavailable")
        with self.assertRaises(ValueError):
            sanitized_comparator({"challenge_module": "C", "solution_module": "S", "theorem_names": ["x"]}, ["y"])
        cfg = sanitized_comparator({"challenge_module": "C", "solution_module": "S", "theorem_names": ["x"],
                                    "external_kernels": {"custom": ["project-checker"]}}, ["x"])
        self.assertNotIn("external_kernels", cfg)

    def test_dependency_attribution_and_readme(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = root / "project"
            project.mkdir()
            pkg = root / "fork"
            pkg.mkdir()
            (pkg / "Defs.lean").write_text('axiom used : True\naxiom unused : True\nelab "byGate" : tactic => do\n  let d ← Std.Time.PlainDate.now\n', encoding="utf8")
            (project / "Main.lean").write_text("theorem claim : True := by byGate")
            (project / "README.md").write_text("| Theorem 1 | `claim` |\n| Lemma 2 | `thm_α` |\n| Corollary 3 | `bad..name` |\n", encoding="utf8")
            self.assertEqual(readme_targets(project), ["claim"])
            ax = {"axioms_by_theorem": {"claim": ["used"]}, "assumption_modules": {"used": "Defs"}}
            for rev in ["a"*40, "b"*40]:
                ev = {"targets": ["claim"]}
                annotate(ev, ax, project, project, [{"type": "git", "name": "fork",
                    "url": "https://github.com/reviewer/mathlib4", "rev": rev}], root, "test", "project", "c"*40)
                deps = ev["dependencies"]
                self.assertEqual([v["axiom"] for v in deps["proofTermAssumptions"]], ["used"])
                self.assertEqual(deps["proofTermAssumptions"][0]["definition"]["module"], "Defs")
                self.assertEqual(deps["proofTermAssumptions"][0]["definition"]["revision"], rev)
                self.assertEqual(deps["proofTermAssumptions"][0]["definition"]["origin"], "third-party manifest entry")
                self.assertEqual(deps["constructionUses"][0]["location"]["ambientReads"], ["Std.Time.PlainDate.now"])

    def test_srcdir_attribution_and_challenge_error_preserves_packet(self):
        import verify_exports
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project, pkg = root / "project", root / "dep"
            (pkg / "src" / "Sub").mkdir(parents=True)
            project.mkdir()
            (pkg / "src" / "Sub" / "Defs.lean").write_text("axiom used : True\n", encoding="utf8")
            ev = {"targets": ["claim"]}
            ax = {"axioms_by_theorem": {"claim": ["used"]}, "assumption_modules": {"used": "Sub.Defs"}}
            annotate(ev, ax, project, project, [{"type": "git", "name": "dep",
                "url": "https://github.com/reviewer/dep", "rev": "a"*40}], root, "test", "project", "c"*40)
            self.assertEqual(ev["dependencies"]["proofTermAssumptions"][0]["definition"]["path"], "src/Sub/Defs.lean")

            bindir = root / "bin"
            bindir.mkdir()
            (bindir / "leanchecker").write_text("")
            (bindir / "leanexport").write_text("")
            inputs = root / "inputs"
            inputs.mkdir()
            export_lines = [
                {"meta": {"format": {"version": "3.1.0"}}},
                {"in": 1, "str": {"pre": 0, "str": "True"}},
                {"in": 2, "str": {"pre": 0, "str": "claim"}},
                {"ie": 1, "const": {"name": 1, "us": []}},
                {"thm": {"name": 2, "levelParams": [], "type": 1, "value": 1}},
            ]
            (inputs / "solution.ndjson").write_text("\n".join(json.dumps(r) for r in export_lines) + "\n")
            (inputs / "challenge.ndjson").write_text("")  # Empty/invalid challenge export
            policy = {
                "targets": ["claim"],
                "targetOrigin": "reviewer",
                "toolchain": TC,
                "secondary": False,
                "challengeOrigin": "repository",
                "comparison": {"challenge_module": "Challenge", "solution_module": "Solution",
                               "theorem_names": ["claim"], "permitted_axioms": STANDARD},
            }
            def fake_checker(cmd, _timeout):
                if "--from-export" in cmd and len(cmd) == 2:
                    return {"status": "rejected", "exitCode": 1, "detail": "Exactly one export file expected"}
                return {"status": "accepted", "exitCode": 0, "detail": ""}
            with patch.object(verify_exports, "run_checker", side_effect=fake_checker):
                res = verify_exports.verify(policy, inputs, bindir, 10)
            self.assertEqual(res["proofReplay"]["status"], "accepted")
            self.assertEqual(res["statementComparison"]["status"], "inconclusive")
            self.assertIn("claim", res["readingPacket"]["declarations"])

            # Pre-4.35 / non-export toolchain reports statementComparison as unavailable
            empty_bin = root / "old_bin"
            empty_bin.mkdir()
            old_res = verify_exports.verify(policy, inputs, empty_bin, 10)
            self.assertEqual(old_res["proofReplay"]["status"], "unavailable")
            self.assertEqual(old_res["statementComparison"]["status"], "unavailable")

    def test_comparator_modes_and_challenge_export_without_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = root / "proj"
            project.mkdir()
            (project / "lean-toolchain").write_text("leanprover/lean4:v4.14.0\n", encoding="utf8")
            (project / "lakefile.toml").write_text('name = "proj"\ndefaultTargets = ["Main"]\n[[lean_lib]]\nname = "Main"\n')
            (project / "Main.lean").write_text("theorem claim : True := trivial\n", encoding="utf8")
            challenge = root / "independent.ndjson"
            challenge.write_text('{"meta":{"format":{"version":"3.1.0"}}}\n', encoding="utf8")

            def run_case(extra_args, comp_status, with_config=True):
                cfg_path = project / "comparator.json"
                if with_config:
                    cfg_path.write_text(json.dumps({
                        "challenge_module": "Challenge",
                        "solution_module": "Solution",
                        "theorem_names": ["claim"],
                        "permitted_axioms": STANDARD,
                    }))
                elif cfg_path.exists():
                    cfg_path.unlink()
                seen_policy = {}
                def fake_verify(handoff, *_args):
                    seen_policy.update(json.loads((handoff / "policy.json").read_text()))
                    return {
                        "targets": ["claim"],
                        "proofReplay": {"status": "unavailable" if comp_status == "unavailable" else "accepted"},
                        "statementComparison": {"status": comp_status},
                    }
                out_path = root / "out.json"
                argv = ["cleanroom", "--repo-dir", str(project), "--commit-sha", "a"*40, "--out", str(out_path), *extra_args]
                phase_b = {"build_status": "pass", "exit_code": 0, "wall_time_sec": 0.1,
                           "axioms_audit": {"total_theorems_checked": 1, "axioms_by_theorem": {"claim": []}},
                           "export_targets": ["claim"]}
                with patch.object(sys, "argv", argv), \
                     patch.object(run_cleanroom, "_ensure_toolchain"), \
                     patch.object(run_cleanroom.subprocess, "check_output", return_value="sha256:" + "0"*64 + " linux/amd64\n"), \
                     patch.object(run_cleanroom, "_run_phase_b", return_value=(phase_b, [])), \
                     patch.object(run_cleanroom, "_verify_artifacts", side_effect=fake_verify), \
                     self.assertRaises(SystemExit) as cm:
                    run_cleanroom.main()
                return cm.exception.code, seen_policy

            # Best-effort --run-comparator preserves pass on unavailable, fails on rejected
            self.assertEqual(run_case(["--run-comparator"], "unavailable")[0], 0)
            self.assertEqual(run_case(["--run-comparator"], "rejected")[0], 1)
            # --require-comparator fails on unavailable, passes on accepted
            self.assertEqual(run_case(["--require-comparator"], "unavailable")[0], 1)
            self.assertEqual(run_case(["--require-comparator"], "accepted")[0], 0)
            # --challenge-export + --theorem works without comparator.json and requires match
            code_ok, pol = run_case(["--challenge-export", str(challenge), "--theorem", "claim"], "accepted", with_config=False)
            self.assertEqual(code_ok, 0)
            self.assertTrue(pol.get("useBuiltModules"))
            self.assertEqual(pol["comparison"]["theorem_names"], ["claim"])
            self.assertEqual(run_case(["--challenge-export", str(challenge), "--theorem", "claim"], "unavailable", with_config=False)[0], 1)


if __name__ == "__main__":
    result = unittest.main(exit=False).result
    if STORE and result.skipped:
        raise SystemExit("The Docker suite requires every selected test to run.")
    sys.exit(0 if result.wasSuccessful() else 1)
