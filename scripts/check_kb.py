#!/usr/bin/env python3
"""Check local KB links, imported source hashes and numeric/quote provenance.

Run from any directory. This is a document check, not an external fact checker.
"""

import argparse
import hashlib
import json
import os
import re
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
LINK = re.compile(r"\[[^\]]*\]\(([^)]+)\)")
NUMBER = re.compile(r"(?<![\w.,])\d[\d.,]*%?(?![\w.,])")
QUOTE = re.compile(r"«([^»]{8,})»")
HEADER = re.compile(r"^> (Raw|Fingerprint|Monitored|Status): (.*)$", re.M)


def local_target(page, url):
    value = url.strip().removeprefix("<").removesuffix(">")
    parsed = urlsplit(value)
    if parsed.scheme or value.startswith("#"):
        return None
    path = unquote(parsed.path)
    return (page.parent / path).resolve() if path else None


def source_paths(page, text):
    return sorted({p for url in LINK.findall(text)
                   if (p := local_target(page, url)) is not None
                   and p.is_relative_to(ROOT / "raw") and p.is_file()})


def fingerprint(paths):
    rows = [f"{p.relative_to(ROOT).as_posix()}:{hashlib.sha256(p.read_bytes()).hexdigest()}\n"
            for p in paths]
    return "sha256:" + hashlib.sha256("".join(rows).encode()).hexdigest()


def check(strict):
    errors = []
    manifest = json.loads((ROOT / "raw/manifest.json").read_text())
    tracked = manifest["sources"]
    for rel, expected in tracked.items():
        p = ROOT / rel
        if not p.is_file() or hashlib.sha256(p.read_bytes()).hexdigest() != expected:
            errors.append(f"raw source changed or missing: {rel}")
    for p in (ROOT / "raw").rglob("*.md"):
        if p.relative_to(ROOT).as_posix() not in tracked:
            errors.append(f"raw source absent from manifest: {p.relative_to(ROOT)}")

    excluded = {"node_modules", ".git", "dist", "test-results", "playwright-report", ".data"}
    pages = []
    for directory, subdirs, files in os.walk(ROOT):
        subdirs[:] = [name for name in subdirs if name not in excluded]
        pages.extend(Path(directory) / name for name in files if name.endswith(".md"))
    pages.sort()
    for page in pages:
        text = page.read_text()
        for url in LINK.findall(text):
            target = local_target(page, url)
            if target is not None and not target.exists():
                errors.append(f"{page.relative_to(ROOT)}: missing link {url}")
        if not page.is_relative_to(ROOT / "wiki"):
            continue
        header = dict(HEADER.findall(text))
        if any(key not in header for key in ("Raw", "Fingerprint", "Monitored", "Status")):
            errors.append(f"{page.relative_to(ROOT)}: incomplete provenance header")
            continue
        paths = source_paths(page, header["Raw"])
        if not paths or header["Fingerprint"] != fingerprint(paths):
            errors.append(f"{page.relative_to(ROOT)}: source fingerprint mismatch")
        if header["Status"] != "Current":
            continue
        fenced = False
        for no, line in enumerate(text.splitlines(), 1):
            if line.startswith("```"):
                fenced = not fenced
                continue
            if fenced or line.startswith(("#", ">")):
                continue
            bare = LINK.sub("", line)
            claims = [(v, True) for v in NUMBER.findall(bare)]
            claims += [(v, False) for v in QUOTE.findall(bare)]
            linked = source_paths(page, line)
            if not claims:
                continue
            if not linked:
                if strict:
                    errors.append(f"{page.relative_to(ROOT)}:{no}: claim has no inline raw source")
                continue
            texts = [p.read_text() for p in linked]
            for claim, numeric in claims:
                pattern = re.compile(r"(?<![\w.,])" + re.escape(claim) + r"(?![\w.,])")
                if not any(bool(pattern.search(t)) if numeric else claim in t for t in texts):
                    errors.append(f"{page.relative_to(ROOT)}:{no}: {claim!r} absent from linked source")
        if fenced:
            errors.append(f"{page.relative_to(ROOT)}: unclosed code fence")
    for error in errors:
        print(error)
    print(f"Checked {len(pages)} Markdown files, {len(tracked)} immutable sources: {len(errors)} problem(s)")
    return bool(errors)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--strict", action="store_true", help="Require inline provenance for numbers and quotations")
    args = parser.parse_args()
    raise SystemExit(check(args.strict))
