"""Work out how many filament swaps a plate needs and what they waste."""

from __future__ import annotations

from dataclasses import dataclass
from itertools import permutations

import numpy as np

from .reader import Settings

DEFAULT_FLUSH = 280.0  # mm3, used when the project has no flush table
DEFAULT_SECONDS = 90.0
EPS = 1e-6

# name -> axis that points up, and its direction
ORIENTATIONS = {
    "upside down": (2, -1),
    "on its left side": (0, 1),
    "on its right side": (0, -1),
    "standing on its front": (1, 1),
    "standing on its back": (1, -1),
}


@dataclass
class Result:
    layers: int
    mixed_layers: int
    swaps: int
    volume: float  # mm3
    grams: float
    seconds: float
    filaments: list[int]


def layer_use(triangles: dict[int, np.ndarray], first: float, height: float, axis=2, sign=1):
    """Return ``(filaments, table)`` where table[layer, i] says if a filament is used."""
    filaments = sorted(triangles)
    span = {c: triangles[c][:, :, axis] * sign for c in filaments}
    floor = min(z.min() for z in span.values())
    top = max(z.max() for z in span.values()) - floor
    count = 1 + max(0, int(np.ceil((top - first) / height - EPS)))
    table = np.zeros((count, len(filaments)), bool)
    for i, c in enumerate(filaments):
        lo, hi = span[c].min(1) - floor, span[c].max(1) - floor
        a = np.clip(np.floor((lo - first) / height + EPS) + 1, 0, count - 1).astype(int)
        b = np.clip(np.ceil((hi - first) / height - EPS), 0, count - 1).astype(int)
        # A flat face on a layer boundary belongs to the layer below it.
        a = np.minimum(a, b)
        steps = np.zeros(count + 1, int)
        np.add.at(steps, a, 1)
        np.add.at(steps, b + 1, -1)
        table[:, i] = np.cumsum(steps[:-1]) > 0
    return filaments, table


def _flush(settings: Settings, a: int, b: int) -> float:
    m = settings.flush
    if m is not None and a <= len(m) and b <= len(m):
        return float(m[a - 1, b - 1]) * settings.multiplier
    return DEFAULT_FLUSH


def cheapest_order(filaments: list[int], table: np.ndarray, cost) -> tuple[int, float, float]:
    """Pick the filament order per layer that flushes least.

    Returns the number of swaps, the flushed volume, and the flushed weight
    factor (volume times the density of the filament being flushed in).
    ``cost(a, b)`` returns ``(volume, weight)`` for swapping from a to b.
    """
    state: dict[int | None, tuple[float, int, float]] = {None: (0.0, 0, 0.0)}
    previous, steps = None, {}
    for row in table:
        used = tuple(f for f, on in zip(filaments, row) if on)
        if not used:
            continue
        if used != previous:
            steps = _paths(used, cost)
            previous = used
        new: dict[int | None, tuple[float, int, float]] = {}
        for last, (vol, swaps, weight) in state.items():
            for (start, end), (v, w) in steps.items():
                extra = (0.0, 0.0) if last in (None, start) else cost(last, start)
                option = (
                    vol + v + extra[0],
                    swaps + len(used) - 1 + (last not in (None, start)),
                    weight + w + extra[1],
                )
                if end not in new or option < new[end]:
                    new[end] = option
        state = new
    vol, swaps, weight = min(state.values())
    return swaps, vol, weight


def _paths(used: tuple[int, ...], cost):
    """Cheapest way through a layer for every pair of first and last filament."""
    if len(used) > 7:  # too many orders to try them all: go in number order
        orders = [used[i:] + used[:i] for i in range(len(used))]
    else:
        orders = permutations(used)
    best: dict[tuple[int, int], tuple[float, float]] = {}
    for order in orders:
        legs = [cost(a, b) for a, b in zip(order, order[1:])]
        total = (sum(x[0] for x in legs), sum(x[1] for x in legs))
        key = (order[0], order[-1])
        if key not in best or total < best[key]:
            best[key] = total
    return best


def estimate(triangles, settings: Settings, seconds=None, axis=2, sign=1) -> Result:
    """Estimate the swaps for one plate in one orientation."""
    filaments, table = layer_use(
        triangles, settings.first_layer, settings.layer_height, axis, sign
    )

    def cost(a, b):
        volume = _flush(settings, a, b)
        density = settings.density[b - 1] if b <= len(settings.density) else 1.24
        return volume, volume * density / 1000

    swaps, volume, grams = cheapest_order(filaments, table, cost)
    per_swap = seconds or settings.seconds_per_swap or DEFAULT_SECONDS
    return Result(
        layers=len(table),
        mixed_layers=int((table.sum(1) > 1).sum()),
        swaps=swaps,
        volume=volume,
        grams=grams,
        seconds=swaps * per_swap,
        filaments=filaments,
    )


def separate_savings(triangles, settings: Settings, seconds=None) -> dict[int, int]:
    """Swaps avoided by printing each filament's areas as a separate part."""
    base = estimate(triangles, settings, seconds).swaps
    if len(triangles) < 2 or not base:
        return {}
    return {
        c: base - estimate({k: v for k, v in triangles.items() if k != c}, settings, seconds).swaps
        for c in triangles
    }


def orientations(triangles, settings: Settings, seconds=None) -> dict[str, Result]:
    """Estimate the swaps for the five other ways to lay the plate's model."""
    return {
        name: estimate(triangles, settings, seconds, axis, sign)
        for name, (axis, sign) in ORIENTATIONS.items()
    }
