#!/usr/bin/env python3
"""In-container execution entrypoint for cLEANsheet v2 clean-room Lean 4 builds and axiom auditing.

Ported from `ANRGUSC/lean-engineering-study/sandbox/container_entry.py`.
Runs ONLY inside the unprivileged `--network=none --read-only` container with:
  - /src/repo      (read-only mount of the untrusted repository)
  - /src/packages  (optional read-only mount of pre-fetched .lake/packages)
  - /opt/elan      (read-only mount of pre-installed Lean 4 toolchains)
  - /work          (ephemeral writable tmpfs scratch directory, destroyed on --rm)
  - /tmp           (ephemeral writable tmpfs directory)

Emits a single structured JSON summary line prefixed with `SANDBOX_RESULT_JSON:`
to stdout so the host orchestrator never has to parse untrusted files on disk.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any


CHECK_AXIOMS_LIB = Path("/opt/sandbox/check_axioms.lean")


def _strip_mirror_warnings(text: str) -> str:
    """Drop Lake git-status warnings caused by read-only symlinked .lake/packages mirrors."""
    lines = text.splitlines()
    cleaned_lines: list[str] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        if re.match(
            r"^\s*warning:\s+[^:]+:\s+repository\s+'/work/repo/\.lake/packages/[^']+'\s+has local changes\s*$",
            line,
        ):
            i += 1
            continue
        if (
            re.match(r"^\s*warning:\s+[^:]+:\s+repository has local changes:\s*$", line)
            and i + 1 < len(lines)
            and re.match(r"^\s+/work/repo/\.lake/packages/\S+\s*$", lines[i + 1])
        ):
            i += 2
            continue
        cleaned_lines.append(line)
        i += 1
    return "\n".join(cleaned_lines).strip()


def _tail(text: str, max_chars: int = 2500) -> str:
    text = text.strip()
    if len(text) <= max_chars:
        return text
    return "...[truncated]...\n" + text[-max_chars:]


def _parse_axioms_json(stdout: str) -> dict[str, Any] | None:
    for line in reversed(stdout.splitlines()):
        if line.startswith("SANDBOX_AXIOMS_JSON:"):
            return json.loads(line[len("SANDBOX_AXIOMS_JSON:") :])
    return None


def _axiom_profile_label(
    total_theorems: int,
    std_axioms: list[str],
    nonstd_axioms: list[str],
) -> str:
    """Human-readable summary of the project's constructive-vs-classical axiom profile."""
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


def _discover_declared_libs(proj_dir: Path) -> list[str]:
    """Best-effort static parse of declared `lean_lib` names from lakefile.toml / lakefile.lean."""
    libs: list[str] = []
    toml_path = proj_dir / "lakefile.toml"
    lean_path = proj_dir / "lakefile.lean"

    if toml_path.is_file():
        text = toml_path.read_text(encoding="utf-8", errors="replace")
        # Match [[lean_lib]] sections and their `name = "..."` fields
        for block in re.split(r"(?m)^\s*\[\[lean_lib\]\]\s*$", text)[1:]:
            # Stop at next table header
            section = re.split(r"(?m)^\s*\[", block, maxsplit=1)[0]
            m = re.search(r'(?m)^\s*name\s*=\s*"([^"]+)"', section)
            if m:
                libs.append(m.group(1).strip())
    elif lean_path.is_file():
        text = lean_path.read_text(encoding="utf-8", errors="replace")
        for m in re.finditer(r"\blean_lib\s+(?:«([^»]+)»|([A-Za-z_][A-Za-z0-9_']*))", text):
            name = (m.group(1) or m.group(2) or "").strip()
            if name:
                libs.append(name)

    # Deduplicate preserving order
    seen: set[str] = set()
    uniq: list[str] = []
    for lib in libs:
        if lib not in seen:
            seen.add(lib)
            uniq.append(lib)
    return uniq


def _discover_built_modules(project_dir: Path, root_prefixes: list[str]) -> list[str]:
    """Find built .olean modules under .lake/build/lib/lean (or .lake/build/lib)."""
    mods: list[str] = []
    for base in (project_dir / ".lake" / "build" / "lib" / "lean", project_dir / ".lake" / "build" / "lib"):
        if not base.is_dir():
            continue
        for olean in sorted(base.rglob("*.olean")):
            rel = olean.relative_to(base).with_suffix("")
            mod = ".".join(rel.parts)
            if not root_prefixes or any(mod == p or mod.startswith(p + ".") for p in root_prefixes):
                mods.append(mod)
        if mods:
            break
    seen: set[str] = set()
    uniq: list[str] = []
    for m in mods:
        if m not in seen:
            seen.add(m)
            uniq.append(m)
    return uniq


def _filter_p4_challenge_modules(mods: list[str]) -> list[str]:
    """In Paradigm P4 Challenge/Solution layouts, exclude Challenge stub modules when Solution is built."""
    has_solution = any(m == "Solution" or m.endswith(".Solution") for m in mods)
    if not has_solution:
        return mods
    filtered = [m for m in mods if m != "Challenge" and not m.startswith("Challenge.") and not m.endswith(".Challenge")]
    return filtered if filtered else mods


_PLAIN_LEAN_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_']*$")
_LEAN_RESERVED_MODULE_SEGMENTS = frozenset({
    "import", "module", "public", "private", "protected", "meta", "all",
    "namespace", "section", "end", "open", "variable", "universe",
    "def", "theorem", "lemma", "axiom", "opaque", "abbrev", "example",
    "structure", "class", "instance", "inductive", "where", "with",
    "let", "have", "in", "by", "do", "if", "then", "else", "match", "fun",
})


def _format_lean_module_segment(seg: str) -> str:
    if seg.startswith("«") and seg.endswith("»") and len(seg) >= 2:
        return seg
    if _PLAIN_LEAN_IDENT_RE.match(seg) and seg not in _LEAN_RESERVED_MODULE_SEGMENTS:
        return seg
    return f"«{seg}»"


def _format_lean_module_name(mod: str) -> str:
    """Format a dotted Lean 4 module path, escaping non-identifier segments (e.g. hyphens) with «...»."""
    return ".".join(_format_lean_module_segment(part) for part in mod.split(".") if part)


def _make_axiom_driver(imports: list[str], prefixes: list[str]) -> str:
    body = CHECK_AXIOMS_LIB.read_text(encoding="utf-8").replace("import Lean\n", "", 1)
    imp_lines = "\n".join(["import Lean"] + [f"import {_format_lean_module_name(m)}" for m in imports])
    expanded_prefixes: list[str] = []
    for p in prefixes:
        for candidate in (p, _format_lean_module_name(p)):
            if candidate and candidate not in expanded_prefixes:
                expanded_prefixes.append(candidate)
    pref_lit = "[" + ", ".join(json.dumps(p, ensure_ascii=False) for p in expanded_prefixes) + "]"
    return (
        f"{imp_lines}\n"
        f"{body}\n\n"
        f"#eval SandboxAxiomAudit.runAudit {pref_lit} 60\n"
    )


def _run_cmd(
    cmd: list[str],
    cwd: Path,
    timeout: int,
    env: dict[str, str],
) -> tuple[int, str, str, float, bool]:
    t0 = time.monotonic()
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(cwd),
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return proc.returncode, proc.stdout, proc.stderr, time.monotonic() - t0, False
    except subprocess.TimeoutExpired as exc:
        out = exc.stdout.decode("utf-8", errors="replace") if isinstance(exc.stdout, bytes) else (exc.stdout or "")
        err = exc.stderr.decode("utf-8", errors="replace") if isinstance(exc.stderr, bytes) else (exc.stderr or "")
        return 124, out, err + f"\nTIMEOUT after {timeout}s", time.monotonic() - t0, True


def _mirror_tree(src_dir: Path, dst_dir: Path) -> None:
    """Create real dirs, symlink .git and immutable .olean files, and copy mutable .hash/.trace files.

    Avoids copying gigabytes of pre-fetched Mathlib `.olean` artifacts into ephemeral tmpfs.
    """
    copy_suffixes = (".hash", ".trace", ".log.json")
    for root, dirs, files in os.walk(src_dir):
        rel = os.path.relpath(root, src_dir)
        dst_root = dst_dir if rel == "." else dst_dir / rel
        dst_root.mkdir(parents=True, exist_ok=True)
        if ".git" in dirs:
            dirs.remove(".git")
            os.symlink(os.path.join(root, ".git"), os.path.join(str(dst_root), ".git"))
        for fn in files:
            s = os.path.join(root, fn)
            d = os.path.join(str(dst_root), fn)
            if fn.endswith(copy_suffixes):
                shutil.copyfile(s, d)
            else:
                os.symlink(s, d)


def _stage_packages(src_pkgs: Path, dst_pkgs: Path) -> None:
    """Stage pre-fetched packages into writable .lake/packages without mutating read-only /src/packages."""
    dst_pkgs.mkdir(parents=True, exist_ok=True)
    for item in sorted(src_pkgs.iterdir()):
        target = dst_pkgs / item.name
        if target.exists() or target.is_symlink():
            continue
        if not item.is_dir():
            shutil.copy2(item, target)
            continue
        src_lake_build = item / ".lake" / "build"
        if src_lake_build.is_dir():
            _mirror_tree(item, target)
        else:
            # Unbuilt dependency (e.g., extra git package) -> copy so Lake can compile it inside /work
            shutil.copytree(item, target, symlinks=True)


def _resolve_toolchain_bin(proj_dir: Path, override_tc: str = "") -> Path | None:
    tc = override_tc.strip()
    if not tc:
        tc_file = proj_dir / "lean-toolchain"
        if tc_file.is_file():
            tc = tc_file.read_text(encoding="utf-8").strip()
    if not tc:
        return None
    tc_dir_name = tc.replace("/", "--").replace(":", "---")
    bin_dir = Path("/opt/elan/toolchains") / tc_dir_name / "bin"
    return bin_dir if bin_dir.is_dir() else None


def _env_with_toolchain(base_env: dict[str, str], proj_dir: Path, override_tc: str = "") -> dict[str, str]:
    env = base_env.copy()
    tc_bin = _resolve_toolchain_bin(proj_dir, override_tc)
    if tc_bin is not None:
        env["PATH"] = f"{tc_bin}:{env.get('PATH', '')}"
        env["LEAN_SYSROOT"] = str(tc_bin.parent)
    tmp_elan = Path("/tmp/elan_ro_shim")
    tmp_elan.mkdir(parents=True, exist_ok=True)
    tc_link = tmp_elan / "toolchains"
    if not tc_link.exists() and not tc_link.is_symlink():
        os.symlink("/opt/elan/toolchains", str(tc_link))
    settings = tmp_elan / "settings.toml"
    if not settings.exists():
        settings.write_text('version = "12"\n', encoding="utf-8")
    env["ELAN_HOME"] = str(tmp_elan)
    # Allow git inside Lake to read read-only mounted /src/packages owned by host UID
    env["GIT_CONFIG_COUNT"] = "1"
    env["GIT_CONFIG_KEY_0"] = "safe.directory"
    env["GIT_CONFIG_VALUE_0"] = "*"
    return env


def run_lake_mode(args: argparse.Namespace, work_repo: Path, env: dict[str, str]) -> dict[str, Any]:
    proj_dir = work_repo / args.project_subdir if args.project_subdir else work_repo
    if not proj_dir.is_dir():
        return {
            "exit_code": 2,
            "build_status": "fail_packaging",
            "wall_time_sec": 0.0,
            "error_summary": f"Project subdir not found: {args.project_subdir}",
            "axioms_audit": None,
        }

    src_pkgs = Path("/src/packages")
    if src_pkgs.is_dir() and any(src_pkgs.iterdir()):
        _stage_packages(src_pkgs, proj_dir / ".lake" / "packages")

    if args.synthetic_toolchain:
        (proj_dir / "lean-toolchain").write_text(args.synthetic_toolchain + "\n", encoding="utf-8")

    env = _env_with_toolchain(env, proj_dir, args.synthetic_toolchain)

    lake_cmd = ["lake", "build"]
    if args.lake_targets:
        lake_cmd.extend(args.lake_targets)

    rc, out, err, elapsed, timed_out = _run_cmd(lake_cmd, proj_dir, args.timeout, env)
    clean_err = _strip_mirror_warnings(err)
    clean_out = _strip_mirror_warnings(out)

    result: dict[str, Any] = {
        "exit_code": rc,
        "build_status": "timeout" if timed_out else ("pass" if rc == 0 else "fail_build"),
        "wall_time_sec": round(elapsed, 2),
        "build_stdout_tail": _tail(clean_out, 1500),
        "build_stderr_tail": _tail(clean_err, 2000),
        "error_summary": "" if rc == 0 else _tail((clean_err + "\n" + clean_out).strip(), 1200),
        "axioms_audit": None,
    }

    if rc != 0:
        combined = (clean_err + "\n" + clean_out).lower()
        if timed_out:
            result["build_status"] = "timeout"
        elif "package directory not found" in combined or (
            "no such file or directory" in combined and "../" in combined
        ):
            result["build_status"] = "fail_missing_local_dep"
        elif "could not resolve host" in combined or "unable to access" in combined or "failed to fetch" in combined:
            result["build_status"] = "fail_network_dep"
        return result

    declared_libs = _discover_declared_libs(proj_dir)
    explicit_prefixes = args.module_prefixes or args.lake_targets
    # When no explicit module_prefixes/lake_targets are passed, discover ALL .olean modules
    # built inside the project's own .lake/build/lib/ directory (dependencies live under
    # .lake/packages/<dep>/.lake/build/ and are never inside proj_dir/.lake/build/).
    # This handles lean_lib targets whose explicit `roots` use names outside the library
    # prefix (e.g. `lean_lib AIM272 where roots := #[`AIM272, `AIM272_Main, ...]`).
    built_mods = _discover_built_modules(proj_dir, explicit_prefixes)
    if not built_mods and explicit_prefixes:
        # Fallback: scan all built .olean modules in the project build dir
        built_mods = _discover_built_modules(proj_dir, [])

    result["built_modules_count"] = len(built_mods)
    if declared_libs:
        result["declared_libs"] = declared_libs

    audited_via_fallback = False

    # Strict default-target enforcement + permissive fallback analysis:
    # If bare `lake build` exited 0 without producing any .olean modules, the package is missing
    # `@[default_target]` (lakefile.lean) or `defaultTargets` (lakefile.toml). Strictly fail the
    # default build check, then run a fallback `lake build <declared_libs>` so the author still
    # receives full build + transitive axiom analysis.
    if not built_mods and not args.lake_targets:
        result["exit_code"] = 2
        result["build_status"] = "fail_no_default_target"
        if declared_libs:
            libs_label = ", ".join(declared_libs)
            result["error_summary"] = (
                f"Bare `lake build` exited 0 without compiling any .olean modules. "
                f"Declared lean_lib target(s) ({libs_label}) are missing `@[default_target]` "
                f"(lakefile.lean) or `defaultTargets` (lakefile.toml)."
            )
            fb_timeout = max(60, int(args.timeout - elapsed))
            fb_rc, fb_out, fb_err, fb_elapsed, fb_timed_out = _run_cmd(
                ["lake", "build", *declared_libs], proj_dir, fb_timeout, env
            )
            fb_clean_err = _strip_mirror_warnings(fb_err)
            fb_clean_out = _strip_mirror_warnings(fb_out)
            fb_mods = _discover_built_modules(proj_dir, explicit_prefixes)
            if not fb_mods and explicit_prefixes:
                fb_mods = _discover_built_modules(proj_dir, [])
            fb_passed = (fb_rc == 0) and (not fb_timed_out) and (len(fb_mods) > 0)
            fb_entry: dict[str, Any] = {
                "targets": declared_libs,
                "passed": fb_passed,
                "exit_code": fb_rc,
                "wall_time_sec": round(fb_elapsed, 2),
                "built_modules_count": len(fb_mods),
            }
            if not fb_passed:
                fb_detail = _tail((fb_clean_err + "\n" + fb_clean_out).strip(), 1200)
                if not fb_detail:
                    fb_detail = (
                        f"Fallback `lake build {' '.join(declared_libs)}` produced 0 .olean modules."
                    )
                fb_entry["error_summary"] = fb_detail
            result["fallback_build"] = fb_entry
            if fb_passed:
                built_mods = fb_mods
                audited_via_fallback = True
        else:
            result["error_summary"] = (
                "Bare `lake build` exited 0 without compiling any .olean modules, "
                "and no `lean_lib` targets were found in lakefile.lean / lakefile.toml."
            )

    built_mods = _filter_p4_challenge_modules(built_mods)

    if built_mods:
        derived_prefixes = sorted({m.split(".")[0] for m in built_mods})
        base_prefixes = list(explicit_prefixes) if explicit_prefixes else derived_prefixes
        if any(m == "Solution" or m.endswith(".Solution") for m in built_mods):
            effective_prefixes = [p for p in base_prefixes if p != "Challenge"]
        else:
            effective_prefixes = base_prefixes
        if not effective_prefixes:
            effective_prefixes = derived_prefixes
        driver_src = _make_axiom_driver(built_mods, effective_prefixes)
        driver_path = proj_dir / "_CleanSheetAxiomAudit.lean"
        driver_path.write_text(driver_src, encoding="utf-8")
        arc, aout, aerr, aelapsed, _ = _run_cmd(
            ["lake", "env", "lean", str(driver_path.name)],
            proj_dir,
            min(600, max(180, args.timeout // 2)),
            env,
        )
        driver_path.unlink(missing_ok=True)
        parsed = _parse_axioms_json(aout)
        result["axiom_check_wall_time_sec"] = round(aelapsed, 2)
        result["axiom_check_exit_code"] = arc
        if audited_via_fallback:
            result["audited_via_fallback"] = True
        if arc == 0 and parsed is not None:
            result["axioms_audit"] = parsed
        else:
            clean_aerr = _strip_mirror_warnings(aerr)
            clean_aout = _strip_mirror_warnings(aout)
            result["axiom_check_error"] = _tail((clean_aerr + "\n" + clean_aout).strip(), 1200)

    if args.export_policy and built_mods:
        from verify_exports import NAME, checked_names
        policy = json.loads(Path(args.export_policy).read_text())
        targets = policy["targets"] or [
            n for n in sorted((result["axioms_audit"] or {}).get("axioms_by_theorem", {}))
            if len(n) <= 240 and NAME.fullmatch(n)
        ][:32]
        result["export_targets"] = targets
        bindir = _resolve_toolchain_bin(proj_dir, args.synthetic_toolchain)
        if targets and bindir and (bindir / "leanexport").is_file():
            try:
                checked_names(targets)
            except ValueError as err:
                result["export_error"] = str(err)
                targets = []
        if targets and bindir and (bindir / "leanexport").is_file():
            comparison = policy.get("comparison")
            outputs = [("solution", built_mods)]
            if comparison:
                if not policy.get("useBuiltModules"):
                    outputs = [("solution", [comparison["solution_module"]])]
                if policy["challengeOrigin"] == "repository":
                    outputs.append(("challenge", [comparison["challenge_module"]]))
            export_names = list(targets)
            if comparison:
                # Lake.Check.compareIt (Lean 4.35) compares these kernel primitives too.
                export_names += comparison["permitted_axioms"] + [
                    "Nat." + op for op in "add sub mul pow gcd div mod beq ble land lor xor shiftLeft shiftRight".split()
                ] + "String.ofList Char.ofNat List eagerReduce Nat String String.mk Char optParam autoParam semiOutParam outParam".split()
                if "Quot.sound" in comparison["permitted_axioms"]:
                    export_names += ["Quot", "Quot.mk", "Quot.lift", "Quot.ind"]
            for role, modules in outputs:
                if len(modules) > 256:
                    result["export_error"] = "Export module limit (256)"
                    break
                if comparison and not (role == "solution" and policy.get("useBuiltModules")):
                    code, _, error, _, _ = _run_cmd(["lake", "build", *modules], proj_dir, args.timeout, env)
                    if code:
                        result["export_error"] = _tail(error, 500)
                        break
                with Path(f"/handoff-{role}").open("wb") as output:
                    try:
                        proc = subprocess.run(["lake", "env", str(bindir / "leanexport"), *modules, "--", *export_names],
                            cwd=proj_dir, env=env, stdout=output, stderr=subprocess.DEVNULL, timeout=min(args.timeout, 90))
                        if proc.returncode:
                            output.truncate(0)
                            result["export_error"] = f"{role} exporter exited {proc.returncode}"
                    except subprocess.TimeoutExpired:
                        output.truncate(0)
                        result["export_error"] = f"{role} export timed out"

    return result


def run_lean_files_mode(args: argparse.Namespace, work_repo: Path, env: dict[str, str]) -> dict[str, Any]:
    """Run direct `lean` compilation + axiom check on standalone files (e.g. Std-only Core repos)."""
    proj_dir = work_repo / args.project_subdir if args.project_subdir else work_repo
    env = _env_with_toolchain(env, proj_dir, args.synthetic_toolchain)
    existing_lp = env.get("LEAN_PATH", "")
    env["LEAN_PATH"] = f"{proj_dir}:{existing_lp}" if existing_lp else str(proj_dir)
    files = args.lean_files or sorted(str(p.relative_to(proj_dir)) for p in proj_dir.glob("*.lean"))

    t_start = time.monotonic()
    total_theorems = 0
    constructive_theorems = 0
    classical_theorems = 0
    std_nonclassical_theorems = 0
    std_axioms: list[str] = []
    nonstd_axioms: list[str] = []
    sorry_det = False
    of_reduce_det = False
    trust_comp_det = False
    axioms_by_thm: dict[str, list[str]] = {}
    totalization_count = 0
    totalization_by_construct: dict[str, int] = {}
    totalization_samples: list[dict[str, Any]] = []
    noncomp_consts: list[str] = []
    noncomp_thm_count = 0
    noncomp_samples: list[dict[str, Any]] = []
    file_results: list[dict[str, Any]] = []
    overall_rc = 0
    errors: list[str] = []

    check_lib = CHECK_AXIOMS_LIB.read_text(encoding="utf-8")
    for rel_f in files:
        fpath = proj_dir / rel_f
        if not fpath.is_file():
            overall_rc = 2
            errors.append(f"Missing file: {rel_f}")
            continue
        olean_path = fpath.with_suffix(".olean")
        rc, out, err, dt, _ = _run_cmd(
            ["lean", "-o", str(olean_path), str(fpath)], proj_dir, args.timeout, env
        )
        file_results.append({"file": rel_f, "exit_code": rc, "wall_time_sec": round(dt, 2)})
        if rc != 0:
            overall_rc = rc
            errors.append(f"{rel_f}: {_tail(err + ' ' + out, 500)}")
            continue

        orig_src = fpath.read_text(encoding="utf-8")
        lines = orig_src.splitlines()
        imp_idx = 0
        for idx, line in enumerate(lines):
            s = line.strip()
            if s.startswith("import "):
                imp_idx = idx + 1
            elif s and not s.startswith("--") and not s.startswith("/-"):
                break
        has_import_lean = any(l.strip() == "import Lean" for l in lines[: imp_idx + 1])
        body_without_import_lean = check_lib.replace("import Lean\n", "")
        augmented = (
            "\n".join(lines[:imp_idx])
            + ("\n" if imp_idx > 0 else "")
            + ("" if has_import_lean else "import Lean\n")
            + "\n".join(lines[imp_idx:])
            + "\n\n"
            + body_without_import_lean
            + '\n#eval SandboxAxiomAudit.runAudit ["__LOCAL__"] 60\n'
        )
        tmp_f = proj_dir / f"_audit_{fpath.name}"
        tmp_f.write_text(augmented, encoding="utf-8")
        arc, aout, aerr, _, _ = _run_cmd(["lean", str(tmp_f)], proj_dir, 180, env)
        tmp_f.unlink(missing_ok=True)
        parsed = _parse_axioms_json(aout)
        if parsed:
            total_theorems += int(parsed.get("total_theorems_checked", 0))
            constructive_theorems += int(parsed.get("constructive_theorem_count", 0))
            classical_theorems += int(parsed.get("classical_theorem_count", 0))
            std_nonclassical_theorems += int(parsed.get("standard_nonclassical_theorem_count", 0))
            for a in parsed.get("standard_axioms_used", []):
                if a not in std_axioms:
                    std_axioms.append(a)
            for a in parsed.get("nonstandard_axioms_detected", []):
                if a not in nonstd_axioms:
                    nonstd_axioms.append(a)
            sorry_det = sorry_det or bool(parsed.get("sorry_ax_detected"))
            of_reduce_det = of_reduce_det or bool(parsed.get("of_reduce_bool_detected"))
            trust_comp_det = trust_comp_det or bool(parsed.get("trust_compiler_detected"))
            for k, v in parsed.get("axioms_by_theorem", {}).items():
                if len(axioms_by_thm) < 80 or any(a not in ("propext", "Classical.choice", "Quot.sound") for a in v):
                    axioms_by_thm[f"{fpath.stem}.{k}"] = v
            totalization_count += int(parsed.get("totalization_hazards_count", 0))
            for c_name, c_val in (parsed.get("totalization_hazards_by_construct") or {}).items():
                totalization_by_construct[c_name] = totalization_by_construct.get(c_name, 0) + int(c_val)
            for sample in parsed.get("totalization_hazards_sample") or []:
                if len(totalization_samples) < 40 and isinstance(sample, dict):
                    entry = dict(sample)
                    if entry.get("decl"):
                        entry["decl"] = f"{fpath.stem}.{entry['decl']}"
                    totalization_samples.append(entry)
            noncomp_thm_count += int(parsed.get("noncomputable_statement_theorems_count", 0))
            for c_name in parsed.get("noncomputable_statement_constants") or []:
                if isinstance(c_name, str) and c_name:
                    qualified = f"{fpath.stem}.{c_name}"
                    if qualified not in noncomp_consts:
                        noncomp_consts.append(qualified)
            for sample in parsed.get("noncomputable_statement_samples") or []:
                if len(noncomp_samples) < 40 and isinstance(sample, dict) and sample.get("theorem"):
                    consts = [
                        f"{fpath.stem}.{c}"
                        for c in (sample.get("constants") or [])
                        if isinstance(c, str) and c
                    ][:10]
                    if consts:
                        noncomp_samples.append(
                            {"theorem": f"{fpath.stem}.{sample['theorem']}", "constants": consts}
                        )
        else:
            errors.append(f"axiom audit parse failed for {rel_f}: {_tail(aerr + ' ' + aout, 400)}")

    total_dt = time.monotonic() - t_start
    sorted_std = sorted(std_axioms)
    sorted_nonstd = sorted(nonstd_axioms)
    sorted_noncomp = sorted(noncomp_consts)
    return {
        "exit_code": overall_rc,
        "build_status": "pass" if overall_rc == 0 else "fail_build",
        "wall_time_sec": round(total_dt, 2),
        "files_checked": file_results,
        "error_summary": "\n".join(errors)[:1200],
        "axioms_audit": {
            "target_modules_count": len(file_results),
            "total_theorems_checked": total_theorems,
            "standard_axioms_used": sorted_std,
            "nonstandard_axioms_detected": sorted_nonstd,
            "axiom_profile": _axiom_profile_label(total_theorems, sorted_std, sorted_nonstd),
            "constructive_theorem_count": constructive_theorems,
            "classical_theorem_count": classical_theorems,
            "standard_nonclassical_theorem_count": std_nonclassical_theorems,
            "sorry_ax_detected": sorry_det,
            "of_reduce_bool_detected": of_reduce_det,
            "trust_compiler_detected": trust_comp_det,
            "axioms_by_theorem": axioms_by_thm,
            "totalization_hazards_count": totalization_count,
            "totalization_hazards_by_construct": totalization_by_construct,
            "totalization_hazards_sample": totalization_samples,
            "noncomputable_statement_constants_count": len(sorted_noncomp),
            "noncomputable_statement_theorems_count": noncomp_thm_count,
            "noncomputable_statement_constants": sorted_noncomp[:40],
            "noncomputable_statement_samples": noncomp_samples,
        }
        if overall_rc == 0
        else None,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="cLEANsheet v2 in-container clean-room entrypoint")
    ap.add_argument("--mode", choices=["lake", "lean_files"], default="lake")
    ap.add_argument("--project-subdir", default="")
    ap.add_argument("--lake-targets", nargs="*", default=[])
    ap.add_argument("--module-prefixes", nargs="*", default=[])
    ap.add_argument("--lean-files", nargs="*", default=[])
    ap.add_argument("--synthetic-toolchain", default="")
    ap.add_argument("--timeout", type=int, default=780)
    ap.add_argument("--export-policy")
    ap.add_argument("--input-key")
    ap.add_argument("--input-present", action="store_true")
    args = ap.parse_args()

    work_repo = Path("/work/repo")
    if work_repo.exists():
        shutil.rmtree(work_repo)

    def _ignore(dirpath: str, names: list[str]) -> set[str]:
        return {n for n in names if n in (".git", ".lake")}

    shutil.copytree(Path("/src/repo"), work_repo, symlinks=True, ignore=_ignore)

    env = os.environ.copy()
    env["ELAN_HOME"] = "/opt/elan"
    env["HOME"] = "/tmp"
    env["TMPDIR"] = "/tmp"

    if args.input_key:
        if not re.fullmatch(r"CLEANSHEET_INPUT_[A-Z][A-Z0-9_]{0,50}", args.input_key):
            raise ValueError("Unsupported replay variable")
        env.pop(args.input_key, None)
        if args.input_present:
            env[args.input_key] = "1"

    if args.mode == "lake":
        res = run_lake_mode(args, work_repo, env)
    else:
        res = run_lean_files_mode(args, work_repo, env)

    print("SANDBOX_RESULT_JSON:" + json.dumps(res, sort_keys=True))


if __name__ == "__main__":
    main()
