"""Compare the baseline and working tree on fixed offline projects.

Set CLEANSHEET_TEST_ELAN to a Docker volume or absolute elan store containing 4.35.
Outputs JSON lines with wall time and byte size of each dynamic report.
"""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

from cleanroom_exports import STORE, IMAGE, TC
import run_cleanroom as current


class Mount(str):
    def resolve(self):
        return self


def benchmark(old, project, kind, root):
    project.mkdir()
    (project / "lean-toolchain").write_text(TC)
    config = 'name = "suite"\ndefaultTargets = ["Solution"]\n[[lean_lib]]\nname = "Solution"\n'
    proof = "theorem claim : True := True.intro\n"
    if kind == "challenge":
        config += '[[lean_lib]]\nname = "Challenge"\n'
        (project / "Challenge.lean").write_text("theorem claim : True := by sorry\n")
        (project / "comparator.json").write_text(json.dumps(dict(solution_module="Solution", challenge_module="Challenge",
            theorem_names=["claim"], permitted_axioms=["Classical.choice", "propext", "Quot.sound"])))
    if kind == "dependencies":
        imports = []
        for i in range(12):
            pkg = project / "vendor" / f"dep{i}"
            pkg.mkdir(parents=True)
            mod = f"Dep{i}"
            (pkg / "lakefile.toml").write_text(f'name = "dep{i}"\n[[lean_lib]]\nname = "{mod}"\n')
            (pkg / (mod + ".lean")).write_text(f"namespace {mod}\n" + "\n".join(
                f"def f{j} (n : Nat) := n + {j}" for j in range(32)) + f"\nend {mod}\n")
            config += f'[[require]]\nname = "dep{i}"\npath = "vendor/dep{i}"\n'
            imports.append("import " + mod)
        proof = "\n".join(imports) + "\ntheorem claim : Dep11.f31 0 = 31 := rfl\n"
    (project / "lakefile.toml").write_text(config)
    (project / "Solution.lean").write_text(proof, encoding="utf8")
    (project / "README.md").write_text("| Theorem 1 | `claim` |\n")
    for label, runner in [("base", old), ("proposed", current)]:
        output = root / f"{kind}-{label}.json"
        original_build = runner._run_phase_b
        def build(*args, **kwargs):
            if kwargs:
                kwargs["elan_cache"] = Mount(STORE)
            else:
                args = (args[0], Mount(STORE), *args[2:])
            return original_build(*args, **kwargs)
        argv = ["benchmark", "--repo-dir", str(project), "--out", str(output), "--image", IMAGE,
                "--memory", "2g", "--timeout", "150"]
        if kind == "challenge":
            argv.append("--run-comparator")
        if runner is current:
            verify = current._verify_artifacts
            extra = patch.object(current, "_verify_artifacts",
                side_effect=lambda h, _, *args: verify(h, Mount(STORE), *args))
        else:
            extra = patch.object(old, "_log", lambda msg: None)
        t = time.monotonic()
        with patch.object(sys, "argv", argv), patch.object(runner, "_ensure_toolchain"), patch.object(runner, "_run_phase_b", build), extra:
            try:
                runner.main()
            except SystemExit:
                pass
        report = json.loads(output.read_text(encoding="utf8"))
        assert report["build"]["passed"] and report["axioms"]["clean"], report
        evidence = report.get("verificationEvidence", {})
        if runner is current:
            assert evidence["proofReplay"]["status"] == "accepted", evidence
        print(json.dumps(dict(project=kind, version=label, seconds=round(time.monotonic()-t, 2),
            bytes=output.stat().st_size, replay=evidence.get("proofReplay", {}).get("status"),
            comparison=report.get("comparator", {}).get("passed"))), flush=True)


if __name__ == "__main__":
    if not STORE:
        raise SystemExit("Set CLEANSHEET_TEST_ELAN to an existing store")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        baseline = root / "baseline.py"
        baseline.write_bytes(subprocess.check_output(["git", "show", "9fbcc0b:v2/sandbox/run_cleanroom.py"]))
        spec = importlib.util.spec_from_file_location("baseline", baseline)
        old = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(old)
        for kind in ("conventional", "dependencies", "challenge"):
            benchmark(old, root / kind, kind, root)
