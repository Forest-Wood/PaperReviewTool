"""Parser for general Markdown (.md) documents."""
from __future__ import annotations

import re
from typing import Any


def parse_generic_markdown(raw: str, rel_file: str) -> dict[str, Any]:
    """Split a standard Markdown file into addressable blocks with stable IDs."""
    raw = raw.replace("\r\n", "\n")
    lines = raw.split("\n")
    stem = re.sub(r"[^A-Za-z0-9_-]+", "_", rel_file.rsplit("/", 1)[-1].removesuffix(".md")).strip("_") or "doc"

    title = stem
    raw_blocks: list[str] = []
    buf: list[str] = []
    in_fence = False
    fence_marker = ""
    in_math = False

    def flush() -> None:
        text = "\n".join(buf).strip()
        if text:
            raw_blocks.append(text)
        buf.clear()

    for line in lines:
        stripped = line.strip()

        fence_m = re.match(r"^(`{3,}|~{3,})", stripped)
        if fence_m and not in_math:
            marker = fence_m.group(1)[0]
            if not in_fence:
                in_fence = True
                fence_marker = marker
                buf.append(line)
                continue
            elif marker == fence_marker:
                buf.append(line)
                in_fence = False
                fence_marker = ""
                continue

        if in_fence:
            buf.append(line)
            continue

        if stripped == "$$":
            buf.append(line)
            in_math = not in_math
            continue

        if in_math:
            buf.append(line)
            continue

        if re.match(r"^#{1,6}\s+", stripped):
            flush()
            raw_blocks.append(stripped)
            continue

        if re.match(r"^(?:---+|\*\*\*+|___+)$", stripped):
            flush()
            continue

        if not stripped:
            flush()
            continue

        buf.append(line)

    flush()

    blocks: list[dict[str, Any]] = []
    outline: list[dict[str, Any]] = []
    title_found = False

    for idx, content in enumerate(raw_blocks, 1):
        block_id = f"{stem}:b{idx:03d}"
        h_m = re.match(r"^(#{1,6})\s+(.+)$", content)
        heading_level = 0
        heading_text = None
        if h_m and "\n" not in content:
            heading_level = len(h_m.group(1))
            heading_text = h_m.group(2).strip()
            if heading_level == 1 and not title_found:
                title = heading_text
                title_found = True
            if heading_level <= 3:
                outline.append({
                    "level": heading_level,
                    "title": heading_text,
                    "block_id": block_id,
                })

        blocks.append({
            "block_id": block_id,
            "kind": "generic",
            "index": idx,
            "heading_level": heading_level,
            "heading_text": heading_text,
            "md": content,
        })

    return {
        "file": rel_file,
        "title": title,
        "subtitle": "",
        "intro": "",
        "mode": "generic",
        "outline": outline,
        "blocks": blocks,
    }
