"""Parser for bilingual Markdown reading copies (e.g., reading_zh/*.md)."""
from __future__ import annotations

import re
from typing import Any

SOURCE_BLOCK_RE = re.compile(r"<!--\s*source-block:\s*([^\s>]+)\s*-->")


def is_bilingual_markdown(raw: str) -> bool:
    """Detect whether a Markdown file uses bilingual source-block or Abstract EN/ZH structure."""
    if SOURCE_BLOCK_RE.search(raw):
        return True
    has_en = bool(re.search(r"(?m)^##\s+English\s*$", raw))
    has_zh = bool(re.search(r"(?m)^##\s+中文\s*$", raw))
    return has_en and has_zh


def parse_bilingual_markdown(raw: str, rel_file: str) -> dict[str, Any]:
    raw = raw.replace("\r\n", "\n")
    title = rel_file
    title_match = re.search(r"(?m)^#\s+(.+)$", raw)
    if title_match:
        title = title_match.group(1).strip()

    if SOURCE_BLOCK_RE.search(raw):
        return _parse_source_block_doc(raw, rel_file, title)
    return _parse_en_zh_doc(raw, rel_file, title)


def _parse_en_zh_doc(raw: str, rel_file: str, title: str) -> dict[str, Any]:
    """Handle abstract-style bilingual Markdown with ## English and ## 中文."""
    subtitle = ""
    zh_title_m = re.search(r"\*\*中文题名：([^*]+)\*\*", raw)
    if zh_title_m:
        subtitle = zh_title_m.group(1).strip()

    en_m = re.search(r"(?ms)^##\s+English\s*\n(.*?)(?=^##\s+中文\s*$|\Z)", raw)
    zh_m = re.search(r"(?ms)^##\s+中文\s*\n(.*?)\Z", raw)
    en_md = en_m.group(1).strip() if en_m else ""
    zh_md = zh_m.group(1).strip() if zh_m else ""

    stem = rel_file.rsplit("/", 1)[-1].removesuffix(".md")
    block_id = f"{stem}:001"
    return {
        "file": rel_file,
        "title": title,
        "subtitle": subtitle,
        "intro": "",
        "mode": "bilingual",
        "outline": [{"level": 2, "title": subtitle or "Abstract / 摘要", "block_id": block_id}],
        "blocks": [
            {
                "block_id": block_id,
                "kind": "bilingual",
                "index": 1,
                "heading": subtitle or None,
                "en_md": en_md,
                "zh_md": zh_md,
                "raw_latex": "",
            }
        ],
    }


def _parse_source_block_doc(raw: str, rel_file: str, title: str) -> dict[str, Any]:
    matches = list(SOURCE_BLOCK_RE.finditer(raw))
    intro_part = raw[: matches[0].start()]
    intro_lines = [
        line.lstrip("> ").strip()
        for line in intro_part.splitlines()
        if line.strip().startswith(">")
    ]
    intro = " ".join(intro_lines).strip()

    blocks: list[dict[str, Any]] = []
    outline: list[dict[str, Any]] = []

    for idx, m in enumerate(matches):
        block_id = m.group(1).strip()
        start = m.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(raw)
        chunk = raw[start:end].strip()

        # Check if there is a ## heading right before this source-block comment
        pre_start = matches[idx - 1].end() if idx > 0 else 0
        pre_text = raw[pre_start : m.start()]
        heading = None
        h_matches = list(re.finditer(r"(?m)^(#{2,4})\s+(.+)$", pre_text))
        if h_matches:
            last_h = h_matches[-1]
            heading = last_h.group(2).strip()
            outline.append({
                "level": len(last_h.group(1)),
                "title": heading,
                "block_id": block_id,
            })

        # Strip trailing horizontal rule and any trailing heading belonging to next block
        chunk = re.sub(r"\n---\s*(?:\n#{2,4}\s+.+)?\s*$", "", chunk, flags=re.S).strip()

        # Extract optional <details> ... ```latex ... ``` ... </details>
        raw_latex = ""
        details_m = re.search(r"<details>\s*.*?</details>", chunk, flags=re.S)
        if details_m:
            code_m = re.search(r"```(?:latex|tex)?\s*\n(.*?)\n```", details_m.group(0), flags=re.S)
            if code_m:
                raw_latex = code_m.group(1).strip()
            chunk = chunk[: details_m.start()].strip()

        # Split English and Chinese sections
        en_md = ""
        zh_md = ""
        en_header = re.search(r"(?m)^\*\*English[^\n]*\*\*\s*$", chunk)
        zh_header = re.search(r"(?m)^\*\*中文\*\*\s*$", chunk)
        if en_header and zh_header:
            en_md = chunk[en_header.end() : zh_header.start()].strip()
            zh_md = chunk[zh_header.end() :].strip()
        elif zh_header:
            en_md = chunk[: zh_header.start()].strip()
            zh_md = chunk[zh_header.end() :].strip()
        else:
            en_md = chunk

        blocks.append({
            "block_id": block_id,
            "kind": "bilingual",
            "index": idx + 1,
            "heading": heading,
            "en_md": en_md,
            "zh_md": zh_md,
            "raw_latex": raw_latex,
        })

    return {
        "file": rel_file,
        "title": title,
        "subtitle": "",
        "intro": intro,
        "mode": "bilingual",
        "outline": outline,
        "blocks": blocks,
    }
