# PDF fonts

Static TrueType copies of the site's brand fonts, made for the PDF engine (Forme), which cannot read the `woff2` files in `public/fonts/`.

| File | Made from | Licence |
|---|---|---|
| `outfit-400.ttf`, `outfit-600.ttf`, `outfit-700.ttf` | `public/fonts/outfit-latin.woff2` (variable), instanced at those weights with fontTools | SIL Open Font License 1.1. Copyright 2021 The Outfit Project Authors (https://github.com/Outfitio/Outfit-Fonts) |
| `instrument-serif-regular.ttf`, `instrument-serif-italic.ttf` | `public/fonts/instrument-serif-latin.woff2` and `instrument-serif-italic-latin.woff2`, decompressed with fontTools | SIL Open Font License 1.1 (Instrument Serif, Instrument) |

The OFL allows embedding in documents. Licence text: https://openfontlicense.org

To rebuild, run this from the repo root:

```python
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
for w in (400, 600, 700):
    f = TTFont('public/fonts/outfit-latin.woff2'); f.flavor = None
    instancer.instantiateVariableFont(f, {'wght': w}).save(f'assets/fonts/pdf/outfit-{w}.ttf')
```
