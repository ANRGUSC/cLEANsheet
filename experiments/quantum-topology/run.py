"""Join released AI review labels to cLEANsheet's declaration-local signals."""

import argparse
import csv
import hashlib
import json
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
FIELDS = ["group", "grade", "file", "declaration", "match", "line", "through", "hits"]


def read_rows(path):
    with path.open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def select_rows(repo):
    release = read_rows(repo / "audit/known-faults.csv")
    names = {row["declaration"] for row in release}
    files = {row["file"] for row in release}
    earlier = read_rows(repo / "audit/9a-changed-declarations-all-items.csv")
    controls = [
        row for row in earlier
        if row["result"] == "no fault found" and row["declaration"] not in names
    ]
    rows = [("release", row) for row in release]
    rows.extend(("same file", row) for row in controls if row["file"] in files)
    for kind, limit in [("definition", 64), ("statement", 32)]:
        eligible = [
            row for row in controls
            if row["file"] not in files and row["kind"] == kind
        ]
        eligible.sort(key=lambda row: hashlib.sha256(row["declaration"].encode()).digest())
        rows.extend(("other file", row) for row in eligible[:limit])
    return rows


def locate(name, declarations):
    """Accept a short name only when unique within the specified file."""
    exact = [line for line, full in declarations if full == name]
    if len(exact) == 1:
        return "exact", exact[0]
    leaf = name.rsplit(".", 1)[-1]
    matches = [line for line, full in declarations if full.rsplit(".", 1)[-1] == leaf]
    if len(matches) == 1:
        return "unique leaf", matches[0]
    return "unresolved", None


def attribute(group, row, scan):
    name = row["declaration"]
    match, start = locate(name, scan["decls"])
    record = [group, row.get("grade", row.get("kind")), row["file"], name, match]
    if start is None:
        return record + ["", "", ""]
    # The index is line-sorted. An unindexed command may share this interval.
    following = (line for line, _ in scan["decls"] if line > start)
    end = next(following, scan["lines"] + 1) - 1
    hits = [f"{kind}@{line}" for kind, line in scan["hits"] if start <= line <= end]
    return record + [start, end, " ".join(hits)]


def verify(results):
    expected = read_rows(HERE / "summary.csv")
    groups = {row["group"]: [] for row in expected}
    for group, grade, _, name, match, _, _, hits in results:
        if match == "unresolved":
            print("Unresolved", name)
            continue
        key = grade if group == "release" else group + " controls"
        kinds = {hit.split("@")[0] for hit in hits.split()}
        sorry = "sorryHits" in kinds
        hazard = bool(kinds - {"sorryHits"})
        groups[key].append((1, sorry, hazard, sorry and hazard, sorry or hazard, not kinds))
    for row in expected:
        key = row.pop("group")
        counts = list(map(sum, zip(*groups[key])))
        if counts != list(map(int, row.values())):
            raise ValueError(f"{key} got {counts}, expected {row}")
        print(key, counts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--paths", action="store_true", help="print Lean paths and exit")
    parser.add_argument("checker", type=Path, nargs="?")
    parser.add_argument("repo", type=Path)
    args = parser.parse_args()
    rows = select_rows(args.repo)
    files = sorted({row["file"] for _, row in rows})
    if args.paths:
        for path in files:
            print("library/" + path)
        return
    if not args.checker:
        parser.error("supply both the checker and quantum-topology directories")
    command = ["node", HERE / "scan.mjs", args.checker, args.repo]
    data = json.loads(subprocess.check_output(command, input=json.dumps(files).encode()))
    results = [attribute(group, row, data[row["file"]]) for group, row in rows]
    if (len(files), len(results)) != (205, 239):
        raise ValueError("Unexpected sample size. Check the pinned dataset.")
    verify(results)
    with Path("results.csv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(FIELDS)
        writer.writerows(results)
    print(len(files), "files", len(rows), "rows")


if __name__ == "__main__":
    main()
