"""Bounded source attribution. Evidence from source and from compiled terms stays distinct."""
import os
from pathlib import Path
import re
from urllib.parse import quote

from verify_exports import NAME

MAX_FILES = 512
MAX_BYTES = 8 * 1024 * 1024
DECL = re.compile(r"^\s*(?:(?:private|public|noncomputable|protected)\s+)*(def|abbrev|theorem|lemma|structure|inductive|class|axiom|opaque)\s+([\w.']+)")
TACTIC = re.compile(r'^\s*elab\s+"([\w\']+)"\s*:\s*tactic\s*=>')
URL = re.compile(r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
REV = re.compile(r"[0-9a-f]{40}")


def readme_targets(project):
    for name in ("README.md", "README"):
        path = project / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 256 * 1024:
            continue
        rows = re.findall(r"^\|\s*(?:Theorem|Lemma|Proposition|Corollary)\s+[^|]+\|\s*`([A-Za-z_][\w.']*)`\s*\|",
                          path.read_text(encoding="utf8", errors="replace"), re.M | re.I)
        return list(dict.fromkeys(
            n for n in rows if not n.endswith(".lean") and len(n) <= 240 and NAME.fullmatch(n)
        ))[:32]
    return []


def link(package, relative, line):
    url, rev = package.get("url", ""), package.get("revision", "")
    if URL.fullmatch(url) and REV.fullmatch(rev):
        return f"{url}/blob/{rev}/{quote(relative)}#L{line}"
    return None


def annotate(evidence, ax, project, repo, packages, pkg_cache, owner, repository, revision):
    packet = evidence.get("readingPacket", {}).get("declarations", {})
    by_theorem = ax.get("axioms_by_theorem", {})
    wanted = set(packet) | set(by_theorem)
    for values in by_theorem.values():
        wanted.update(values)
    short_names = {n.rsplit(".", 1)[-1] for n in wanted}
    root = {"name": repository or "project", "url": f"https://github.com/{owner}/{repository}",
            "revision": revision, "origin": "project"}
    roots = []
    inventory = []
    omissions = []
    for p in packages[:128]:
        name = p.get("name", "")
        if not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]*", name):
            continue
        url = str(p.get("url") or "").removesuffix(".git")
        pkg = {"name": name, "url": url, "revision": str(p.get("rev") or ""),
               "origin": "official repository at manifest pin" if REV.fullmatch(str(p.get("rev", ""))) and
               re.fullmatch(r"https://github.com/(leanprover-community|leanprover)/[\w.-]+", url)
               else "third-party manifest entry"}
        path = None
        if p.get("type") == "path":
            candidate = (project / str(p.get("dir", ""))).resolve()
            if candidate.is_relative_to(repo) and candidate.is_dir():
                path = candidate
                pkg.update(url=root["url"], revision=revision, origin="in-tree path dependency")
        elif pkg_cache and (pkg_cache / name).is_dir() and not (pkg_cache / name).is_symlink():
            path = pkg_cache / name
        pkg["sourceAvailable"] = path is not None
        inventory.append(pkg)
        if path:
            roots.append((path, pkg))
    if len(packages) > 128:
        omissions.append("128-package limit")
    if any(not p["sourceAvailable"] for p in inventory):
        omissions.append("dependency source unavailable")
    path_roots = {p for p, _ in roots}
    roots.insert(0, (project, root))
    matches, uses, tactics = {}, {}, {}
    files = total = dirs_seen = 0
    for base, pkg in roots:
        for directory, dirs, paths in os.walk(base, followlinks=False):
            dirs_seen += 1
            if dirs_seen > 2048 or files >= MAX_FILES or total >= MAX_BYTES:
                omissions.append("source inventory budget exhausted")
                break
            dirs[:] = sorted(d for d in dirs if not d.startswith(".") and
                             Path(directory, d) not in path_roots and not Path(directory, d).is_symlink())
            for filename in sorted(p for p in paths if p.endswith(".lean")):
                path = Path(directory, filename)
                if files >= MAX_FILES or total >= MAX_BYTES:
                    break
                if path.is_symlink() or not path.is_file():
                    continue
                size = path.stat().st_size
                files += 1
                if size > 256 * 1024 or total + size > MAX_BYTES:
                    omissions.append("source size limit")
                    continue
                total += size
                source = path.read_text(encoding="utf8", errors="replace")
                relative = path.relative_to(base).as_posix()
                module = relative[:-5].replace("/", ".")
                repo_path = path.relative_to(repo).as_posix() if path.is_relative_to(repo) else relative
                # Source locations are candidates. Multi-line comments and raw strings
                # require a full lexer; skip those files for source-only use attribution.
                lines = source.splitlines()
                simple = "/-" not in source and 'r#"' not in source and all(
                    line.split("--", 1)[0].count('"') % 2 == 0 for line in lines)
                for i, line in enumerate(lines, 1):
                    m = DECL.match(line)
                    t = TACTIC.match(line) if simple else None
                    if not t and (not m or m[2].rsplit(".", 1)[-1] not in short_names):
                        continue
                    loc = {"package": pkg["name"], "revision": pkg["revision"], "origin": pkg["origin"],
                           "module": module, "path": repo_path, "line": i, "url": link(pkg, repo_path, i)}
                    if t:
                        # Source-only evidence for a direct invocation. Exclude strings and comments.
                        reads = set()
                        for body in [line[t.end():], *lines[i:i+32]]:
                            if body and not body[0].isspace():
                                break
                            code = re.sub(r'"(?:\\.|[^"\\])*"', "", body.split("--", 1)[0])
                            reads.update(re.findall(r"\b(?:System\.Platform\.is(?:Linux|Windows|OSX)|Std\.Time\.PlainDate\.now|IO\.getEnv)\b", code))
                        tactics.setdefault(t[1], []).append({**loc, "ambientReads": sorted(reads)})
                    if m:
                        short = m[2].rsplit(".", 1)[-1]
                        matches.setdefault(short, []).append(loc)
                        invoke = re.search(r":=\s*by\s+([\w']+)\s*$", line)
                        if simple and invoke and pkg is root:
                            uses.setdefault(short, []).append(invoke[1])
    modules = ax.get("assumption_modules", {})
    def find(decl):
        candidates = matches.get(decl.rsplit(".", 1)[-1], [])
        if decl in modules:
            mod = modules[decl]
            exact = [c for c in candidates if c["module"] == mod]
            candidates = exact or [c for c in candidates if c["module"].endswith("." + mod)]
        return candidates[0] if len(candidates) == 1 else {"module": modules.get(decl), "status": "source unresolved"}
    for name, node in packet.items():
        node["source"] = find(name)
    unresolved_sources = sum(1 for node in packet.values() if node["source"].get("status") == "source unresolved")
    if unresolved_sources:
        evidence["readingPacket"]["omissions"].append(f"Source location unresolved for {unresolved_sources} declarations")
        evidence["readingPacket"]["status"] = "partial"
    assumptions = [{"theorem": theorem, "axiom": a, "definition": find(a)}
                   for theorem, values in by_theorem.items() for a in values][:256]
    construction = []
    for target in evidence.get("targets", []):
        for tactic in uses.get(target.rsplit(".", 1)[-1], []):
            candidates = tactics.get(tactic, [])
            if len(candidates) == 1 and candidates[0]["package"] != root["name"]:
                construction.append({"theorem": target, "tactic": tactic, "location": candidates[0],
                                     "evidence": "direct source invocation and unique scanned tactic spelling"})
    evidence["dependencies"] = {"packageInventory": inventory, "proofTermAssumptions": assumptions,
        "constructionUses": construction, "filesScanned": files, "omissions": sorted(set(omissions)),
        "assumptionProvenance": "build-side Lean.collectAxioms sample", "attribution": "unique source location candidate",
        "assumptionsReported": len(assumptions), "assumptionsAvailable": sum(map(len, by_theorem.values()))}
