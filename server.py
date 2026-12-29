"""PaperReviewTool — 100% Offline Markdown Reading & Annotation Local Server.

Zero external dependencies (Python 3 standard library only).
Run:
    python server.py [optional_markdown_file_or_folder] [--port 8765] [--no-browser]
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import mimetypes
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import urllib.parse
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from parsers import list_markdown_files, parse_document

APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = APP_DIR / "static"
CONFIG_FILE = APP_DIR / "config.json"
DEFAULT_PORT = 8765
ANNOTATIONS_DIR_NAME = "_annotations"
DEFAULT_PREFS = {
    "theme": "paper",
    "font_size": 16,
    "bilingual_view": "both",
    "content_width": 100,
}

mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")


def now_iso() -> str:
    return dt.datetime.now().strftime("%Y-%m-%dT%H:%M:%S")


def atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


class WorkspaceManager:
    """Thread-safe manager for opened Markdown project, preferences, and _annotations storage."""

    def __init__(self, initial_path: str | None = None) -> None:
        self.lock = threading.RLock()
        self.config = self._load_config()
        self.source_path: Path | None = None
        self.base_dir: Path | None = None
        self.files: list[dict[str, Any]] = []

        target = initial_path or self.config.get("last_project")
        if target and Path(target).exists():
            try:
                self.open_path(target)
            except Exception:
                pass

    def _load_config(self) -> dict[str, Any]:
        cfg: dict[str, Any] = {
            "last_project": None,
            "recent_projects": [],
            "preferences": dict(DEFAULT_PREFS),
        }
        if CONFIG_FILE.exists():
            try:
                loaded = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    cfg.update(loaded)
                    prefs = dict(DEFAULT_PREFS)
                    if isinstance(loaded.get("preferences"), dict):
                        prefs.update(loaded["preferences"])
                    cfg["preferences"] = prefs
            except Exception:
                pass
        return cfg

    def _save_config(self) -> None:
        atomic_write_json(CONFIG_FILE, self.config)

    def update_preferences(self, partial: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            if "content_width" in partial:
                width = partial["content_width"]
                if type(width) is not int or not 1 <= width <= 100:
                    raise ValueError("阅读宽度必须为 1 到 100 之间的整数")
            prefs = dict(self.config.get("preferences", DEFAULT_PREFS))
            for k in ("theme", "font_size", "bilingual_view", "content_width"):
                if k in partial:
                    prefs[k] = partial[k]
            self.config["preferences"] = prefs
            self._save_config()
            return prefs

    def open_path(self, raw_path: str) -> dict[str, Any]:
        cleaned = raw_path.strip().strip('"').strip("'")
        if not cleaned:
            raise ValueError("路径不能为空")
        p = Path(cleaned).expanduser().resolve()
        base_dir, files = list_markdown_files(p)
        if not files:
            raise ValueError(f"该目录下未找到任何 Markdown (.md) 文件：{p}")

        with self.lock:
            self.source_path = p
            self.base_dir = base_dir
            self.files = files

            recent = [
                item for item in self.config.get("recent_projects", [])
                if item.get("path") and Path(item["path"]).resolve() != p
            ]
            recent.insert(0, {
                "path": str(p),
                "name": p.name,
                "kind": "file" if p.is_file() else "dir",
                "file_count": len(files),
                "last_opened": now_iso(),
            })
            self.config["recent_projects"] = recent[:15]
            self.config["last_project"] = str(p)
            self._save_config()
            return self.get_state()

    def get_annotation_dir(self) -> Path:
        if self.base_dir is None or self.source_path is None:
            raise ValueError("当前尚未打开任何文档或目录")
        saved = self.config.get("annotation_dirs", {}).get(os.path.normcase(self.source_path))
        return Path(saved) if saved else self.base_dir / ANNOTATIONS_DIR_NAME

    def get_annotation_file(self) -> Path:
        if self.source_path is None or self.base_dir is None:
            raise ValueError("当前尚未打开任何文档或目录")
        anno_dir = self.get_annotation_dir()
        if self.source_path.is_file():
            return anno_dir / f"{self.source_path.stem}.annotations.json"
        return anno_dir / "annotations.json"

    def _read_annotations_doc(self, path: Path | None = None) -> dict[str, Any]:
        anno_file = path or self.get_annotation_file()
        if anno_file.exists():
            try:
                data = json.loads(anno_file.read_text(encoding="utf-8"))
            except ValueError as exc:
                raise ValueError(f"无法解析批注文件，已保留原文件：{anno_file}") from exc
            if not (isinstance(data, dict) and isinstance(data.get("annotations"), list)
                    and all(isinstance(a, dict) and isinstance(a.get("file"), str)
                            and isinstance(a.get("id"), str) for a in data["annotations"])):
                raise ValueError(f"批注文件格式不正确，已保留原文件：{anno_file}")
            return data
        return {
            "schema_version": 1,
            "source_path": str(self.source_path),
            "annotations": [],
        }

    def _write_annotations_doc(self, doc: dict[str, Any]) -> None:
        doc["source_path"] = str(self.source_path)
        doc["updated_at"] = now_iso()
        atomic_write_json(self.get_annotation_file(), doc)

    def set_annotation_dir(self, raw_path: str, source: str, use_existing: bool = False) -> dict[str, Any]:
        """Switch storage for this project only. Never replace an existing annotation file."""
        with self.lock:
            if not self.source_path or not self.base_dir or source != str(self.source_path):
                raise ValueError("当前项目已改变，请刷新页面后重试")
            folder = Path(raw_path.strip().strip('"').strip("'")).expanduser()
            if not folder.is_absolute():
                raise ValueError("请输入保存文件夹的完整路径")
            folder = folder.resolve()
            if folder.exists() and not folder.is_dir():
                raise ValueError("请选择文件夹，不能选择文件")
            current = self.get_annotation_file()
            target = folder / current.name
            if target == current:
                return {"state": self.get_state(), "annotations": self.list_annotations()}

            folder.mkdir(parents=True, exist_ok=True)
            if target.exists():
                doc = self._read_annotations_doc(target)
                if not doc.get("source_path") or Path(doc["source_path"]) != self.source_path:
                    raise ValueError(f"此目录的 {target.name} 属于其他项目或来源不明，请另选目录")
                if not use_existing:
                    return {"existing_count": len(doc["annotations"])}
                # Subsequent saves require permission to create a temporary file here.
                with tempfile.NamedTemporaryFile(dir=folder):
                    pass
            else:
                if use_existing:
                    raise ValueError("目标批注文件已变动，请重新选择")
                doc = self._read_annotations_doc()
                doc["source_path"] = source
                with target.open("x", encoding="utf-8") as f:
                    json.dump(doc, f, ensure_ascii=False, indent=2)
                    f.write("\n")

            locations = dict(self.config.get("annotation_dirs", {}))
            key = os.path.normcase(self.source_path)
            if folder == (self.base_dir / ANNOTATIONS_DIR_NAME).resolve():
                locations.pop(key, None)
            else:
                locations[key] = str(folder)
            updated = {**self.config, "annotation_dirs": locations}
            atomic_write_json(CONFIG_FILE, updated)
            self.config = updated
            return {"state": self.get_state(), "annotations": doc["annotations"]}

    def get_state(self) -> dict[str, Any]:
        with self.lock:
            if self.source_path and self.source_path.exists():
                try:
                    self.base_dir, self.files = list_markdown_files(self.source_path)
                except Exception:
                    pass

            counts: dict[str, dict[str, int]] = {}
            open_total = 0
            resolved_total = 0
            anno_dir_str = None
            anno_file_str = None
            if self.source_path and self.base_dir:
                anno_dir_str = str(self.get_annotation_dir())
                anno_file_str = str(self.get_annotation_file())
                for item in self._read_annotations_doc()["annotations"]:
                    f = item.get("file", "")
                    bucket = counts.setdefault(f, {"open": 0, "resolved": 0})
                    if item.get("status") == "resolved":
                        bucket["resolved"] += 1
                        resolved_total += 1
                    else:
                        bucket["open"] += 1
                        open_total += 1

            files_with_counts = []
            for entry in self.files:
                c = counts.get(entry["file"], {"open": 0, "resolved": 0})
                files_with_counts.append({**entry, "open_count": c["open"], "resolved_count": c["resolved"]})

            recent = [
                item for item in self.config.get("recent_projects", [])
                if item.get("path") and Path(item["path"]).exists()
            ]
            return {
                "opened": self.source_path is not None,
                "source_path": str(self.source_path) if self.source_path else None,
                "project_name": self.source_path.name if self.source_path else None,
                "base_dir": str(self.base_dir) if self.base_dir else None,
                "annotation_dir": anno_dir_str,
                "annotation_file": anno_file_str,
                "default_annotation_dir": str(self.base_dir / ANNOTATIONS_DIR_NAME) if self.base_dir else None,
                "summary": {
                    "open": open_total,
                    "resolved": resolved_total,
                    "total": open_total + resolved_total,
                },
                "files": files_with_counts,
                "recent_projects": recent,
                "preferences": self.config.get("preferences", dict(DEFAULT_PREFS)),
            }

    def get_document(self, rel_file: str) -> dict[str, Any]:
        with self.lock:
            if self.base_dir is None:
                raise ValueError("尚未打开文档目录")
            return parse_document(self.base_dir, rel_file)

    def search(self, query: str) -> list[dict[str, Any]]:
        q = query.strip().lower()
        if not q or self.base_dir is None:
            return []
        results: list[dict[str, Any]] = []
        with self.lock:
            for entry in self.files:
                try:
                    doc = parse_document(self.base_dir, entry["file"])
                except Exception:
                    continue
                for blk in doc["blocks"]:
                    text = (
                        f"{blk.get('en_md', '')}\n{blk.get('zh_md', '')}"
                        if doc["mode"] == "bilingual"
                        else blk.get("md", "")
                    )
                    pos = text.lower().find(q)
                    if pos != -1:
                        start = max(0, pos - 40)
                        end = min(len(text), pos + len(q) + 80)
                        snippet = text[start:end].replace("\n", " ").strip()
                        if start > 0:
                            snippet = "…" + snippet
                        if end < len(text):
                            snippet = snippet + "…"
                        results.append({
                            "file": entry["file"],
                            "title": entry["title"],
                            "block_id": blk["block_id"],
                            "snippet": snippet,
                        })
                        if len(results) >= 40:
                            return results
        return results

    def list_annotations(self) -> list[dict[str, Any]]:
        with self.lock:
            if self.source_path is None:
                return []
            return self._read_annotations_doc()["annotations"]

    def create_annotation(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            doc = self._read_annotations_doc()
            ts = now_iso()
            anno_id = f"anno_{dt.datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(2)}"
            item = {
                "id": anno_id,
                "file": str(payload.get("file", "")).strip(),
                "block_id": str(payload.get("block_id", "")).strip(),
                "lang": str(payload.get("lang", "text")).strip() or "text",
                "anchor_mode": "block" if payload.get("anchor_mode") == "block" else "selection",
                "quote": str(payload.get("quote", "")),
                "prefix": str(payload.get("prefix", "")),
                "suffix": str(payload.get("suffix", "")),
                "start_offset": payload.get("start_offset"),
                "end_offset": payload.get("end_offset"),
                "comment": str(payload.get("comment", "")).strip(),
                "tag": str(payload.get("tag", "润色")).strip() or "润色",
                "status": "open",
                "created_at": ts,
                "updated_at": ts,
            }
            if not item["file"] or not item["block_id"]:
                raise ValueError("批注缺少 file 或 block_id 锚点")
            if not item["comment"]:
                raise ValueError("批注内容不能为空")

            doc["annotations"].append(item)
            self._write_annotations_doc(doc)
            return item

    def _replace_anchor(self, item: dict[str, Any], payload: dict[str, Any]) -> None:
        if payload.get("file", item["file"]) != item["file"]:
            raise ValueError("只能在原文档内重新选取")
        doc = self.get_document(item["file"])
        block_id = payload.get("block_id")
        block = next((b for b in doc["blocks"] if b["block_id"] == block_id), None)
        if block is None:
            raise ValueError("找不到选取的段落，请刷新文档后重试")

        mode, lang = payload.get("anchor_mode"), payload.get("lang")
        if mode not in ("selection", "block"):
            raise ValueError("选取方式无效")
        languages = ("text",)
        if doc["mode"] == "bilingual":
            languages = ("en", "zh") if block.get("zh_md") else ("en",)
            if mode == "block":
                languages = ("both",)
        if lang not in languages:
            raise ValueError("选取的语言与段落不匹配")

        if mode == "block":
            item.update(quote="", prefix="", suffix="", start_offset=None, end_offset=None)
        else:
            quote, prefix, suffix = (payload.get(k) for k in ("quote", "prefix", "suffix"))
            start, end = payload.get("start_offset"), payload.get("end_offset")
            # Browser Range offsets count UTF-16 code units, including surrogate pairs.
            if (not all(isinstance(s, str) for s in (quote, prefix, suffix)) or not quote.strip()
                    or type(start) is not int or type(end) is not int or start < 0
                    or end - start != len(quote.encode("utf-16-le")) // 2):
                raise ValueError("选区或上下文不完整，请重新选取")
            item.update(quote=quote, prefix=prefix, suffix=suffix, start_offset=start, end_offset=end)
        item.update(block_id=block_id, lang=lang, anchor_mode=mode)

    def update_annotation(self, anno_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            doc = self._read_annotations_doc()
            for item in doc["annotations"]:
                if item.get("id") == anno_id:
                    if any(key in payload for key in ("block_id", "lang", "anchor_mode")):
                        self._replace_anchor(item, payload)
                    else:
                        # Older clients can still update quote fields within the same anchor.
                        for key in ("quote", "prefix", "suffix", "start_offset", "end_offset"):
                            if key in payload:
                                item[key] = payload[key]
                    for key in ("comment", "tag", "status"):
                        if key in payload:
                            item[key] = str(payload[key]).strip()
                    if item.get("status") not in ("open", "resolved"):
                        item["status"] = "open"
                    item["updated_at"] = now_iso()
                    self._write_annotations_doc(doc)
                    return item
            raise KeyError(f"未找到批注：{anno_id}")

    def delete_annotation(self, anno_id: str) -> None:
        with self.lock:
            doc = self._read_annotations_doc()
            before = len(doc["annotations"])
            doc["annotations"] = [a for a in doc["annotations"] if a.get("id") != anno_id]
            if len(doc["annotations"]) == before:
                raise KeyError(f"未找到批注：{anno_id}")
            self._write_annotations_doc(doc)

    def export_markdown(self, status_filter: str = "open", save_to_disk: bool = False,
                        quotes: dict[str, dict[str, str]] | None = None) -> dict[str, Any]:
        with self.lock:
            doc = self._read_annotations_doc()
            items = doc["annotations"]
            if status_filter == "open":
                items = [a for a in items if a.get("status") != "resolved"]
            elif status_filter == "resolved":
                items = [a for a in items if a.get("status") == "resolved"]

            by_file: dict[str, list[dict[str, Any]]] = {}
            for a in items:
                by_file.setdefault(a.get("file", "unknown"), []).append(a)

            file_order = {entry["file"]: idx for idx, entry in enumerate(self.files)}
            title_map = {entry["file"]: entry["title"] for entry in self.files}

            lines = [
                f"# 批注修改清单：{self.source_path.name if self.source_path else ''}",
                "",
                f"- 原文路径：`{self.source_path}`",
                f"- 批注文件：`{self.get_annotation_file()}`",
                f"- 导出时间：{now_iso().replace('T', ' ')}",
                f"- 筛选范围：`{status_filter}`（共 {len(items)} 条）",
                "",
            ]

            if not items:
                lines.append("> 当前筛选条件下暂无批注。")
            else:
                for rel_file in sorted(by_file.keys(), key=lambda f: (file_order.get(f, 9999), f)):
                    file_items = sorted(by_file[rel_file], key=lambda x: (x.get("block_id", ""), x.get("created_at", "")))
                    title = title_map.get(rel_file, rel_file)
                    lines.append(f"## {title} (`{rel_file}`)")
                    lines.append("")
                    for idx, a in enumerate(file_items, 1):
                        checkbox = "x" if a.get("status") == "resolved" else " "
                        lang_badge = {"en": "EN", "zh": "ZH", "both": "EN/ZH", "text": "MD"}.get(
                            a.get("lang", "text"), a.get("lang", "")
                        )
                        mode_text = "整段批注" if a.get("anchor_mode") == "block" else "划词批注"
                        lines.append(
                            f"### {idx}. [{checkbox}] `{a.get('block_id')}` · {lang_badge} · {mode_text} · [{a.get('tag', '批注')}]"
                        )
                        if a.get("quote"):
                            # Reconstructed legacy math is for this export only.
                            quote = a["quote"]
                            restored = (quotes or {}).get(a["id"])
                            if restored and restored.get("original") == quote:
                                quote = restored["quote"]
                            q = quote.replace("\n", " ").strip()
                            lines.append(f"> 原文：{q}")
                        lines.append("")
                        lines.append(f"**批注意见**：{a.get('comment', '')}")
                        lines.append(f"<sub>ID: `{a.get('id')}` · 更新于 {a.get('updated_at', '')}</sub>")
                        lines.append("")

            md_text = "\n".join(lines).strip() + "\n"
            saved_path = None
            if save_to_disk:
                out_file = self.get_annotation_dir() / "review_checklist.md"
                out_file.parent.mkdir(parents=True, exist_ok=True)
                if out_file.exists():
                    with out_file.open(encoding="utf-8", errors="replace") as existing:
                        header = [existing.readline().rstrip() for _ in range(3)]
                    if header != lines[:3] or out_file.resolve() == self.source_path:
                        raise ValueError("目录中已有其他同名文件，请更换批注目录或选择「下载 .md」")
                out_file.write_text(md_text, encoding="utf-8")
                saved_path = str(out_file)

            return {
                "count": len(items),
                "markdown": md_text,
                "saved_path": saved_path,
            }


def open_native_picker(kind: str = "dir", initial_dir: str | None = None) -> str | None:
    """Open a native OS folder/file picker in an isolated subprocess (thread-safe)."""
    script = (
        "import sys, tkinter as tk\n"
        "from tkinter import filedialog\n"
        "root = tk.Tk()\n"
        "root.withdraw()\n"
        "root.attributes('-topmost', True)\n"
        "kind = sys.argv[1]\n"
        "initdir = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else None\n"
        "if kind == 'file':\n"
        "    path = filedialog.askopenfilename(title='选择 Markdown 文件', initialdir=initdir, filetypes=[('Markdown 文件', '*.md'), ('所有文件', '*.*')])\n"
        "elif kind == 'annotation':\n"
        "    path = filedialog.askdirectory(title='选择批注保存位置', initialdir=initdir)\n"
        "else:\n"
        "    path = filedialog.askdirectory(title='选择包含 Markdown 的文件夹', initialdir=initdir)\n"
        "print(path or '', end='')\n"
    )
    proc = subprocess.run(
        [sys.executable, "-X", "utf8", "-c", script, kind, initial_dir or ""],
        capture_output=True,
        encoding="utf-8",
        check=True,
        timeout=120,
    )
    selected = proc.stdout.strip()
    return selected or None


def make_handler(manager: WorkspaceManager) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            pass

        def _send_json(self, data: Any, status: int = HTTPStatus.OK) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_error_json(self, message: str, status: int = HTTPStatus.BAD_REQUEST) -> None:
            self._send_json({"error": message}, status=status)

        def _read_json_body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0") or "0")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def _serve_static(self, rel_path: str) -> None:
            clean = rel_path.lstrip("/")
            if clean == "" or clean == "index.html":
                clean = "index.html"
            elif clean.startswith("static/"):
                clean = clean.removeprefix("static/")
            target = (STATIC_DIR / clean).resolve()
            try:
                target.relative_to(STATIC_DIR.resolve())
            except ValueError:
                self.send_error(HTTPStatus.FORBIDDEN)
                return
            if not target.is_file():
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            ctype, _ = mimetypes.guess_type(str(target))
            data = target.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ctype or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            if "vendor/" in clean:
                self.send_header("Cache-Control", "public, max-age=86400")
            else:
                self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

            try:
                if path == "/api/state":
                    self._send_json(manager.get_state())
                elif path == "/api/document":
                    rel_file = (qs.get("file") or [""])[0]
                    self._send_json(manager.get_document(rel_file))
                elif path == "/api/annotations":
                    self._send_json({"annotations": manager.list_annotations()})
                elif path == "/api/search":
                    q = (qs.get("q") or [""])[0]
                    self._send_json({"results": manager.search(q)})
                elif path == "/api/export":
                    status_filter = (qs.get("status") or ["open"])[0]
                    download = (qs.get("download") or ["0"])[0] in ("1", "true", "yes")
                    save_flag = (qs.get("save") or ["0"])[0] in ("1", "true", "yes")
                    res = manager.export_markdown(status_filter=status_filter, save_to_disk=save_flag)
                    if download:
                        raw_bytes = res["markdown"].encode("utf-8")
                        self.send_response(HTTPStatus.OK)
                        self.send_header("Content-Type", "text/markdown; charset=utf-8")
                        self.send_header("Content-Disposition", 'attachment; filename="review_checklist.md"')
                        self.send_header("Content-Length", str(len(raw_bytes)))
                        self.end_headers()
                        self.wfile.write(raw_bytes)
                    else:
                        self._send_json(res)
                else:
                    self._serve_static(path)
            except FileNotFoundError as exc:
                self._send_error_json(str(exc), HTTPStatus.NOT_FOUND)
            except PermissionError as exc:
                self._send_error_json(str(exc), HTTPStatus.FORBIDDEN)
            except Exception as exc:
                self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)

        def do_POST(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            try:
                body = self._read_json_body()
                if path == "/api/open":
                    self._send_json(manager.open_path(body.get("path", "")))
                elif path == "/api/pick":
                    kind = body.get("kind", "dir")
                    init_dir = str(manager.base_dir) if manager.base_dir else None
                    if kind == "annotation" and manager.get_annotation_dir().is_dir():
                        init_dir = str(manager.get_annotation_dir())
                    chosen = open_native_picker(kind=kind, initial_dir=init_dir)
                    self._send_json({"path": chosen})
                elif path == "/api/annotation-dir":
                    self._send_json(manager.set_annotation_dir(
                        body.get("path", ""), body.get("source_path", ""), body.get("use_existing") is True
                    ))
                elif path == "/api/preferences":
                    prefs = manager.update_preferences(body)
                    self._send_json({"preferences": prefs})
                elif path == "/api/annotations":
                    item = manager.create_annotation(body)
                    self._send_json({"annotation": item, "state": manager.get_state()}, HTTPStatus.CREATED)
                elif path in ("/api/export", "/api/export/save"):
                    res = manager.export_markdown(status_filter=body.get("status", "open"),
                                                  save_to_disk=path == "/api/export/save",
                                                  quotes=body.get("quotes"))
                    self._send_json(res)
                else:
                    self._send_error_json("未知接口", HTTPStatus.NOT_FOUND)
            except Exception as exc:
                self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)

        def do_PUT(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            try:
                if path.startswith("/api/annotations/"):
                    anno_id = urllib.parse.unquote(path.removeprefix("/api/annotations/"))
                    body = self._read_json_body()
                    item = manager.update_annotation(anno_id, body)
                    self._send_json({"annotation": item, "state": manager.get_state()})
                else:
                    self._send_error_json("未知接口", HTTPStatus.NOT_FOUND)
            except KeyError as exc:
                self._send_error_json(str(exc), HTTPStatus.NOT_FOUND)
            except Exception as exc:
                self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)

        def do_DELETE(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            try:
                if path.startswith("/api/annotations/"):
                    anno_id = urllib.parse.unquote(path.removeprefix("/api/annotations/"))
                    manager.delete_annotation(anno_id)
                    self._send_json({"deleted": anno_id, "state": manager.get_state()})
                else:
                    self._send_error_json("未知接口", HTTPStatus.NOT_FOUND)
            except KeyError as exc:
                self._send_error_json(str(exc), HTTPStatus.NOT_FOUND)
            except Exception as exc:
                self._send_error_json(str(exc), HTTPStatus.BAD_REQUEST)

    return Handler


def find_free_port(preferred: int) -> int:
    for port in [preferred] + list(range(preferred + 1, preferred + 40)):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("未能找到可用的本地端口")


def main() -> None:
    parser = argparse.ArgumentParser(description="PaperReviewTool — 纯离线 Markdown 阅读与批注工具")
    parser.add_argument("target", nargs="?", default=None, help="可选：启动时直接打开的 Markdown 文件或目录路径")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"本地服务端口（默认 {DEFAULT_PORT}）")
    parser.add_argument("--no-browser", action="store_true", help="启动时不自动打开浏览器")
    args = parser.parse_args()

    manager = WorkspaceManager(initial_path=args.target)
    port = find_free_port(args.port)
    url = f"http://127.0.0.1:{port}"
    server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(manager))

    print("=" * 60)
    print("PaperReviewTool（纯离线 Markdown 阅读与批注工具）已启动")
    print(f"访问地址：{url}")
    if manager.source_path:
        print(f"当前文档：{manager.source_path}")
        print(f"批注保存：{manager.get_annotation_file()}")
    print("按 Ctrl+C 停止服务")
    print("=" * 60, flush=True)

    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止。")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
