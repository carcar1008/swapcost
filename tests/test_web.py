"""Check that the website (docs/swapcost.js) agrees with the Python package."""

import json
import os
import shutil
import subprocess
import unittest
from pathlib import Path

from swapcost.cli import analyse
from test_swapcost import SETTINGS, Base, cube, mesh_xml, part

NODE = os.environ.get("NODE") or shutil.which("node")
RUNNER = Path(__file__).with_name("run_web.mjs")


def compare(test, path):
    run = subprocess.run([NODE, str(RUNNER), str(path)], capture_output=True, text=True, encoding="utf-8")
    test.assertEqual(run.returncode, 0, run.stderr)
    web, here = json.loads(run.stdout), analyse(path)
    test.assertEqual(web["has_flush_table"], here["has_flush_table"])
    test.assertEqual(len(web["plates"]), len(here["plates"]))
    for a, b in zip(web["plates"], here["plates"]):
        for key in ("name", "layers", "mixed_layers", "swaps", "filaments"):
            test.assertEqual(a[key], b[key], key)
        for key in ("volume", "grams", "seconds"):
            test.assertAlmostEqual(a[key], b[key], places=4, msg=key)
        if b["swaps"]:
            test.assertEqual(a["saved_if_separate"], {str(k): v for k, v in b["saved_if_separate"].items()})
            test.assertEqual(a["orientations"], {k: v["swaps"] for k, v in b["orientations"].items()})


@unittest.skipUnless(NODE, "Node.js is not installed")
class WebTests(Base):
    def test_parts_and_paint(self):
        self.write(
            mesh_xml(1, cube(0, 0, 0, 5, 5, 2), {2: "8", 3: "8", 4: "48443", 7: "2C"})
            + mesh_xml(2, cube(9, 0, 0.3, 14, 5, 3.1))
            + '<object id="3"><components><component objectid="2" '
            'transform="0 1 0 -1 0 0 0 0 1.5 3 4 1"/></components></object>',
            '<item objectid="1"/><item objectid="2"/>'
            '<item objectid="3" transform="1 0 0 0 0 1 0 -1 0 20 0 9"/>',
            part(1, 1) + part(2, 2) + part(3, 2),
            SETTINGS,
        )
        compare(self, self.path)

    def test_plates_and_no_settings(self):
        inst = '<model_instance><metadata key="object_id" value="{}"/></model_instance>'
        self.write(
            "".join(mesh_xml(i, cube(0, 0, 0, 5, 5, i)) for i in (1, 2, 3)),
            '<item objectid="1"/><item objectid="2"/><item objectid="3" printable="0"/>',
            part(1, 1) + part(2, 2)
            + f'<plate><metadata key="plater_name" value="A &amp; B"/>{inst.format(1)}</plate>'
            + f"<plate>{inst.format(2)}</plate>",
        )
        compare(self, self.path)

    def test_damaged_file(self):
        self.path.write_text("not a zip")
        run = subprocess.run([NODE, str(RUNNER), str(self.path)], capture_output=True, text=True)
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("isn't a 3MF file", run.stderr)


if __name__ == "__main__":
    unittest.main()
