#!/usr/bin/env python3
"""Import a CSV exported from Apple Numbers into raw_data/plants.csv, rebuild, and optionally push."""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path


def resolve_csv_file(candidate: Path) -> Path:
    """Resolve either a .csv file or an Apple Numbers export directory containing a .csv."""
    if candidate.is_file():
        return candidate
    if candidate.is_dir():
        csvs = sorted(candidate.glob("*.csv"), key=lambda p: p.stat().st_mtime, reverse=True)
        if not csvs:
            raise FileNotFoundError(f"No .csv files found inside directory: {candidate}")
        if len(csvs) > 1:
            print(f"Found {len(csvs)} CSV files in {candidate.name}; using newest: {csvs[0].name}")
        return csvs[0]
    raise FileNotFoundError(f"Path not found: {candidate}")


def find_newest_csv() -> Path | None:
    """Find the most recently modified .csv in ~/Downloads or ~/Desktop."""
    search_dirs = [Path.home() / "Downloads", Path.home() / "Desktop"]
    candidates: list[Path] = []
    for folder in search_dirs:
        if not folder.exists():
            continue
        for item in folder.iterdir():
            if item.is_file() and item.suffix.lower() == ".csv":
                candidates.append(item)
            elif item.is_dir():
                for sub in item.glob("*.csv"):
                    candidates.append(sub)
    if not candidates:
        return None
    return max(candidates, key=lambda p: p.stat().st_mtime)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Import a CSV (e.g., from Apple Numbers) into raw_data/plants.csv and rebuild GeoJSON."
    )
    parser.add_argument(
        "csv_path",
        nargs="?",
        help="Path to the exported .csv file (or Numbers export folder). Optional if --latest or --interactive is used.",
    )
    parser.add_argument(
        "--latest",
        action="store_true",
        help="Automatically pick the newest .csv in ~/Downloads or ~/Desktop without prompting.",
    )
    parser.add_argument(
        "--interactive",
        action="store_true",
        help="Prompt to confirm the newest CSV or drag-and-drop a path, and optionally commit & push.",
    )
    parser.add_argument(
        "--push",
        action="store_true",
        help="Commit raw_data/ and public/data/ changes and push to origin.",
    )
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    dest_csv = repo_root / "raw_data" / "plants.csv"
    build_script = repo_root / "scripts" / "build_data.py"

    source_path: Path | None = None
    if args.csv_path:
        source_path = resolve_csv_file(Path(args.csv_path).expanduser())
    elif args.latest:
        source_path = find_newest_csv()
        if source_path is None:
            print("No .csv files found in ~/Downloads or ~/Desktop.", file=sys.stderr)
            return 1
    else:
        newest = find_newest_csv()
        if newest is not None:
            answer = input(f"Use newest CSV '{newest}'? [Y/n] ").strip().lower()
            if answer in ("", "y", "yes"):
                source_path = newest
        if source_path is None:
            entered = input("Drag and drop your exported .csv file here and press Enter: ").strip()
            # Strip quotes/escapes added by macOS Terminal drag-and-drop
            entered = entered.strip("'\"").replace("\\ ", " ")
            if not entered:
                print("Cancelled.", file=sys.stderr)
                return 1
            source_path = resolve_csv_file(Path(entered).expanduser())

    # Read with utf-8-sig to strip BOM if present, write clean UTF-8 LF
    raw_text = source_path.read_text(encoding="utf-8-sig")
    normalized_text = raw_text.replace("\r\n", "\n").replace("\r", "\n")
    if normalized_text and not normalized_text.endswith("\n"):
        normalized_text += "\n"

    dest_csv.parent.mkdir(parents=True, exist_ok=True)
    dest_csv.write_text(normalized_text, encoding="utf-8")
    print(f"Imported '{source_path}' -> '{dest_csv.relative_to(repo_root)}'")

    # Rebuild GeoJSON
    res = subprocess.run([sys.executable, str(build_script)], cwd=repo_root)
    if res.returncode != 0:
        return res.returncode

    should_push = args.push
    if not should_push and args.interactive:
        push_ans = input("\nCommit and push updated plant data to GitHub? [y/N] ").strip().lower()
        should_push = push_ans in ("y", "yes")

    if should_push:
        subprocess.run(
            ["git", "add", "raw_data/plants.csv", "raw_data/schema.json", "public/data/"],
            cwd=repo_root,
            check=True,
        )
        diff = subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=repo_root)
        if diff.returncode == 0:
            print("No changes to commit.")
            return 0
        subprocess.run(
            ["git", "commit", "-m", "Update plant inventory from CSV"],
            cwd=repo_root,
            check=True,
        )
        subprocess.run(["git", "push"], cwd=repo_root, check=True)
        print("Pushed to GitHub! GitHub Pages will update shortly.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
