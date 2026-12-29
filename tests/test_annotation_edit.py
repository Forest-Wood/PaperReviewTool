import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import server


class AnnotationEditTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        config = patch.object(server, "CONFIG_FILE", root / "config.json")
        config.start()
        self.addCleanup(config.stop)
        (root / "paper.md").write_text("One.\n\nTwo 📚.", encoding="utf-8")
        self.manager = server.WorkspaceManager(str(root))
        first, second = self.manager.get_document("paper.md")["blocks"]
        item = self.manager.create_annotation({
            "file": "paper.md", "block_id": first["block_id"], "anchor_mode": "block", "comment": "检查",
        })
        self.original = self.manager.update_annotation(item["id"], {"status": "resolved"})
        self.selection = {
            "file": "paper.md", "block_id": second["block_id"], "anchor_mode": "selection",
            "lang": "text", "quote": "📚", "prefix": "Two ", "suffix": ".", "start_offset": 4, "end_offset": 6,
        }

    def test_replace_block_preserves_identity_status_and_utf16_offsets(self):
        self.manager.update_annotation(self.original["id"], self.selection)
        saved, = server.WorkspaceManager().list_annotations()
        for key in ("id", "created_at", "status", "comment", "tag"):
            self.assertEqual(saved[key], self.original[key])
        for key, value in self.selection.items():
            self.assertEqual(saved[key], value)

    def test_invalid_replacement_does_not_write_any_changes(self):
        path = self.manager.get_annotation_file()
        before = path.read_bytes()
        for change in ({"file": "other.md"}, {"block_id": "missing"}, {"lang": "zh"},
                       {"quote": ""}, {"start_offset": -1}, {"end_offset": 5}, {"prefix": None}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.manager.update_annotation(self.original["id"], {
                    **self.selection, **change, "comment": "未保存", "tag": "新标签",
                })
            self.assertEqual(path.read_bytes(), before)
