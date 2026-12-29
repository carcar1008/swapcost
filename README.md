# swapcost

See what filament swaps will cost in a multicolor 3MF **before you slice it**.

Every time a multicolor printer changes filament, it flushes some out as waste
and takes a minute or two. swapcost reads your project, counts the swaps, and
tells you what to change to need fewer.

```
$ swapcost painted_truck.3mf
painted_truck.3mf

Plate 1: 472 layers, 2 filament(s)
  Swaps:         147 (147 layers use more than one filament)
  Flushed:       about 120 g (96 cm3)
  Time swapping: about 4 h 52 min
  Ways to cut it:
    - Print the filament 1 (#000000) areas as separate parts: 147 fewer swaps
```

**Try it in your browser: https://carcar1008.github.io/swapcost/**
Your file stays on your computer.

## Install

Needs Python 3.10 or newer.

```
pip install git+https://github.com/carcar1008/swapcost
```

## Use

```
swapcost model.3mf                      # one project, every plate
swapcost *.3mf                          # several (macOS and Linux shells)
swapcost model.3mf --layer-height 0.28  # try thicker layers
swapcost model.3mf --seconds 100        # time one swap takes on your printer
swapcost model.3mf --json               # for scripts
swapcost model.3mf --max-swaps 50       # exit code 1 if a plate needs more
```

## What it reads

- Filaments set per object or part, and colors painted on with the brush
- Layer height, flush volumes, flush multiplier and filament density saved in the project
- Plates, skipping objects marked as not printable

It's made for 3MF **projects** in the Bambu Studio family of formats (Bambu
Studio, OrcaSlicer, Creality Print). So far it has been tried on Creality K2 Pro
projects. PrusaSlicer painting is read too, but its filament and flush settings
are not.

## How close is it?

Here is a painted pickup truck (2 filaments, 472 layers) next to the real slice
from Creality Print 7.3 for a K2 Pro:

| | swapcost | Creality Print |
|---|---|---|
| Swaps | 147 | 145 |
| Flushed filament | 96 cm³ | 95 cm³ |
| Time swapping | 4 h 52 min | 4 h 48 min |

A simpler print with one swap matched too. That's **only two projects, one slicer
and one printer**, so expect surprises elsewhere. The real flush and time numbers
were worked out from the sliced G-code, not measured on a printer. If you compare
one of your own, please
[open an issue](https://github.com/carcar1008/swapcost/issues) with both numbers.

It doesn't count:

- supports, and the prime tower (about 9 cm³ more on that truck)
- solid layers under painted flat faces, so painted tops and bottoms come out low
- filament saved by flushing into infill or objects
- the first filament load

It picks the filament order that flushes least. Your slicer may choose another.
If the project has no flush table, it assumes 280 mm³ per swap, and if it has no
swap time, 90 seconds.

## Help out

See [CONTRIBUTING.md](CONTRIBUTING.md). Comparisons with real slices help most.

## License

[MIT](LICENSE)
