# Gradient Tool

A browser tool for applying heat-map style chromatic gradients to type and images —
the kind where colour blooms outward from a letterform in banded contours, like a
thermal or topographic map.

The gradient is **opt-in and local**: it appears only where you draw a region or
spray a brush, so you can apply it to one word, one letter, or one corner of an
image rather than uniformly across the artwork.

![Type with a chromatic contour gradient applied to one word](docs/screenshot.webp)

## How it works

The renderer is a WebGL2 signed-distance-field pipeline. Each frame:

1. **Seed** — the source silhouette's alpha edge is located to sub-pixel accuracy.
2. **Jump flood** — a log-step JFA propagates nearest-edge coordinates across the frame.
3. **Resolve** — that becomes a signed distance field (negative inside, positive outside).
4. **Draw** — the signed distance indexes a 1D colour LUT, `t = clamp(0.5 + sd/(2·band), 0, 1)`.

The single architectural rule, from [REBUILD.md](REBUILD.md): **distort the shape, then
build the field, then apply the ramp.** The field is never blurred and the ramp is never
jittered — every soft or melted edge comes from deforming the silhouette *before* the
distance field is built. Blurring the field instead produces the muddy, smeared look this
tool exists to avoid.

Because the ramp is indexed by distance, its cross-section is palindromic: the near-black
core is `LUT(0)`, and the colour arcs outward symmetrically on both sides of the contour.

## Controls

| Panel | What it does |
|---|---|
| **Source** | Text content, variable-font weight/width, `Round`, `Tracking`, `Leading`. Rendered via SVG so `font-variation-settings` is actually reachable. |
| **Gradient** | Nine colour ramps — `Speed`, `96%`, `Red-Yellow`, `Yellow-Green`, `Green-Blue`, `Blue-Purple`, `Red-Pink`, `Red-Purple`, `Pink-Purple`. |
| **Effect** | `Intensity` (band width), `Lightness`, `Melt`, `Grain`, `Bloom`. |
| **Regions** | Draw shape regions or spray with the brush (`Size`, `Flow`, `Edge`). Up to 6 regions, combined with `max()`. Includes *clear canvas*. |
| **Image mask** | Use a photo as the source instead of text, keyed by alpha or luminance. |
| **Output** | Frame size, background, export. |

Two controls are worth explaining:

**Intensity** sets the width of the distance band the ramp is spread across. Narrow bands
give a tight rim; wide bands flood the letterform.

**Lightness** produces a lighter application. It works mostly by *coverage* rather than
opacity — the ramp reaches its core sooner inside the contour and the outer bleed thins
fastest, so less area is covered at full pigment. Only a small global alpha term carries
literal transparency. This is deliberate: diluting the colour instead reads as grey and
washed out. The top third of the slider is a genuine wash, so most use lives below it.

## Running it

```bash
npm install
npm run dev
```

Then open the printed localhost URL. Requires a browser with WebGL2 and the
`EXT_color_buffer_float` extension (all current desktop browsers).

```bash
npm run check
```

runs typecheck, tests, and a production build.

### Regenerating the display font

`public/fonts/GSF-display.woff2` is a subset instance of the variable font in
`Font files/`. To rebuild it you need Python with `fonttools`:

```bash
npm run font
```

## Project layout

```
src/gl/engine.ts      WebGL2 SDF pipeline — seed, JFA, resolve, draw, bloom
src/data/gradients.ts colour ramps and LUT construction
src/data/spray.ts     brush deposition and the mask atlas
src/data/curve.ts     monotone-cubic falloff
src/text/render.ts    SVG variable-font text rasterisation
src/image/render.ts   photo base + mask extraction
src/ui/               panels, gizmos, curve editor
tests/                render math
```

## Notes on the spec

[REBUILD.md](REBUILD.md) is the authoritative document. It records the measured
ground truths the renderer must reproduce, the acceptance tests for each phase, and
an implementation log of the bugs found along the way — including several that were
only caught by measuring pixels rather than by looking. If you change the renderer,
read §2.3 first; it is where the "light is coverage, not opacity" finding lives, and
most of the ways this effect goes wrong are violations of it.

[PLAN.md](PLAN.md) describes the earlier Canvas2D renderer and is superseded.

The visual reference material those measurements were taken from is third-party imagery
and is not included here. REBUILD.md quotes every measured number in full, so nothing in
the spec depends on having it.

## Licence

Code is MIT — see [LICENSE](LICENSE).

The variable font in `Font files/Google_Sans_Flex/` is licensed separately under the
SIL Open Font License; its `OFL.txt` travels with it.
