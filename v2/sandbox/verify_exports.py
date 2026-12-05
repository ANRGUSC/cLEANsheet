"""Offline verifier entrypoint. Only auditor policy, bounded NDJSON and the toolchain are mounted."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

MAX_BYTES = 64 * 1024 * 1024
MAX_TARGETS = 32
NAME = re.compile(r"[A-Za-z_][A-Za-z_0-9']*(?:\.[A-Za-z_][A-Za-z_0-9']*)*")
STANDARD = ["propext", "Classical.choice", "Quot.sound"]


def checked_names(names):
    if not isinstance(names, list) or not 0 < len(names) <= MAX_TARGETS:
        raise ValueError("Expected 1 to 32 named targets")
    if any(not isinstance(n, str) or len(n) > 240 or not NAME.fullmatch(n) for n in names):
        raise ValueError("Unsupported declaration name")
    if len(set(names)) != len(names):
        raise ValueError("Duplicate targets")
    return names


def sanitized_comparator(config, expected):
    modules = checked_names([config["challenge_module"], config["solution_module"]])
    names = checked_names(config["theorem_names"])
    if expected and set(expected) != set(names):
        raise ValueError("Configured theorems differ from the reviewer target list")
    allowed = config.get("permitted_axioms", STANDARD)
    if not isinstance(allowed, list) or any(a not in STANDARD for a in allowed):
        raise ValueError("Requested axioms exceed auditor policy")
    if config.get("definition_names"):
        raise ValueError("Definition holes are outside current comparison coverage")
    return dict(challenge_module=modules[0], solution_module=modules[1], theorem_names=names,
                permitted_axioms=sorted(set(allowed)))


def run_checker(command, timeout):
    # A checker diagnostic can be large. Keep it inside bounded scratch space.
    with tempfile.TemporaryFile() as log:
        try:
            rc = subprocess.run(command, stdout=log, stderr=subprocess.STDOUT,
                                timeout=timeout, stdin=subprocess.DEVNULL).returncode
        except FileNotFoundError:
            return {"status": "unavailable"}
        except subprocess.TimeoutExpired:
            return {"status": "resource_limit", "detail": "checker timeout"}
        log.seek(max(0, log.tell() - 1600))
        detail = log.read(1600).decode("utf8", errors="replace")
    status = "accepted" if rc == 0 else "rejected" if rc == 1 else "inconclusive"
    if rc in (-9, 137, -25, 153):
        status = "resource_limit"
    return {"status": status, "exitCode": rc, "detail": detail}


def inventory(path, targets):
    # Only retain names and target kinds. Reject excessive tables before replay.
    names = {0: ""}
    found = set()
    declared = set()
    digest = hashlib.sha256()
    size = path.stat().st_size
    if not 0 < size < MAX_BYTES:
        raise ValueError("Empty or oversized export")
    with path.open("rb") as stream:
        for i, line in enumerate(stream):
            if i >= 500_000 or len(line) > 1024 * 1024:
                raise ValueError("Export index budget exhausted")
            digest.update(line)
            row = json.loads(line)
            if i == 0 and row.get("meta", {}).get("format", {}).get("version") != "3.1.0":
                raise ValueError("Unsupported export format")
            if "in" in row:
                part = row["str"] if "str" in row else row["num"]
                parent = names[part["pre"]]
                child = str(part.get("str", part.get("i")))
                name = parent + "." + child if parent else child
                if len(name) > 2048 or row["in"] in names:
                    raise ValueError("Unsupported name table")
                names[row["in"]] = name
            for kind in ("axiom", "def", "thm", "opaque", "inductive"):
                if kind not in row:
                    continue
                ds = (d for group in row[kind].values() for d in group) if kind == "inductive" else [row[kind]]
                for d in ds:
                    name = names[d["name"]]
                    if name in declared:
                        raise ValueError("Duplicate declaration in export")
                    declared.add(name)
                    if name in targets and kind == "thm":
                        found.add(name)
    return {"sha256": digest.hexdigest(), "bytes": size, "coveredTheorems": sorted(found)}


def verify(policy, root, bindir, timeout):
    targets = checked_names(policy["targets"])
    solution = root / "solution.ndjson"
    out = {"targets": targets, "targetOrigin": policy["targetOrigin"], "toolchain": policy["toolchain"],
           "trustedImports": [], "scope": "declarations in the supplied export and their exported dependencies",
           "proofReplay": {"status": "inconclusive"}, "secondChecker": {"status": "not_requested"},
           "statementComparison": {"status": "not_requested"}}
    if policy["secondary"]:
        out["secondChecker"] = {"status": "inconclusive"}
    if policy.get("comparison"):
        out["statementComparison"] = {"status": "inconclusive"}
    official = bindir / "leanchecker"
    if not official.is_file() or not (bindir / "leanexport").is_file():
        out["proofReplay"] = {"status": "unavailable", "tool": "leanchecker --from-export"}
        if policy.get("comparison"):
            out["statementComparison"] = {"status": "unavailable", "detail": "toolchain lacks export-based comparison"}
        return out
    probe = run_checker([official, "--from-export"], min(timeout, 10))
    if "Exactly one export file expected" not in probe.get("detail", ""):
        out["proofReplay"] = {"status": "unavailable", "detail": "checker did not advertise export replay"}
        if policy.get("comparison"):
            out["statementComparison"] = {"status": "unavailable", "detail": "toolchain lacks export-based comparison"}
        return out
    artifact = inventory(solution, targets)
    out["artifact"] = artifact
    if set(artifact["coveredTheorems"]) != set(targets):
        out["proofReplay"]["detail"] = "Requested theorems missing from immutable solution export"
        return out
    out["proofReplay"] = {"tool": "leanchecker --from-export",
                          **run_checker([official, "--from-export", solution], timeout)}
    if out["proofReplay"]["status"] == "accepted":
        out["axiomPolicy"] = {"tool": "lake check --from-export", "permittedAxioms": STANDARD,
                              **run_checker([bindir / "lake", "check", "--from-export", solution,
                                             "--inadvisably-no-sandbox"], timeout)}
    if policy["secondary"]:
        out["secondChecker"] = {"status": "inconclusive", "detail": "Official replay prerequisite"}
    if policy["secondary"] and out["proofReplay"]["status"] == "accepted":
        cfg = {"export_file_path": str(solution), "use_stdin": False, "permitted_axioms": STANDARD,
               "unpermitted_axiom_hard_error": False, "nat_extension": True, "string_extension": True,
               "num_threads": 1}
        Path("nanoda.json").write_text(json.dumps(cfg))
        out["secondChecker"] = {"tool": "nanoda", "sha256": artifact["sha256"], "targets": targets,
                                **run_checker([bindir / "nanoda_bin", "nanoda.json"], timeout)}
    if policy.get("comparison"):
        cfg = sanitized_comparator(policy["comparison"], targets)
        challenge = root / "challenge.ndjson"
        try:
            info = inventory(challenge, targets)
        except (ValueError, OSError, KeyError, TypeError) as err:
            out["statementComparison"] = {"status": "inconclusive", "detail": str(err)[:500]}
        else:
            comparison = {"challenge": info, "origin": policy["challengeOrigin"], "permittedAxioms": cfg["permitted_axioms"],
                          "targets": targets, "status": "inconclusive"}
            out["statementComparison"] = comparison
            if set(info["coveredTheorems"]) == set(targets):
                Path("comparator.json").write_text(json.dumps(cfg))
                # Both exports are supplied. Lake never evaluates a project here.
                # The outer process is already inside an offline, read-only container.
                comparison.update(run_checker([bindir / "lake", "comparator", "--config", "comparator.json",
                    "--challenge-from-export", challenge, "--solution-from-export", solution,
                    "--inadvisably-no-sandbox"], timeout))
            else:
                comparison["detail"] = "Requested theorems missing from challenge export"
    if out["proofReplay"]["status"] == "accepted":
        from reading_packet import reading_packet
        try:
            out["readingPacket"] = reading_packet(solution, targets)
        except (ValueError, KeyError, TypeError, RecursionError) as exc:
            out["readingPacket"] = {"status": "partial", "omissions": [str(exc)[:500]]}
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--policy", type=Path, required=True)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--bin", type=Path, required=True)
    parser.add_argument("--timeout", type=int, default=90)
    args = parser.parse_args()
    policy = json.loads(args.policy.read_text())
    os.environ["PATH"] = f"{args.bin}:/usr/bin:/bin"
    with tempfile.TemporaryDirectory() as scratch:
        os.chdir(scratch)
        try:
            report = verify(policy, args.input, args.bin, args.timeout)
        except (OSError, ValueError, KeyError, TypeError, RecursionError) as err:
            report = {"targets": policy["targets"], "proofReplay": {"status": "inconclusive", "detail": str(err)[:500]}}
        print(json.dumps(report))


if __name__ == "__main__":
    main()
