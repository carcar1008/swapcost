"""Command line for swapcost."""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict

from . import __version__
from .estimate import DEFAULT_FLUSH, estimate, orientations, separate_savings
from .reader import ProjectError, read


def _time(seconds: float) -> str:
    minutes = round(seconds / 60)
    return f"{minutes // 60} h {minutes % 60:02d} min" if minutes >= 60 else f"{minutes} min"


def _label(settings, number: int) -> str:
    colour = settings.colours[number - 1] if number <= len(settings.colours) else ""
    return f"filament {number}" + (f" ({colour})" if colour else "")


def analyse(path, layer_height=None, seconds=None) -> dict:
    """Analyse a project and return plain data."""
    project = read(path)
    s = project.settings
    if layer_height:
        s.layer_height = layer_height
    out = {
        "file": str(path),
        "layer_height": s.layer_height,
        "has_flush_table": s.flush is not None,
        "plates": [],
    }
    for plate in project.plates:
        now = estimate(plate.triangles, s, seconds)
        entry = {"name": plate.name, **asdict(now)}
        entry["filament_labels"] = {c: _label(s, c) for c in now.filaments}
        entry["saved_if_separate"] = separate_savings(plate.triangles, s, seconds)
        entry["orientations"] = (
            {k: asdict(v) for k, v in orientations(plate.triangles, s, seconds).items()}
            if now.swaps
            else {}
        )
        out["plates"].append(entry)
    return out


def report(data: dict) -> str:
    """Turn the analysis into text."""
    lines = [data["file"]]
    for p in data["plates"]:
        lines += ["", f"{p['name']}: {p['layers']} layers, {len(p['filaments'])} filament(s)"]
        if not p["swaps"]:
            lines.append("  No filament swaps. Nothing to save here.")
            continue
        lines += [
            f"  Swaps:         {p['swaps']} ({p['mixed_layers']} layers use more than one filament)",
            f"  Flushed:       about {p['grams']:.0f} g ({p['volume'] / 1000:.0f} cm3)",
            f"  Time swapping: about {_time(p['seconds'])}",
        ]
        tips = []
        ranked = sorted(p["saved_if_separate"].items(), key=lambda x: -x[1])
        if len(ranked) == 2:  # splitting off either one gives the same result
            ranked = ranked[:1]
        for c, saved in ranked:
            if saved >= 5:
                tips.append(
                    f"Print the {p['filament_labels'][c]} areas as separate parts: "
                    f"{saved} fewer swaps"
                )
        name, best = min(p["orientations"].items(), key=lambda x: x[1]["swaps"])
        if best["swaps"] < p["swaps"] * 0.8 and p["swaps"] - best["swaps"] >= 5:
            tips.append(
                f"Lay the model {name}: {best['swaps']} swaps instead of {p['swaps']} "
                "(check supports and looks first)"
            )
        if tips:
            lines += ["  Ways to cut it:"] + [f"    - {t}" for t in tips]
    if not data["has_flush_table"] and any(p["swaps"] for p in data["plates"]):
        lines += ["", f"No flush table in this file, so {DEFAULT_FLUSH:.0f} mm3 per swap was assumed."]
    return "\n".join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        prog="swapcost",
        description="See what filament swaps will cost in a multicolor 3MF before you slice it.",
    )
    parser.add_argument("files", nargs="+", metavar="FILE.3mf")
    parser.add_argument("--layer-height", type=float, metavar="MM", help="try another layer height")
    parser.add_argument("--seconds", type=float, metavar="S", help="time one swap takes on your printer")
    parser.add_argument("--json", action="store_true", help="print the results as JSON")
    parser.add_argument(
        "--max-swaps", type=int, metavar="N", help="exit with code 1 if a plate needs more swaps"
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    args = parser.parse_args(argv)
    for name in ("layer_height", "seconds"):
        value = getattr(args, name)
        if value is not None and value <= 0:
            parser.error(f"--{name.replace('_', '-')} must be more than 0")

    results, failed = [], False
    for path in args.files:
        try:
            results.append(analyse(path, args.layer_height, args.seconds))
        except ProjectError as err:
            print(f"swapcost: {err}", file=sys.stderr)
            failed = True
    if args.json:
        print(json.dumps(results, indent=2))
    else:
        print("\n\n".join(report(r) for r in results))
    if failed:
        return 2
    if args.max_swaps is not None:
        return int(any(p["swaps"] > args.max_swaps for r in results for p in r["plates"]))
    return 0
