"""Document parsers for PaperReviewTool (offline Markdown & bilingual Markdown)."""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from .bilingual_md import is_bilingual_markdown, parse_bilingual_markdown
from .generic_md import parse_generic_markdown

IGNORED_DIRS = {
    "_annotations",
    ".git",
    ".vscode",
    "__pycache__",
    "node_modules",
    ".obsidian",
}


def natural_sort_key(text: str) -> list[Any]:
    return [int(tok) if tok.isdigit() else tok.lower() for tok in re.split(r"(\d+)", text)]


def list_markdown_files(source_path: Path) -> tuple[Path, list[dict[str, Any]]]:
    """Return (base_dir, list_of_file_entries) for a Markdown file or directory."""
    source_path = source_path.resolve()
    if source_path.is_file():
        if source_path.suffix.lower() != ".md":
            raise ValueError(f"仅支持 Markdown (.md) 文件：{source_path}")
        base_dir = source_path.parent
        files = [source_path]
    elif source_path.is_dir():
        base_dir = source_path
        files = []
        for p in source_path.rglob("*.md"):
            rel_parts = p.relative_to(source_path).parts
            if any(part in IGNORED_DIRS or part.startswith(".") for part in rel_parts[:-1]):
                continue
            files.append(p)
        files.sort(key=lambda p: (
            0 if p.name.lower() == "readme.md" and p.parent == source_path else 1,
            natural_sort_key(str(p.relative_to(source_path)).replace("\\", "/")),
        ))
    else:
        raise FileNotFoundError(f"路径不存在：{source_path}")

    entries: list[dict[str, Any]] = []
    for f in files:
        rel = f.relative_to(base_dir).as_posix()
        raw = f.read_text(encoding="utf-8", errors="replace")
        title = _extract_title(raw, f.stem)
        mode = "bilingual" if is_bilingual_markdown(raw) else "generic"
        entries.append({
            "file": rel,
            "name": f.name,
            "title": title,
            "mode": mode,
            "size": f.stat().st_size,
        })
    return base_dir, entries


def parse_document(base_dir: Path, rel_file: str) -> dict[str, Any]:
    """Parse a single Markdown document relative to base_dir."""
    target = (base_dir / rel_file).resolve()
    try:
        target.relative_to(base_dir.resolve())
    except ValueError as exc:
        raise PermissionError("禁止访问目录外的文件") from exc
    if not target.is_file():
        raise FileNotFoundError(f"文件不存在：{rel_file}")

    raw = target.read_text(encoding="utf-8", errors="replace")
    if is_bilingual_markdown(raw):
        return parse_bilingual_markdown(raw, rel_file)
    return parse_generic_markdown(raw, rel_file)


def _extract_title(raw: str, fallback: str) -> str:
    for line in raw.splitlines():
        s = line.strip()
        if s.startswith("# "):
            return s[2:].strip()
    return fallback
