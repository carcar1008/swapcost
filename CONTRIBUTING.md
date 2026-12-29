# Contributing

The most useful help is a real comparison: run swapcost on a project, slice the
same project, and open an "estimate is off" issue with both numbers.

To work on the code:

```
git clone https://github.com/carcar1008/swapcost
cd swapcost
python -m pip install -e .
python -m unittest discover -s tests
```

The website is in `docs/`. It has no build step, and it must stay free of cookies,
trackers and anything loaded from other sites. Its answers have to match the
Python package, which `tests/test_web.py` checks if Node.js 24 is installed.
To try it, run `python -m http.server -d docs` and open http://localhost:8000.

Please add a test with any fix. Tests build small 3MF files themselves, so don't
commit other people's models.

Good places to start:

- Compare estimates with sliced files from Bambu Studio, OrcaSlicer, Creality Print or PrusaSlicer
- Count the solid layers under painted flat faces
- Read flush tables from dual-nozzle printers
- Include supports that use a different filament
