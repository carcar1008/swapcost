"""Decode the colour painting that slicers store on 3MF triangles.

PrusaSlicer, Bambu Studio, OrcaSlicer and Creality Print store painting as a
hex string per triangle. The string is read from its last character. Each
character ("nibble") is a node in a tree:

* low two bits: how many sides are split (0 means this is a leaf)
* high two bits: for a leaf, the filament number; for a split, the special side

A leaf value of 3 means the number continues in the next character.
Filament 0 means "not painted, use the part's own filament".
"""

from __future__ import annotations

import numpy as np


def leaves(code: str, tri: np.ndarray) -> list[tuple[int, np.ndarray]]:
    """Return ``(filament, triangle)`` for every painted or unpainted piece."""
    digits = [int(c, 16) for c in reversed(code)]
    out: list[tuple[int, np.ndarray]] = []
    pos = 0

    def take() -> int:
        nonlocal pos
        if pos >= len(digits):
            raise ValueError(f"paint code {code!r} ends too early")
        pos += 1
        return digits[pos - 1]

    def walk(t: np.ndarray) -> None:
        nib = take()
        sides, high = nib & 3, nib >> 2
        if sides == 0:
            out.append((take() + 3 if high == 3 else high, t))
            return
        for child in reversed(_split(t, sides, high)):
            walk(child)

    walk(np.asarray(tri, float))
    return out


def _split(t: np.ndarray, sides: int, special: int) -> list[np.ndarray]:
    a, b, c = (t[(special + i) % 3] for i in range(3))
    if sides == 1:
        m = (b + c) / 2
        return [np.array(x) for x in ((a, b, m), (m, c, a))]
    if sides == 2:
        ab, ac = (a + b) / 2, (a + c) / 2
        return [np.array(x) for x in ((a, ab, ac), (ab, b, ac), (b, c, ac))]
    ab, bc, ca = (a + b) / 2, (b + c) / 2, (c + a) / 2
    return [np.array(x) for x in ((a, ab, ca), (ab, b, bc), (bc, c, ca), (ab, bc, ca))]
