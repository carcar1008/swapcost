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

It's an estimate, and **it hasn't been compared with sliced results yet**. If
you do that, please [open an issue](https://github.com/carcar1008/swapcost/issues)
with both numbers.

It doesn't count:

- supports and prime towers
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
