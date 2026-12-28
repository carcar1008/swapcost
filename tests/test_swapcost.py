import contextlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

import numpy as np

from swapcost.cli import analyse, main
from swapcost.estimate import estimate, layer_use
from swapcost.paint import leaves
from swapcost.reader import ProjectError, Settings, read

NS = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"
FACES = [
    (0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), (0, 1, 5), (0, 5, 4),
    (1, 2, 6), (1, 6, 5), (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7),
]  # fmt: skip


def cube(x0, y0, z0, x1, y1, z1):
    return np.array(
        [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
         (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], float
    )  # fmt: skip


def mesh_xml(oid, verts, paint=None):
    v = "".join(f'<vertex x="{a}" y="{b}" z="{c}"/>' for a, b, c in verts)
    t = "".join(
        f'<triangle v1="{a}" v2="{b}" v3="{c}"'
        + (f' paint_color="{paint[i]}"' if paint and i in paint else "")
        + "/>"
        for i, (a, b, c) in enumerate(FACES)
    )
    return (
        f'<object id="{oid}" type="model"><mesh><vertices>{v}</vertices>'
        f"<triangles>{t}</triangles></mesh></object>"
    )


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "test.3mf"

    def write(self, objects, items, config="", settings=None):
        with zipfile.ZipFile(self.path, "w") as z:
            z.writestr(
                "3D/3dmodel.model",
                f'<model xmlns="{NS}"><resources>{objects}</resources><build>{items}</build></model>',
            )
            if config:
                z.writestr("Metadata/model_settings.config", f"<config>{config}</config>")
            if settings is not None:
                z.writestr("Metadata/project_settings.config", json.dumps(settings))
        return self.path


SETTINGS = {
    "layer_height": "0.2",
    "initial_layer_print_height": "0.2",
    "filament_colour": ["#000000", "#FFFFFF"],
    "filament_density": ["1.0", "2.0"],
    "flush_volumes_matrix": ["0", "600", "200", "0"],
    "flush_multiplier": "1.5",
}


def part(oid, filament, subtype="normal_part"):
    return (
        f'<object id="{oid}"><metadata key="extruder" value="{filament}"/>'
        f'<part id="{oid}" subtype="{subtype}"/></object>'
    )


class PaintTests(unittest.TestCase):
    tri = np.array([(0, 0, 0), (4, 0, 0), (0, 4, 0)], float)

    def test_whole_triangle(self):
        self.assertEqual([c for c, _ in leaves("4", self.tri)], [1])
        self.assertEqual([c for c, _ in leaves("8", self.tri)], [2])

    def test_high_filament_numbers(self):
        self.assertEqual([c for c, _ in leaves("0C", self.tri)], [3])
        self.assertEqual([c for c, _ in leaves("2C", self.tri)], [5])

    def test_splits_cover_the_triangle(self):
        for sides in (1, 2, 3):
            for special in range(3):
                code = "4" * (sides + 1) + format(sides | special << 2, "X")
                got = leaves(code, self.tri)
                self.assertEqual(len(got), sides + 1)
                area = sum(abs(np.cross(t[1] - t[0], t[2] - t[0])[2]) / 2 for _, t in got)
                self.assertAlmostEqual(area, 8.0)

    def test_damaged_code(self):
        with self.assertRaises(ValueError):
            leaves("3", self.tri)


class LayerTests(unittest.TestCase):
    def test_stacked_blocks_do_not_share_a_layer(self):
        tris = {1: cube(0, 0, 0, 9, 9, 1)[FACES], 2: cube(0, 0, 1, 9, 9, 2)[FACES]}
        _, table = layer_use(tris, 0.2, 0.2)
        self.assertEqual(len(table), 10)
        self.assertEqual(table[:5, 0].tolist(), [True] * 5)
        self.assertFalse(table[5:, 0].any())
        self.assertTrue(table[5:, 1].all())


class ProjectTests(Base):
    def test_side_by_side(self):
        self.write(
            mesh_xml(1, cube(0, 0, 0, 5, 5, 2)) + mesh_xml(2, cube(9, 0, 0, 14, 5, 2)),
            '<item objectid="1"/><item objectid="2"/>',
            part(1, 1) + part(2, 2),
            SETTINGS,
        )
        plate = analyse(self.path)["plates"][0]
        # Ten layers with two filaments: one swap each, keeping the last filament.
        self.assertEqual((plate["layers"], plate["mixed_layers"], plate["swaps"]), (10, 10, 10))
        # Starting with white gives 5 swaps to black and 5 to white either way.
        self.assertAlmostEqual(plate["volume"], (5 * 600 + 5 * 200) * 1.5)
        self.assertAlmostEqual(plate["grams"], (5 * 600 * 2 + 5 * 200) * 1.5 / 1000)
        self.assertEqual(plate["saved_if_separate"], {1: 10, 2: 10})

    def test_stacked_model_needs_one_swap(self):
        self.write(
            mesh_xml(1, cube(0, 0, 0, 5, 5, 1)) + mesh_xml(2, cube(0, 0, 1, 5, 5, 2)),
            '<item objectid="1"/><item objectid="2"/>',
            part(1, 1) + part(2, 2),
            SETTINGS,
        )
        plate = analyse(self.path)["plates"][0]
        self.assertEqual(plate["swaps"], 1)
        self.assertGreater(plate["orientations"]["on its left side"]["swaps"], 1)

    def test_painted_faces(self):
        self.write(
            mesh_xml(1, cube(0, 0, 0, 5, 5, 2), {2: "8", 3: "8"}),
            '<item objectid="1"/>',
            part(1, 1),
            SETTINGS,
        )
        plate = analyse(self.path)["plates"][0]
        self.assertEqual(plate["filaments"], [1, 2])
        self.assertEqual(plate["mixed_layers"], 1)

    def test_transform_and_components(self):
        self.write(
            mesh_xml(1, cube(0, 0, 0, 5, 5, 2))
            + '<object id="2"><components><component objectid="1" '
            'transform="1 0 0 0 1 0 0 0 2 0 0 0"/></components></object>',
            '<item objectid="2" transform="1 0 0 0 1 0 0 0 1 10 0 3"/>',
        )
        tris = read(self.path).plates[0].triangles[1]
        self.assertEqual(tris.reshape(-1, 3).min(0).tolist(), [10, 0, 3])
        self.assertEqual(tris.reshape(-1, 3).max(0).tolist(), [15, 5, 7])

    def test_plates_blockers_and_unprintable_objects(self):
        block = cube(0, 0, 0, 5, 5, 2)
        inst = '<model_instance><metadata key="object_id" value="{}"/></model_instance>'
        self.write(
            "".join(mesh_xml(i, block) for i in (1, 2, 3, 4)),
            '<item objectid="1"/><item objectid="2"/><item objectid="3"/>'
            '<item objectid="4" printable="0"/>',
            part(1, 1) + part(2, 2) + part(3, 2, "support_blocker") + part(4, 2)
            + f"<plate>{inst.format(1)}{inst.format(3)}</plate><plate>{inst.format(2)}</plate>",
            SETTINGS,
        )
        plates = analyse(self.path)["plates"]
        self.assertEqual([p["filaments"] for p in plates], [[1], [2]])
        self.assertEqual([p["swaps"] for p in plates], [0, 0])

    def test_no_slicer_settings(self):
        self.write(mesh_xml(1, cube(0, 0, 0, 5, 5, 2)), '<item objectid="1"/>')
        self.assertFalse(analyse(self.path)["has_flush_table"])

    def test_bad_files(self):
        self.path.write_text("not a zip")
        with self.assertRaises(ProjectError):
            read(self.path)
        self.write("", "")
        with self.assertRaises(ProjectError):
            read(self.path)

    def test_command_line(self):
        self.write(
            mesh_xml(1, cube(0, 0, 0, 5, 5, 2)) + mesh_xml(2, cube(9, 0, 0, 14, 5, 2)),
            '<item objectid="1"/><item objectid="2"/>',
            part(1, 1) + part(2, 2),
            SETTINGS,
        )

        def run(*args):
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                return main([str(self.path), *args]), out.getvalue()

        code, text = run()
        self.assertEqual(code, 0)
        self.assertIn("Swaps:         10", text)
        self.assertEqual(json.loads(run("--json")[1])[0]["plates"][0]["swaps"], 10)
        self.assertEqual(run("--max-swaps", "5")[0], 1)
        self.assertEqual(run("--layer-height", "0.4", "--max-swaps", "5")[0], 1)
        self.path.write_text("broken")
        self.assertEqual(run()[0], 2)


class OrderTests(unittest.TestCase):
    def test_three_filaments_keep_the_last_one_loaded(self):
        tris = {i: cube(i * 9, 0, 0, i * 9 + 5, 5, 1)[FACES] for i in (1, 2, 3)}
        r = estimate(tris, Settings())
        self.assertEqual((r.layers, r.swaps), (5, 10))


if __name__ == "__main__":
    unittest.main()
