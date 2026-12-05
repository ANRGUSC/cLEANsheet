"""Compact statement views from the same immutable NDJSON consumed by the kernel."""
from collections import deque
import json


def reading_packet(path, targets):
    names, levels, exprs, decls = {0: ""}, {0: "0"}, {}, {}
    with path.open(encoding="utf8") as stream:
        for line in stream:
            row = json.loads(line)
            if "in" in row:
                part = row.get("str", row.get("num"))
                prefix = names[part["pre"]]
                names[row["in"]] = (prefix + "." if prefix else "") + str(part.get("str", part.get("i")))
            elif "il" in row:
                # Keep shared universe expressions compact and independently expandable.
                levels[row["il"]] = {k: names[v] if k == "param" else v for k, v in row.items() if k != "il"}
            elif "ie" in row:
                index = row.pop("ie")
                exprs[index] = next(iter(row.items()))
            elif "inductive" in row:
                for group, entries in row["inductive"].items():
                    for d in entries:
                        decls[names[d["name"]]] = (group, d)
            else:
                for kind in ("def", "thm", "opaque", "axiom", "quot"):
                    if kind in row:
                        d = row[kind]
                        decls[names[d["name"]]] = (kind, d)

    queue = deque(targets)
    definitions = {}
    truncated = set()
    used_levels = set()
    while queue and len(definitions) < 64:
        name = queue.popleft()
        if name in definitions:
            continue
        if name not in decls:
            truncated.add("declaration outside export")
            continue
        kind, decl = decls[name]
        refs = set()
        visits = 0

        def render(index, depth=0):
            nonlocal visits
            visits += 1
            if depth > 24 or visits > 160:
                truncated.add("expression depth or size limit")
                return "…"
            tag, v = exprs[index]

            def child(key):
                return render(v[key], depth + 1)

            if tag == "const":
                ref = names[v["name"]]
                refs.add(ref)
                used_levels.update(v["us"])
                return ref + (".{" + ",".join("u" + str(u) for u in v["us"]) + "}" if v["us"] else "")
            if tag == "bvar":
                return "#" + str(v)
            if tag == "sort":
                used_levels.add(v)
                return f"Sort u{v}"
            if tag == "app":
                return "(" + child("fn") + " " + child("arg") + ")"
            if tag in ("forallE", "lam"):
                return f"({tag} {names[v['name']]} [{v['binderInfo']}] {child('type')}, {child('body')})"
            if tag == "letE":
                return f"(let {names[v['name']]} : {child('type')} := {child('value')} in {child('body')})"
            if tag == "proj":
                refs.add(names[v["typeName"]])
                return f"(proj {names[v['typeName']]} {v['idx']} {child('struct')})"
            if tag == "mdata":
                return child("expr")
            if tag in ("natVal", "strVal"):
                if len(str(v)) > 128:
                    truncated.add("long literal")
                return json.dumps(v, ensure_ascii=False)[:128]
            truncated.add("unsupported expression")
            return "…"

        entry = {"kind": kind, "type": render(decl["type"])}
        if kind == "types":
            entry["constructors"] = [names[n] for n in decl.get("ctors", [])]
            refs.update(entry["constructors"])
        if kind == "def":
            entry["body"] = render(decl["value"])
            tag, value = exprs[decl["value"]]
            if tag == "lam":
                body_kind, body = exprs[value["body"]]
                if body_kind == "const" and names[body["name"]] == "True":
                    entry["observation"] = "This predicate's lambda body is the constant True."
        elif kind == "opaque":
            entry["bodyStatus"] = "opaque"
        entry["references"] = sorted(refs)
        definitions[name] = entry
        queue.extend(ref for ref in sorted(refs) if ref not in definitions)
    if any(name not in definitions for name in queue):
        truncated.add("64-declaration limit")
    todo = list(used_levels)
    while todo and len(used_levels) < 256:
        level = levels[todo.pop()]
        if isinstance(level, dict) and "param" not in level:
            value = next(iter(level.values()))
            for child in value if isinstance(value, list) else [value]:
                if child not in used_levels:
                    used_levels.add(child)
                    todo.append(child)
    if len(used_levels) >= 256:
        truncated.add("universe limit")
    return {"targets": targets, "declarations": definitions, "universes": {u: levels[u] for u in sorted(used_levels)[:256]},
            "omissions": sorted(truncated), "status": "partial" if truncated else "complete",
            "humanCorrespondence": "awaiting reviewer", "provenance": "elaborated types and definition bodies in replay export"}
