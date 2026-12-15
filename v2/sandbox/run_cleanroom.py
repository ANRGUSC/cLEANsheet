#!/usr/bin/env python3
"""Two-phase clean-room Lean 4 verification orchestrator for cLEANsheet v2.

Ported and generalized from `ANRGUSC/lean-engineering-study/sandbox/run_sandbox_audit.py`.

Security Boundary:
  Phase A (Trusted Host Cache Prep — ZERO untrusted repo code mounted or executed):
    - Parses ONLY `lean-toolchain` (strict regex validated) and `lake-manifest.json`
      (pure JSON; `lakefile.lean` is never executed in Phase A).
    - Installs exact pinned Lean 4 toolchain via `elan` into `<cache>/elan`.
    - Pre-fetches Mathlib `.olean` caches (`lake exe cache get` on a synthetic project)
      and clones ALL additional pinned `rev` Git dependencies with `core.hooksPath=/dev/null`.

  Phase B (Isolated Ephemeral Container — `--network=none`, Unprivileged):
    - Runs `docker run --rm` with:
        --network=none
        --user=65534:65534
        --cap-drop=ALL
        --security-opt=no-new-privileges:true
        --read-only
        --tmpfs /work:rw,size=4g,mode=1777
        --tmpfs /tmp:rw,size=2g,mode=1777
        --cpus=2 --memory=8g --pids-limit=256
        -v <elan_cache>:/opt/elan:ro
        -v <repo_dir>:/src/repo:ro
        -v <pkg_cache>:/src/packages:ro
    - Executes `lake build` + programmatic `Lean.collectAxioms` across all built project theorems.

Emits `cleansheet-dynamic.v2.json` conforming to `DynamicVerificationReportV2`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import tarfile
import shutil
import tempfile
import uuid
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

VERIFIER_VERSION = "2.3.0"
RUBRIC_VERSION = "1.2.0"
DEFAULT_IMAGE = "ghcr.io/anrgusc/cleansheet-sandbox:v2"
TOOLCHAIN_RE = re.compile(r"^leanprover/lean4:v4\.\d+\.\d+(?:-rc\d+)?$")
SHA_RE = re.compile(r"^[0-9a-f]{7,40}$", re.IGNORECASE)
MATHLIB_URL = "https://github.com/leanprover-community/mathlib4"
STANDARD_AXIOMS = {"propext", "Classical.choice", "Quot.sound"}


def _log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def _report_progress(
    *,
    phase: str,
    message: str,
    owner: str | None,
    repo: str | None,
    commit_sha: str,
    subdir: str,
) -> None:
    """Best-effort live phase callback from the trusted host harness (never called inside Phase B)."""
    url = os.environ.get("CLEANSHEET_PROGRESS_URL", "").strip()
    secret = os.environ.get("CLEANSHEET_PROGRESS_SECRET", "").strip()
    if not url or not secret or not owner or not repo:
        return
    payload: dict[str, Any] = {
        "owner": owner,
        "repo": repo,
        "commitSha": commit_sha,
        "subdir": subdir,
        "runComparator": os.environ.get("CLEANSHEET_COMPARATOR", "").lower() == "true",
        "phase": phase,
        "message": message,
    }
    run_url = os.environ.get("CLEANSHEET_RUN_URL", "").strip()
    if run_url:
        payload["actionsUrl"] = run_url
    try:
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {secret}",
                "User-Agent": f"cLEANsheet-Runner/{VERIFIER_VERSION}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5):
            _log(f"[progress] notified worker ({phase}): {message}")
    except Exception as exc:
        _log(f"[progress] non-fatal callback skip ({phase}): {exc}")


def _get_git_sha(repo_dir: Path) -> str:
    if (repo_dir / ".git").exists():
        proc = subprocess.run(
            ["git", "-C", str(repo_dir), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return proc.stdout.strip().lower()
    # Deterministic fallback hash if auditing a non-git checkout
    h = hashlib.sha256()
    for p in sorted(repo_dir.rglob("*.lean")):
        if ".git" in p.parts or ".lake" in p.parts:
            continue
        h.update(p.relative_to(repo_dir).as_posix().encode("utf-8") + b"\0")
        h.update(p.read_bytes() + b"\0")
    return h.hexdigest()[:40]


def _resolve_project_dir(repo_dir: Path, subdir: str) -> Path:
    if not subdir:
        return repo_dir
    clean = subdir.strip().strip("/")
    candidate = (repo_dir / clean).resolve()
    repo_resolved = repo_dir.resolve()
    try:
        candidate.relative_to(repo_resolved)
    except ValueError as exc:
        raise ValueError(f"Subdir escapes repository root: {subdir!r}") from exc
    return candidate


def _read_validated_toolchain(proj_dir: Path, repo_dir: Path) -> str | None:
    """Walk upward from proj_dir to repo_dir to locate and strictly validate `lean-toolchain`."""
    cur = proj_dir.resolve()
    root = repo_dir.resolve()
    while True:
        tc_path = cur / "lean-toolchain"
        if tc_path.is_file():
            tc = tc_path.read_text(encoding="utf-8").strip()
            if not TOOLCHAIN_RE.match(tc):
                raise ValueError(
                    f"Unsupported or unpinned lean-toolchain {tc!r} (expected leanprover/lean4:v4.x.y)"
                )
            return tc
        if cur == root:
            return None
        cur = cur.parent


def _ensure_toolchain(toolchain: str, elan_cache: Path, image: str) -> None:
    """Phase A: Install Lean 4 toolchain into elan_cache inside a clean container (no repo mounted)."""
    elan_cache.mkdir(parents=True, exist_ok=True)
    tc_dir_name = toolchain.replace("/", "--").replace(":", "---")
    if (elan_cache / "toolchains" / tc_dir_name / "bin" / "lean").is_file():
        _log(f"[Phase A] Toolchain cached: {toolchain}")
        return
    _log(f"[Phase A] Installing toolchain {toolchain} ...")
    cmd = [
        "docker",
        "run",
        "--rm",
        "--entrypoint",
        "bash",
        "-v",
        f"{elan_cache.resolve()}:/opt/elan:rw",
        image,
        "-c",
        f"set -euo pipefail; elan toolchain install '{toolchain}'; chmod -R a+rX /opt/elan",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"Phase A toolchain install failed for {toolchain}:\n{proc.stderr[-1500:]}\n{proc.stdout[-1500:]}")
    _log(f"[Phase A] Installed toolchain: {toolchain}")


def _validate_manifest_path_deps(proj_dir: Path, repo_dir: Path, manifest_pkgs: list[dict[str, Any]]) -> list[str]:
    """Return list of escaping/missing `type == 'path'` dependency dirs."""
    bad: list[str] = []
    root_resolved = repo_dir.resolve()
    for p in manifest_pkgs:
        if p.get("type") != "path":
            continue
        dep_dir = str(p.get("dir") or "")
        if not dep_dir:
            bad.append("<empty>")
            continue
        resolved = (proj_dir / dep_dir).resolve()
        try:
            resolved.relative_to(root_resolved)
        except ValueError:
            bad.append(dep_dir)
            continue
        if not resolved.exists():
            bad.append(dep_dir)
    return bad


def _prepare_dependencies(
    toolchain: str,
    manifest_pkgs: list[dict[str, Any]],
    elan_cache: Path,
    pkgs_cache: Path,
    image: str,
) -> Path | None:
    """Phase A: Pre-fetch Mathlib `.olean` cache + plain git clones of ALL extra pinned rev deps."""
    git_pkgs = [p for p in manifest_pkgs if p.get("type") == "git"]
    if not git_pkgs:
        return None

    for p in git_pkgs:
        name, url, rev = (str(p.get(k) or "") for k in ("name", "url", "rev"))
        release_tag = name == "mathlib" and url.removesuffix(".git") == MATHLIB_URL and re.fullmatch(
            r"v4\.\d+\.\d+(?:-rc\d+)?", rev)
        if (not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]*", name)
                or not re.fullmatch(r"https://(?:github|gitlab)\.com/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*/)+[A-Za-z0-9_-][A-Za-z0-9_.-]*", url)
                or not (SHA_RE.fullmatch(rev) or release_tag)):
            raise ValueError(f"Unsupported package name, origin or revision for {name!r}")

    key_material = json.dumps(
        {
            "preparer": VERIFIER_VERSION,
            "tc": toolchain,
            "pkgs": sorted((str(p.get("name", "")), str(p.get("url", "")), str(p.get("rev", ""))) for p in git_pkgs),
        },
        sort_keys=True,
    )
    cache_key = hashlib.sha256(key_material.encode("utf-8")).hexdigest()[:16]
    pkg_dir = pkgs_cache / cache_key / "packages"
    meta_dir = pkgs_cache / cache_key / "meta"
    done_marker = pkgs_cache / cache_key / ".ready"

    if done_marker.is_file() and pkg_dir.is_dir():
        _log(f"[Phase A] Dependency cache hit: {cache_key} ({len(git_pkgs)} git pkgs)")
        return pkg_dir

    pkg_dir.mkdir(parents=True, exist_ok=True)
    meta_dir.mkdir(parents=True, exist_ok=True)

    mathlib_pkg = next(
        (
            p
            for p in git_pkgs
            if p.get("name") == "mathlib"
            and str(p.get("url") or "").removesuffix(".git") == MATHLIB_URL
        ),
        None,
    )

    if mathlib_pkg is not None:
        m_url = str(mathlib_pkg["url"])
        m_rev = str(mathlib_pkg["rev"])
        synth_lakefile = (
            'name = "cleansheet_synth"\n'
            'version = "0.1.0"\n\n'
            '[[require]]\n'
            'name = "mathlib"\n'
            f'git = "{m_url}"\n'
            f'rev = "{m_rev}"\n'
        )
        (meta_dir / "lakefile.toml").write_text(synth_lakefile, encoding="utf-8")
        # Resolve the canonical checkout's own dependency closure. Repository-supplied
        # manifest configuration must never be evaluated by the networked prep step.
        (meta_dir / "lake-manifest.json").unlink(missing_ok=True)

    extra_git_pkgs = [p for p in git_pkgs if p is not mathlib_pkg]

    tc_dir_name = toolchain.replace("/", "--").replace(":", "---")
    lines = [
        "set -euo pipefail",
        "export ELAN_HOME=/opt/elan",
        f"export PATH=/opt/elan/toolchains/{tc_dir_name}/bin:$PATH",
        "export HOME=/tmp",
    ]

    if mathlib_pkg is not None:
        lines.extend([
            "mkdir -p /tmp/synth/.lake",
            f"echo '{toolchain}' > /tmp/synth/lean-toolchain",
            "cp /meta/lakefile.toml /tmp/synth/lakefile.toml",
            "cd /tmp/synth",
            "lake update --keep-toolchain",
            "lake exe cache get",
            "rm -rf /out_pkgs/*",
            "cp -a /tmp/synth/.lake/packages/. /out_pkgs/",
        ])

    for ep in extra_git_pkgs:
        name = str(ep.get("name") or "")
        url = str(ep.get("url") or "")
        rev = str(ep.get("rev") or "")
        norm_url = url.removesuffix(".git")
        norm_rev = rev.lower()
        # Preserve a warmed tree only when both origin and pinned revision agree.
        lines.extend([
            f"if test -d '/out_pkgs/{name}/.git' && "
            f"test \"$(git -C '/out_pkgs/{name}' rev-parse HEAD)\" = '{norm_rev}' && "
            f"test \"$(git -C '/out_pkgs/{name}' remote get-url origin | sed 's/\\.git$//')\" = '{norm_url}'; then :; else",
            f"rm -rf '/out_pkgs/{name}'",
            f"git -c core.hooksPath=/dev/null clone --filter=blob:none --no-checkout '{url}' '/out_pkgs/{name}'",
            f"git -c core.hooksPath=/dev/null -C '/out_pkgs/{name}' checkout --detach '{rev}'",
            "fi",
        ])

    lines.append("chmod -R a+rX /out_pkgs /meta")
    script = "\n".join(lines)

    _log(
        f"[Phase A] Preparing dependencies ({cache_key}, mathlib={mathlib_pkg is not None}, "
        f"extra={[p.get('name') for p in extra_git_pkgs]}) ..."
    )
    t0 = time.monotonic()
    cmd = [
        "docker",
        "run",
        "--rm",
        "--entrypoint",
        "bash",
        "-v",
        f"{elan_cache.resolve()}:/opt/elan:rw",
        "-v",
        f"{pkg_dir.resolve()}:/out_pkgs:rw",
        "-v",
        f"{meta_dir.resolve()}:/meta:rw",
        image,
        "-c",
        script,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    dt = time.monotonic() - t0
    if proc.returncode != 0:
        raise RuntimeError(
            f"Phase A dependency prep failed ({dt:.1f}s):\n{proc.stderr[-1500:]}\n{proc.stdout[-1500:]}"
        )
    done_marker.write_text(datetime.now(timezone.utc).isoformat() + "\n", encoding="utf-8")
    _log(f"[Phase A] Dependency cache ready in {dt:.1f}s: {cache_key}")
    return pkg_dir


def _run_phase_b(
    repo_dir: Path,
    elan_cache: Path,
    pkg_dir: Path | None,
    image: str,
    entry_args: list[str],
    cpus: str,
    memory: str,
    pids_limit: int,
    timeout_sec: int,
    handoff: Path | None = None,
) -> tuple[dict[str, Any], list[str]]:
    """Phase B: Strictly isolated `--network=none --read-only` container build & axiom audit."""
    security_flags = [
        "--network=none",
        "--user=65534:65534",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges:true",
        "--read-only",
        f"--cpus={cpus}",
        f"--memory={memory}",
        f"--pids-limit={pids_limit}",
    ]
    cmd = [
        "docker",
        "run",
        "--rm",
        *security_flags,
        "--tmpfs",
        "/work:rw,size=4g,mode=1777",
        "--tmpfs",
        "/tmp:rw,size=2g,mode=1777",
        "-v",
        f"{elan_cache}:/opt/elan:ro",
        "-v",
        f"{repo_dir.resolve()}:/src/repo:ro",
    ]
    if pkg_dir is not None and pkg_dir.is_dir():
        cmd.extend(["-v", f"{pkg_dir.resolve()}:/src/packages:ro"])

    container_name = "cleansheet-build-" + uuid.uuid4().hex
    cmd.extend(["--name", container_name])
    cmd.extend(["-v", f"{Path(__file__).resolve().parent}:/opt/sandbox:ro"])
    if handoff:
        cmd.extend(["--ulimit", "fsize=67108864:67108864",
                    "-v", f"{handoff / 'policy.json'}:/policy.json:ro"])
        for role in ("solution", "challenge"):
            cmd.extend(["-v", f"{handoff / (role + '.ndjson')}:/handoff-{role}:rw"])
    cmd.append(image)
    cmd.extend(entry_args)

    t0 = time.monotonic()
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_sec + 60)
    except subprocess.TimeoutExpired:
        subprocess.run(["docker", "rm", "-f", container_name], capture_output=True, timeout=30)
        return (
            {
                "exit_code": 124,
                "build_status": "timeout",
                "wall_time_sec": round(time.monotonic() - t0, 2),
                "error_summary": f"Outer container timeout after {timeout_sec + 60}s",
                "axioms_audit": None,
            },
            security_flags,
        )

    for line in reversed(proc.stdout.splitlines()):
        if line.startswith("SANDBOX_RESULT_JSON:"):
            return json.loads(line[len("SANDBOX_RESULT_JSON:") :]), security_flags

    return (
        {
            "exit_code": proc.returncode if proc.returncode != 0 else 1,
            "build_status": "fail_runner",
            "wall_time_sec": round(time.monotonic() - t0, 2),
            "error_summary": (proc.stderr + "\n" + proc.stdout)[-1500:],
            "axioms_audit": None,
        },
        security_flags,
    )


def _ensure_readable_dir(path: Path, root: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    cur = path
    while True:
        cur.chmod(0o755)
        if cur == root or cur.parent == cur:
            break
        cur = cur.parent


def _is_reserved_path(path: Path) -> bool:
    if os.name != "nt":
        return False
    if hasattr(os.path, "isreserved"):
        return os.path.isreserved(path)
    return path.is_reserved()  # Windows on Python < 3.13


def freeze_revision(repo, commit, dest):
    """Stream a bounded git archive into an auditor-owned, private directory."""
    if not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("Controlled replay requires a full Git commit")
    dest.mkdir(mode=0o755)
    dest.chmod(0o755)
    count = total = 0
    with subprocess.Popen(["git", "-C", str(repo), "archive", "--format=tar", commit],
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        try:
            with tarfile.open(fileobj=proc.stdout, mode="r|") as archive:
                for member in archive:
                    count += 1
                    total += member.size
                    file = dest / member.name
                    if (count > 12000 or total > 128 * 1024 * 1024 or not file.resolve().is_relative_to(dest)
                            or _is_reserved_path(file) or ":" in member.name or "\\" in member.name):
                        raise ValueError("Unsupported archive path or source snapshot limit")
                    if member.isdir():
                        _ensure_readable_dir(file, dest)
                    elif member.isfile():
                        _ensure_readable_dir(file.parent, dest)
                        with archive.extractfile(member) as src, file.open("xb") as dst:
                            shutil.copyfileobj(src, dst, 64 * 1024)
                        file.chmod(0o755 if member.mode & 0o111 else 0o644)
                    else:
                        raise ValueError("Link or special entry outside controlled replay coverage")
            if proc.wait() != 0:
                raise ValueError("Git revision unavailable for controlled replay")
        finally:
            if proc.poll() is None:
                proc.kill()


def compare_builds(key, first, second, toolchain):
    outcomes = [{"value": value, "status": r.get("build_status"), "exitCode": r.get("exit_code"),
                 "detail": str(r.get("error_summary") or "")[:800]}
                for value, r in ((None, first), ("1", second))]
    statuses = {o["status"] for o in outcomes}
    changed = statuses == {"pass", "fail_build"}
    status = "different_outcomes" if changed else "both_passed" if statuses == {"pass"} else "inconclusive"
    return {"status": status, "variable": key, "outcomes": outcomes, "toolchain": toolchain,
            "platform": "Linux container", "supportBasis": "reviewer-selected admissible values",
            "gradeAffecting": changed, "ruleId": "dynamic_source_input_difference" if changed else None}


def _verify_artifacts(handoff, elan_cache, toolchain, image, security_flags, timeout):
    """Start after the build container has exited. Its project and packages are absent."""
    tc = toolchain.replace("/", "--").replace(":", "---")
    name = "cleansheet-verify-" + uuid.uuid4().hex
    command = ["docker", "run", "--rm", "--name", name, *security_flags, "--tmpfs", "/tmp:size=256m,mode=1777",
               "-v", f"{handoff}:/inputs:ro", "-v", f"{elan_cache}:/opt/elan:ro",
               "-v", f"{Path(__file__).resolve().parent}:/opt/sandbox:ro", "--entrypoint", "python3", image,
               "/opt/sandbox/verify_exports.py", "--policy", "/inputs/policy.json", "--input", "/inputs",
               "--bin", f"/opt/elan/toolchains/{tc}/bin", "--timeout", str(min(timeout, 90))]
    try:
        proc = subprocess.run(command, capture_output=True, timeout=min(timeout, 300), text=True)
        if proc.returncode == 0:
            return json.loads(proc.stdout)
        status = "resource_limit" if proc.returncode == 137 else "inconclusive"
        return {"proofReplay": {"status": status, "detail": proc.stderr[-500:]}}
    except subprocess.TimeoutExpired:
        subprocess.run(["docker", "rm", "-f", name], capture_output=True, timeout=30)
        return {"proofReplay": {"status": "resource_limit", "detail": "offline verifier time budget"}}


def _axiom_profile_label(
    total_theorems: int,
    std_axioms: list[str],
    nonstd_axioms: list[str],
) -> str:
    if total_theorems <= 0:
        return ""
    if nonstd_axioms:
        return "Non-standard axioms (" + ", ".join(sorted(set(nonstd_axioms))) + ")"
    if not std_axioms:
        return "Constructive (0 axioms)"
    ordered = sorted(set(std_axioms))
    if "Classical.choice" in ordered:
        return "Standard classical axioms (" + ", ".join(ordered) + ")"
    return "Standard Lean axioms (" + ", ".join(ordered) + ")"


def _format_v2_report(
    *,
    owner: str | None,
    repo: str | None,
    commit_sha: str,
    subdir: str,
    toolchain: str | None,
    image: str,
    runner_env: str,
    workflow_ref: str | None,
    security_flags: list[str],
    phase_b_res: dict[str, Any],
) -> dict[str, Any]:
    ax = phase_b_res.get("axioms_audit") or {}
    axioms_by_thm: dict[str, list[str]] = ax.get("axioms_by_theorem") or {}
    unexpected_axioms: list[dict[str, Any]] = []
    for thm, axs in axioms_by_thm.items():
        non_std = [a for a in axs if a not in STANDARD_AXIOMS]
        if non_std:
            unexpected_axioms.append({"theorem": thm, "axioms": axs})

    build_status = str(phase_b_res.get("build_status") or "fail_runner")
    build_passed = build_status == "pass" and int(phase_b_res.get("exit_code", 1)) == 0
    raw_fallback = phase_b_res.get("fallback_build")
    fallback_block: dict[str, Any] | None = None
    fallback_passed = False
    if isinstance(raw_fallback, dict):
        fallback_passed = bool(raw_fallback.get("passed"))
        fallback_block = {
            "targets": list(raw_fallback.get("targets") or []),
            "passed": fallback_passed,
            "exitCode": int(raw_fallback.get("exit_code", 1)),
            "wallTimeSec": float(raw_fallback.get("wall_time_sec", 0.0)),
            "builtModulesCount": int(raw_fallback.get("built_modules_count", 0)),
            **({"errorSummary": raw_fallback["error_summary"]} if raw_fallback.get("error_summary") else {}),
        }

    nonstd_detected = list(ax.get("nonstandard_axioms_detected") or [])
    std_used = list(ax.get("standard_axioms_used") or [])
    sorry_det = bool(ax.get("sorry_ax_detected", False))
    of_reduce_det = bool(ax.get("of_reduce_bool_detected", False))
    trust_comp_det = bool(ax.get("trust_compiler_detected", False))
    checked_theorems = int(ax.get("total_theorems_checked", 0))
    axiom_profile = str(ax.get("axiom_profile") or "").strip() or _axiom_profile_label(
        checked_theorems, std_used, nonstd_detected
    )
    ax_error = phase_b_res.get("axiom_check_error")
    if (build_passed or fallback_passed) and ax and not ax_error and checked_theorems <= 0:
        ax_error = (
            "Clean-room build succeeded, but Lean.collectAxioms audited 0 theorems "
            "(ensure theorem modules are built by default Lake targets and imported)."
        )
    audited_via_fallback = bool(phase_b_res.get("audited_via_fallback", False))
    axiom_clean = (
        (build_passed or fallback_passed)
        and ax is not None
        and bool(ax)
        and checked_theorems > 0
        and not ax_error
        and len(nonstd_detected) == 0
        and len(unexpected_axioms) == 0
        and not sorry_det
        and not of_reduce_det
        and not trust_comp_det
    )

    report: dict[str, Any] = {
        "schemaVersion": "cleansheet-dynamic.v2",
        "verifierVersion": VERIFIER_VERSION,
        "executedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "target": {
            **({"owner": owner} if owner else {}),
            **({"repo": repo} if repo else {}),
            "commitSha": commit_sha,
            **({"subdir": subdir} if subdir else {}),
        },
        "environment": {
            "networkMode": "none",
            "securityFlags": security_flags,
            **({"leanToolchain": toolchain} if toolchain else {}),
            "sandboxImage": image,
            "toolingCommit": os.environ.get("CLEANSHEET_TOOLING_SHA"),
            "rubricVersion": RUBRIC_VERSION,
            "runnerEnvironment": runner_env,
            **({"workflowRef": workflow_ref} if workflow_ref else {}),
        },
        "build": {
            "status": build_status,
            "exitCode": int(phase_b_res.get("exit_code", 1)),
            "passed": build_passed,
            "wallTimeSec": float(phase_b_res.get("wall_time_sec", 0.0)),
            **(
                {"builtModulesCount": int(phase_b_res["built_modules_count"])}
                if phase_b_res.get("built_modules_count") is not None
                else {}
            ),
            **(
                {"declaredLibs": list(phase_b_res["declared_libs"])}
                if phase_b_res.get("declared_libs")
                else {}
            ),
            **({"fallback": fallback_block} if fallback_block is not None else {}),
            **({"errorSummary": phase_b_res["error_summary"]} if phase_b_res.get("error_summary") else {}),
        },
        "axioms": {
            "clean": axiom_clean,
            "provenance": "build-side Lean.collectAxioms over compiled modules",
            "sampledTheorems": sorted(axioms_by_thm),
            "targetModulesCount": int(ax.get("target_modules_count", 0)),
            "builtTheorems": ax.get("built_theorems"),
            "auditedNames": ax.get("audited_names", [])[:512],
            "checkedTheorems": int(ax.get("total_theorems_checked", 0)),
            "standardAxiomsUsed": std_used,
            "nonstandardAxiomsDetected": nonstd_detected,
            **({"axiomProfile": axiom_profile} if axiom_profile else {}),
            **(
                {"constructiveTheorems": int(ax["constructive_theorem_count"])}
                if "constructive_theorem_count" in ax
                else {}
            ),
            **(
                {"classicalTheorems": int(ax["classical_theorem_count"])}
                if "classical_theorem_count" in ax
                else {}
            ),
            **(
                {"standardNonClassicalTheorems": int(ax["standard_nonclassical_theorem_count"])}
                if "standard_nonclassical_theorem_count" in ax
                else {}
            ),
            "sorryAxDetected": sorry_det,
            "ofReduceBoolDetected": of_reduce_det,
            "trustCompilerDetected": trust_comp_det,
            "unexpectedAxioms": unexpected_axioms,
            **({"auditedViaFallback": True} if audited_via_fallback else {}),
            **(
                {"wallTimeSec": float(phase_b_res["axiom_check_wall_time_sec"])}
                if phase_b_res.get("axiom_check_wall_time_sec") is not None
                else {}
            ),
            **({"error": ax_error} if ax_error else {}),
        },
    }
    if ax and "totalization_hazards_count" in ax:
        raw_by_construct = ax.get("totalization_hazards_by_construct") or {}
        by_construct = {
            str(k): int(v)
            for k, v in raw_by_construct.items()
            if isinstance(k, str) and int(v) > 0
        }
        raw_samples = ax.get("totalization_hazards_sample") or []
        samples = [
            {
                "decl": str(s.get("decl", "")),
                "construct": str(s.get("construct", "")),
                **({"type": str(s["type"])} if s.get("type") else {}),
            }
            for s in raw_samples
            if isinstance(s, dict) and s.get("decl") and s.get("construct")
        ][:40]
        report["totalizationHazards"] = {
            "count": int(ax.get("totalization_hazards_count", 0)),
            "byConstruct": by_construct,
            "samples": samples,
        }
    if ax and "noncomputable_statement_constants_count" in ax:
        raw_nc_consts = ax.get("noncomputable_statement_constants") or []
        nc_consts = [str(c) for c in raw_nc_consts if isinstance(c, str) and c][:40]
        raw_nc_samples = ax.get("noncomputable_statement_samples") or []
        nc_samples = []
        for s in raw_nc_samples:
            if not isinstance(s, dict) or not s.get("theorem"):
                continue
            consts = [str(c) for c in (s.get("constants") or []) if isinstance(c, str) and c][:10]
            if consts:
                nc_samples.append({"theorem": str(s["theorem"]), "constants": consts})
            if len(nc_samples) >= 40:
                break
        report["noncomputableStatements"] = {
            "constantCount": int(ax.get("noncomputable_statement_constants_count", len(nc_consts))),
            "theoremCount": int(ax.get("noncomputable_statement_theorems_count", len(nc_samples))),
            "constants": nc_consts,
            "samples": nc_samples,
        }
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="cLEANsheet v2 two-phase clean-room Lean 4 verifier")
    ap.add_argument("--repo-dir", required=True, help="Path to local repository checkout")
    ap.add_argument("--subdir", default="", help="Optional project subdirectory inside repo")
    ap.add_argument("--owner", default="", help="Repository owner (metadata)")
    ap.add_argument("--repo", default="", help="Repository name (metadata)")
    ap.add_argument("--commit-sha", default="", help="Pinned 40-char commit SHA (auto-detected if omitted)")
    ap.add_argument("--image", default=os.environ.get("CLEANSHEET_SANDBOX_IMAGE", DEFAULT_IMAGE))
    ap.add_argument("--cache-dir", default=os.environ.get("CLEANSHEET_CACHE_DIR", str(Path.home() / ".cache" / "cleansheet-v2")))
    ap.add_argument("--timeout", type=int, default=780, help="Build timeout in seconds (default 780s / 13m inside 15m job)")
    ap.add_argument("--cpus", default="2")
    ap.add_argument("--memory", default="8g")
    ap.add_argument("--pids-limit", type=int, default=256)
    ap.add_argument("--lake-targets", nargs="*", default=[])
    ap.add_argument("--module-prefixes", nargs="*", default=[])
    ap.add_argument("--run-comparator", action="store_true")
    ap.add_argument("--require-comparator", action="store_true", help="Fail unless independent statement comparison confirms a match")
    ap.add_argument("--require-export-replay", action="store_true")
    ap.add_argument("--theorem", action="append", default=[], help="Expected theorem name (repeatable)")
    ap.add_argument("--nanoda", action="store_true")
    ap.add_argument("--replay-env", help="Compare unset and 1 for a reviewer-identified CLEANSHEET_INPUT_* variable within declared support")
    ap.add_argument("--challenge-export", type=Path, help="Independent reviewer-supplied challenge NDJSON")
    ap.add_argument("--runner-env", choices=["github-hosted", "self-hosted", "local"], default="local")
    ap.add_argument("--workflow-ref", default=os.environ.get("GITHUB_WORKFLOW_REF", ""))
    ap.add_argument("--out", default="", help="Path to write cleansheet-dynamic.v2.json (defaults to stdout)")
    args = ap.parse_args()

    repo_dir = Path(args.repo_dir).resolve()
    if not repo_dir.is_dir():
        raise SystemExit(f"Repository directory does not exist: {repo_dir}")

    proj_dir = _resolve_project_dir(repo_dir, args.subdir)
    commit_sha = args.commit_sha.strip() or _get_git_sha(repo_dir)
    if args.commit_sha and (repo_dir / ".git").exists() and commit_sha.lower() != _get_git_sha(repo_dir):
        raise SystemExit("Requested commit does not match the checkout")
    cache_root = Path(args.cache_dir).resolve()
    elan_cache = cache_root / "elan"
    pkgs_cache = cache_root / "pkgs"

    default_security_flags = [
        "--network=none",
        "--user=65534:65534",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges:true",
        "--read-only",
        f"--cpus={args.cpus}",
        f"--memory={args.memory}",
        f"--pids-limit={args.pids_limit}",
    ]

    try:
        toolchain = _read_validated_toolchain(proj_dir, repo_dir)
    except ValueError as exc:
        report = _format_v2_report(
            owner=args.owner or None,
            repo=args.repo or None,
            commit_sha=commit_sha,
            subdir=args.subdir,
            toolchain=None,
            image=args.image,
            runner_env=args.runner_env,
            workflow_ref=args.workflow_ref or None,
            security_flags=default_security_flags,
            phase_b_res={
                "exit_code": 2,
                "build_status": "fail_packaging",
                "wall_time_sec": 0.0,
                "error_summary": str(exc),
                "axioms_audit": None,
            },
        )
        _emit_report(report, args.out)
        sys.exit(1)

    if not toolchain:
        report = _format_v2_report(
            owner=args.owner or None,
            repo=args.repo or None,
            commit_sha=commit_sha,
            subdir=args.subdir,
            toolchain=None,
            image=args.image,
            runner_env=args.runner_env,
            workflow_ref=args.workflow_ref or None,
            security_flags=default_security_flags,
            phase_b_res={
                "exit_code": 2,
                "build_status": "fail_packaging",
                "wall_time_sec": 0.0,
                "error_summary": "Missing lean-toolchain file; clean-room build cannot proceed.",
                "axioms_audit": None,
            },
        )
        _emit_report(report, args.out)
        sys.exit(1)

    has_lakefile = (proj_dir / "lakefile.toml").is_file() or (proj_dir / "lakefile.lean").is_file()
    mode = "lake" if has_lakefile else "lean_files"

    # Resolve the image once so all build and verification containers use identical binaries.
    image_id, platform = subprocess.check_output(
        ["docker", "image", "inspect", "--format", "{{.Id}} {{.Os}}/{{.Architecture}}", args.image],
        text=True, timeout=30).strip().split()
    args.image = image_id
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", args.image):
        raise ValueError("Could not bind the sandbox image identity")

    # Phase A: Install toolchain + pre-fetch dependencies (ZERO untrusted repo code mounted)
    _report_progress(
        phase="cache_prep",
        message=f"Installing {toolchain} & fetching pinned dependencies…",
        owner=args.owner or None,
        repo=args.repo or None,
        commit_sha=commit_sha,
        subdir=args.subdir,
    )
    _ensure_toolchain(toolchain, elan_cache, args.image)

    pkg_dir: Path | None = None
    manifest_pkgs = []
    manifest_path = proj_dir / "lake-manifest.json"
    if mode == "lake" and manifest_path.is_file():
        manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest_pkgs = manifest_data.get("packages", [])
        bad_paths = _validate_manifest_path_deps(proj_dir, repo_dir, manifest_pkgs)
        if bad_paths:
            report = _format_v2_report(
                owner=args.owner or None,
                repo=args.repo or None,
                commit_sha=commit_sha,
                subdir=args.subdir,
                toolchain=toolchain,
                image=args.image,
                runner_env=args.runner_env,
                workflow_ref=args.workflow_ref or None,
                security_flags=default_security_flags,
                phase_b_res={
                    "exit_code": 2,
                    "build_status": "fail_missing_local_dep",
                    "wall_time_sec": 0.0,
                    "error_summary": f"Manifest contains escaping or missing local path dependencies: {bad_paths}",
                    "axioms_audit": None,
                },
            )
            _emit_report(report, args.out)
            sys.exit(1)
        _report_progress(
            phase="cache_prep",
            message=f"Downloading pinned dependencies & Mathlib .olean cache ({len(manifest_pkgs)} pkgs)…",
            owner=args.owner or None,
            repo=args.repo or None,
            commit_sha=commit_sha,
            subdir=args.subdir,
        )
        pkg_dir = _prepare_dependencies(toolchain, manifest_pkgs, elan_cache, pkgs_cache, args.image)

    # Phase B: Strictly isolated offline build + axiom check
    entry_args = [
        "--mode",
        mode,
        "--project-subdir",
        args.subdir,
        "--timeout",
        str(args.timeout),
    ]
    if args.replay_env:
        if not re.fullmatch(r"CLEANSHEET_INPUT_[A-Z][A-Z0-9_]{0,50}", args.replay_env):
            raise ValueError("Replay requires a CLEANSHEET_INPUT_* variable")
        entry_args.extend(["--input-key", args.replay_env])
    entry_args.extend(["--synthetic-toolchain", toolchain])
    if args.lake_targets:
        entry_args.extend(["--lake-targets", *args.lake_targets])
    if args.module_prefixes:
        entry_args.extend(["--module-prefixes", *args.module_prefixes])

    _report_progress(
        phase="offline_build",
        message=f"Running offline lake build & Lean.collectAxioms ({mode}, --network=none)…",
        owner=args.owner or None,
        repo=args.repo or None,
        commit_sha=commit_sha,
        subdir=args.subdir,
    )
    _log(f"[Phase B] Running --network=none isolated container ({mode}) ...")
    from verify_exports import checked_names, sanitized_comparator, MAX_BYTES, STANDARD
    from review_sources import annotate, readme_targets
    targets = checked_names(args.theorem) if args.theorem else []
    policy = {"toolchain": toolchain, "targets": targets, "secondary": args.nanoda,
              "targetOrigin": "reviewer" if targets else "build axiom sample",
              "challengeOrigin": "independent export" if args.challenge_export else "repository"}
    wants_comparator = bool(args.run_comparator or args.require_comparator or args.challenge_export)
    require_comparator = bool(args.require_comparator or args.challenge_export)
    comparison_issue = None
    if wants_comparator:
        cfg = (proj_dir / "comparator.json").resolve()
        try:
            if not cfg.is_relative_to(repo_dir) or cfg.stat().st_size > 65536:
                raise ValueError("Comparator configuration outside bounded project inputs")
            config = sanitized_comparator(json.loads(cfg.read_text(encoding="utf8")), targets)
            policy["comparison"] = config
            policy["targets"] = config["theorem_names"]
            if not targets:
                policy["targetOrigin"] = "repository comparator.json"
        except FileNotFoundError:
            if args.challenge_export and targets:
                policy["comparison"] = sanitized_comparator({
                    "challenge_module": "Challenge",
                    "solution_module": "Solution",
                    "theorem_names": targets,
                    "permitted_axioms": list(STANDARD),
                }, targets)
                policy["useBuiltModules"] = True
            elif args.challenge_export:
                comparison_issue = {"status": "inconclusive", "detail": "No comparator.json and no --theorem targets supplied"}
            else:
                comparison_issue = {"status": "unavailable", "detail": "No comparator.json"}
        except (ValueError, TypeError, KeyError, OSError) as exc:
            comparison_issue = {"status": "inconclusive", "detail": str(exc)}

    if not policy["targets"]:
        mapped = readme_targets(proj_dir)
        if mapped:
            policy.update(targets=mapped, targetOrigin="README correspondence table")
    with tempfile.TemporaryDirectory() as scratch:
        handoff = Path(scratch).resolve() / "exports"
        handoff.mkdir(mode=0o755)
        handoff.chmod(0o755)
        policy_file = handoff / "policy.json"
        policy_file.write_text(json.dumps(policy), encoding="utf8")
        policy_file.chmod(0o644)
        for role in ("solution", "challenge"):
            artifact = handoff / (role + ".ndjson")
            artifact.touch(mode=0o666)
            artifact.chmod(0o666)
        phase_b_res, security_flags = _run_phase_b(
            repo_dir, elan_cache, pkg_dir, args.image, entry_args + ["--export-policy", "/policy.json"],
            args.cpus, args.memory, args.pids_limit, args.timeout, handoff)
        if args.challenge_export:
            if not 0 < args.challenge_export.stat().st_size < MAX_BYTES:
                raise ValueError("Independent challenge exceeds handoff budget")
            (handoff / "challenge.ndjson").write_bytes(args.challenge_export.read_bytes())
        sampled = phase_b_res.get("export_targets") or []
        try:
            policy["targets"] = checked_names(policy["targets"] or sampled)
            policy_file.write_text(json.dumps(policy), encoding="utf8")
            evidence = _verify_artifacts(handoff, elan_cache, toolchain, args.image, security_flags, args.timeout)
        except ValueError as exc:
            evidence = {"targets": [], "proofReplay": {"status": "inconclusive", "detail": str(exc)}}
        evidence.setdefault("targets", policy["targets"])
        evidence.setdefault("toolchain", toolchain)
        evidence.setdefault("targetOrigin", policy["targetOrigin"])
        if comparison_issue:
            evidence["statementComparison"] = comparison_issue
        if "comparison" in policy:
            evidence.setdefault("statementComparison", {"status": "inconclusive"})
        evidence.setdefault("axiomPolicy", {"status": "inconclusive", "permittedAxioms": sorted(STANDARD_AXIOMS)})
        evidence.setdefault("secondChecker", {"status": "inconclusive" if args.nanoda else "not_requested"})
        evidence.setdefault("statementComparison", {"status": "not_requested"})
        evidence.setdefault("readingPacket", {"status": "unavailable", "humanCorrespondence": "awaiting reviewer",
                                              "omissions": ["No accepted export available for statement traversal"]})
        annotate(evidence, phase_b_res.get("axioms_audit") or {}, proj_dir, repo_dir, manifest_pkgs,
                 pkg_dir, args.owner, args.repo, commit_sha)
        evidence["commitSha"] = commit_sha
        evidence["sourceReplay"] = {"status": "single_run", "platform": "Linux container",
                                    "toolchain": toolchain, "buildStatus": phase_b_res.get("build_status")}
        if args.replay_env:
            frozen = Path(scratch).resolve() / "revision"
            try:
                freeze_revision(repo_dir, commit_sha, frozen)
                trials = []
                for variant in ([], ["--input-present"]):
                    trial, _ = _run_phase_b(frozen, elan_cache, pkg_dir, args.image, entry_args + variant,
                                            args.cpus, args.memory, args.pids_limit, args.timeout)
                    trials.append(trial)
                evidence["sourceReplay"] = compare_builds(args.replay_env, *trials, toolchain)
            except (OSError, ValueError, tarfile.TarError) as exc:
                evidence["sourceReplay"] = {"status": "inconclusive", "detail": str(exc), "variable": args.replay_env}
        evidence["sourceReplay"]["platform"] = platform
        evidence["cacheIdentity"] = hashlib.sha256(json.dumps([VERIFIER_VERSION, RUBRIC_VERSION,
            os.environ.get("CLEANSHEET_TOOLING_SHA"), platform, args.runner_env, args.owner, args.repo, commit_sha, args.subdir,
            args.image, args.module_prefixes, args.lake_targets, args.replay_env, policy, evidence.get("artifact"),
            evidence.get("statementComparison")], sort_keys=True).encode()).hexdigest()

    report = _format_v2_report(
        owner=args.owner or None,
        repo=args.repo or None,
        commit_sha=commit_sha,
        subdir=args.subdir,
        toolchain=toolchain,
        image=args.image,
        runner_env=args.runner_env,
        workflow_ref=args.workflow_ref or None,
        security_flags=security_flags,
        phase_b_res=phase_b_res,
    )
    report["verificationEvidence"] = evidence
    if wants_comparator:
        comparison = evidence.get("statementComparison", {})
        report["comparator"] = {"ran": comparison.get("status") in ("accepted", "rejected"),
                                "passed": comparison.get("status") == "accepted",
                                "details": comparison.get("detail", comparison.get("status", "inconclusive"))}
    _emit_report(report, args.out)

    ok = report["build"]["passed"] and report["axioms"]["clean"]
    rejected = any(evidence.get(k, {}).get("status") == "rejected" for k in ("proofReplay", "axiomPolicy", "secondChecker", "statementComparison"))
    if args.require_export_replay:
        covered = evidence.get("artifact", {}).get("coveredTheorems", [])
        rejected |= (evidence.get("proofReplay", {}).get("status") != "accepted"
                     or not policy["targets"] or set(covered) != set(policy["targets"]))
    comp_status = evidence.get("statementComparison", {}).get("status")
    requested_comparison_passed = (
        not wants_comparator
        or comp_status == "accepted"
        or (not require_comparator and comp_status == "unavailable")
    )
    sys.exit(0 if ok and not rejected and requested_comparison_passed and not evidence["sourceReplay"].get("gradeAffecting") else 1)


def _emit_report(report: dict[str, Any], out_path: str) -> None:
    payload = json.dumps(report, indent=2) + "\n"
    if out_path:
        p = Path(out_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(payload, encoding="utf-8")
        _log(f"[Done] Wrote {p}")
    else:
        print(payload)


if __name__ == "__main__":
    main()
