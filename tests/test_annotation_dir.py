import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import server


class AnnotationDirectoryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        config = patch.object(server, "CONFIG_FILE", root / "config.json")
        config.start()
        self.addCleanup(config.stop)
        self.project = root / "project"
        self.project.mkdir()
        self.paper = self.project / "paper.md"
        self.paper.write_text("# Example", encoding="utf-8")
        self.destination = root / "批注 副本"
        self.manager = server.WorkspaceManager(str(self.project))
        self.payload = {"file": "paper.md", "block_id": "paper:b001", "comment": "原批注"}

    def test_copy_edit_restart_and_restore(self):
        item = self.manager.create_annotation(self.payload)
        original = self.manager.get_annotation_file()
        before = original.read_bytes()
        source = str(self.project)
        self.manager.set_annotation_dir(str(self.destination), source)
        self.manager.update_annotation(item["id"], {"comment": "新版"})
        manager = server.WorkspaceManager()
        self.assertEqual(manager.get_annotation_file(), self.destination / "annotations.json")
        self.assertEqual(manager.list_annotations()[0]["comment"], "新版")
        export = manager.export_markdown(save_to_disk=True)
        self.assertEqual(Path(export["saved_path"]), self.destination / "review_checklist.md")
        self.assertEqual(original.read_bytes(), before)

        result = manager.set_annotation_dir(str(original.parent), source)
        self.assertEqual(result, {"existing_count": 1})
        self.assertEqual(manager.get_annotation_dir(), self.destination)
        manager.set_annotation_dir(str(original.parent), source, use_existing=True)
        self.assertEqual(server.WorkspaceManager().list_annotations(), [item])
        self.assertEqual(original.read_bytes(), before)

    def test_single_file_has_independent_setting(self):
        self.manager.open_path(str(self.paper))
        self.manager.set_annotation_dir(str(self.destination), str(self.paper))
        self.manager.create_annotation(self.payload)
        self.assertTrue((self.destination / "paper.annotations.json").is_file())
        self.manager.open_path(str(self.project))
        self.assertEqual(self.manager.get_annotation_dir(), self.project / "_annotations")
        self.assertEqual(self.manager.list_annotations(), [])
        self.manager.open_path(str(self.paper))
        self.assertEqual(self.manager.get_annotation_dir(), self.destination)
        self.assertEqual(len(self.manager.list_annotations()), 1)

    def test_export_does_not_replace_unrelated_markdown(self):
        self.manager.set_annotation_dir(str(self.destination), str(self.project))
        paper = self.destination / "review_checklist.md"
        paper.write_text("# Keep this", encoding="utf-8")
        with self.assertRaises(ValueError):
            self.manager.export_markdown(save_to_disk=True)
        self.assertEqual(paper.read_text(encoding="utf-8"), "# Keep this")

    def test_invalid_or_foreign_target_preserves_original(self):
        original = self.manager.get_annotation_dir()
        self.destination.mkdir()
        target = self.destination / "annotations.json"
        for content in ("{", "{}", json.dumps({"source_path": str(self.paper), "annotations": []})):
            with self.subTest(content=content):
                target.write_text(content, encoding="utf-8")
                with self.assertRaises(ValueError):
                    self.manager.set_annotation_dir(str(self.destination), str(self.project), use_existing=True)
                self.assertEqual(target.read_text(encoding="utf-8"), content)
                self.assertEqual(server.WorkspaceManager().get_annotation_dir(), original)
        for path in ("", "relative", str(self.paper)):
            with self.assertRaises(ValueError):
                self.manager.set_annotation_dir(path, str(self.project))
        with self.assertRaises(ValueError):
            self.manager.set_annotation_dir(str(self.destination), str(self.paper))
        self.assertEqual(self.manager.get_annotation_dir(), original)
