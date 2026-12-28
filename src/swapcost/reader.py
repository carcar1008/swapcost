"""Read the parts, filaments and settings out of a 3MF project."""

from __future__ import annotations

import json
import posixpath
import zipfile
from dataclasses import dataclass, field
from xml.etree import ElementTree as ET

import numpy as np

from .paint import leaves

PAINT_ATTRS = ("paint_color", "mmu_segmentation")
IDENTITY = np.array([[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]], float)


class ProjectError(Exception):
    """The file can't be read as a 3MF project."""


@dataclass
class Settings:
    layer_height: float = 0.2
    first_layer: float = 0.2
    colours: list[str] = field(default_factory=list)
    density: list[float] = field(default_factory=list)
    flush: np.ndarray | None = None  # mm3, row = from, column = to
    multiplier: float = 1.0
    seconds_per_swap: float | None = None
    found: bool = False


@dataclass
class Plate:
    name: str
    # filament number (from 1) -> triangles, shape (n, 3, 3), in plate coordinates
    triangles: dict[int, np.ndarray]


@dataclass
class Project:
    settings: Settings
    plates: list[Plate]


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _attr(el, name: str):
    for key, value in el.attrib.items():
        if _local(key) == name:
            return value
    return None


def _matrix(text: str | None) -> np.ndarray:
    return np.array(text.split(), float).reshape(4, 3) if text else IDENTITY


def _apply(m: np.ndarray, v: np.ndarray) -> np.ndarray:
    return v @ m[:3] + m[3]


def _compose(first: np.ndarray, then: np.ndarray) -> np.ndarray:
    return np.vstack([first[:3] @ then[:3], first[3] @ then[:3] + then[3]])


class _Models:
    """Loads model files from the archive once each."""

    def __init__(self, archive: zipfile.ZipFile):
        self.archive = archive
        self.cache: dict[str, dict] = {}
        self.items: dict[str, list] = {}

    def load(self, path: str) -> dict:
        path = posixpath.normpath(path.lstrip("/"))
        if path in self.cache:
            return self.cache[path]
        objects: dict[str, dict] = {}
        items = []
        verts: list = []
        faces: list = []
        paint: dict[int, str] = {}
        comps: list = []
        try:
            stream = self.archive.open(path)
        except KeyError as err:
            raise ProjectError(f"the project refers to a missing file: {path}") from err
        with stream:
            for _, el in ET.iterparse(stream):
                tag = _local(el.tag)
                if tag == "vertex":
                    verts.append((float(el.get("x")), float(el.get("y")), float(el.get("z"))))
                elif tag == "triangle":
                    for name in PAINT_ATTRS:
                        code = _attr(el, name)
                        if code:
                            paint[len(faces)] = code
                            break
                    faces.append((int(el.get("v1")), int(el.get("v2")), int(el.get("v3"))))
                elif tag == "component":
                    comps.append(
                        (_attr(el, "path") or path, el.get("objectid"), _matrix(el.get("transform")))
                    )
                elif tag == "object":
                    objects[el.get("id")] = {
                        "v": np.array(verts, float).reshape(-1, 3),
                        "f": np.array(faces, int).reshape(-1, 3),
                        "paint": paint,
                        "components": comps,
                    }
                    verts, faces, paint, comps = [], [], {}, []
                elif tag == "item":
                    items.append(
                        (el.get("objectid"), _matrix(el.get("transform")), el.get("printable") != "0")
                    )
                if tag in ("vertex", "triangle", "vertices", "triangles", "component", "object"):
                    el.clear()  # keeps memory down on big models
        self.cache[path], self.items[path] = objects, items
        return objects

    def meshes(self, path: str, oid: str, m: np.ndarray, depth: int = 0):
        """Yield ``(object id, triangles, paint)`` for an object and its components."""
        if depth > 20:
            raise ProjectError("the project's components refer to each other in a loop")
        obj = self.load(path).get(oid)
        if obj is None:
            raise ProjectError(f"object {oid} is missing from {path}")
        if len(obj["f"]):
            yield oid, _apply(m, obj["v"])[obj["f"]], obj["paint"]
        for sub, sid, cm in obj["components"]:
            yield from self.meshes(sub, sid, _compose(cm, m), depth + 1)


def _root_model(archive: zipfile.ZipFile) -> str:
    try:
        for rel in ET.fromstring(archive.read("_rels/.rels")):
            if rel.get("Type", "").endswith("/3dmodel"):
                return rel.get("Target").lstrip("/")
    except (KeyError, ET.ParseError):
        pass
    return "3D/3dmodel.model"


def _first(value, default=None):
    if isinstance(value, list):
        value = value[0] if value else None
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _settings(archive: zipfile.ZipFile) -> Settings:
    try:
        raw = json.loads(archive.read("Metadata/project_settings.config"))
    except (KeyError, ValueError):
        return Settings()
    s = Settings(found=True)
    s.layer_height = _first(raw.get("layer_height"), 0.2) or 0.2
    s.first_layer = _first(raw.get("initial_layer_print_height"), s.layer_height) or s.layer_height
    s.colours = list(raw.get("filament_colour") or [])
    s.density = [_first(x, 1.24) for x in raw.get("filament_density") or []]
    s.multiplier = _first(raw.get("flush_multiplier"), 1.0)
    values = raw.get("flush_volumes_matrix") or []
    n = round(len(values) ** 0.5)
    # Dual-nozzle printers store one matrix per nozzle; those aren't square here.
    if n and n * n == len(values):
        s.flush = np.array(values, float).reshape(n, n)
    seconds = _first(raw.get("creality_flush_time"))
    s.seconds_per_swap = seconds if seconds else None
    return s


def _model_settings(archive: zipfile.ZipFile):
    """Return part filaments, parts to skip, and which plate each object is on."""
    filament: dict[tuple[str, str | None], int] = {}
    skip: set[tuple[str, str]] = set()
    plates: list[tuple[str, set[str]]] = []
    try:
        root = ET.fromstring(archive.read("Metadata/model_settings.config"))
    except (KeyError, ET.ParseError):
        return filament, skip, plates

    def meta(el, key):
        for m in el.findall("metadata"):
            if m.get("key") == key:
                return m.get("value")
        return None

    for obj in root.findall("object"):
        oid = obj.get("id")
        ext = meta(obj, "extruder")
        if ext and ext.isdigit():
            filament[oid, None] = int(ext)
        for part in obj.findall("part"):
            pid = part.get("id")
            if part.get("subtype", "normal_part") != "normal_part":
                skip.add((oid, pid))
            ext = meta(part, "extruder")
            if ext and ext.isdigit() and int(ext) > 0:
                filament[oid, pid] = int(ext)
    for i, plate in enumerate(root.findall("plate"), 1):
        ids = {meta(inst, "object_id") for inst in plate.findall("model_instance")}
        plates.append((meta(plate, "plater_name") or f"Plate {i}", ids))
    return filament, skip, plates


def _by_filament(tris: np.ndarray, paint: dict[int, str], default: int):
    """Split one mesh into triangles per filament."""
    plain = np.ones(len(tris), bool)
    pieces: dict[int, list[np.ndarray]] = {}
    whole: dict[int, list[int]] = {}
    for i, code in paint.items():
        plain[i] = False
        if len(code) == 1 and not int(code, 16) & 3:
            whole.setdefault((int(code, 16) >> 2) or default, []).append(i)
            continue
        for colour, t in leaves(code, tris[i]):
            pieces.setdefault(colour or default, []).append(t[None])
    if plain.any():
        pieces.setdefault(default, []).append(tris[plain])
    for colour, index in whole.items():
        pieces.setdefault(colour, []).append(tris[index])
    return {k: np.concatenate(v) for k, v in pieces.items()}


def read(path) -> Project:
    """Read a 3MF project."""
    try:
        archive = zipfile.ZipFile(path)
    except (OSError, zipfile.BadZipFile) as err:
        raise ProjectError(f"can't open {path} as a 3MF file: {err}") from err
    with archive:
        settings = _settings(archive)
        filament, skip, plates = _model_settings(archive)
        models = _Models(archive)
        root = _root_model(archive)
        try:
            models.load(root)
            groups: dict[int, dict[int, list[np.ndarray]]] = {}
            for oid, m, printable in models.items[posixpath.normpath(root)]:
                if not printable:
                    continue
                plate = next((i for i, (_, ids) in enumerate(plates) if oid in ids), 0)
                for pid, tris, paint in models.meshes(root, oid, m):
                    if (oid, pid) in skip:
                        continue
                    default = filament.get((oid, pid)) or filament.get((oid, None)) or 1
                    for colour, t in _by_filament(tris, paint, default).items():
                        groups.setdefault(plate, {}).setdefault(colour, []).append(t)
        except (ET.ParseError, ValueError, TypeError, IndexError) as err:
            raise ProjectError(f"the model data in {path} is damaged: {err}") from err
    if not groups:
        raise ProjectError(f"there is nothing to print in {path}")
    names = [name for name, _ in plates] or ["Plate 1"]
    return Project(
        settings,
        [
            Plate(names[i], {c: np.concatenate(t) for c, t in sorted(g.items())})
            for i, g in sorted(groups.items())
        ],
    )
