# REBUILD.md — Implementation plan for the gradient tool

> **STATUS: IMPLEMENTED.** All seven phases built and each acceptance test passed with measurements
> recorded below. `src/gl/engine.ts` is the WebGL2 signed-distance engine described in §4; the
> Canvas2D halation compositor is gone. See "Implementation record" at the end of this file.

**This is the authoritative spec for the next implementation pass, and the only surviving record
of the project's measured ground truths.** The validated renderer was deleted from disk, and the
original build log (the old `PLAN.md`) was overwritten by a later rewrite — this folder is not a
git repo, so neither is recoverable. The current `PLAN.md` describes the deprecated Canvas2D
"halation" renderer; treat it as documentation of what is being replaced, nothing more. Where the
two disagree, this file wins.

Decisions below were made by the owner on 2026-07-31 and are not open:

1. **Renderer:** crisp signed-distance core, with a soft optical bloom available as one
   *finishing* effect — not as the renderer itself.
2. **Control surface (v1):** middle-weight — draw/spray regions for placement, **one shared
   falloff curve**, deposition-based spray. No per-region curves, no warp mesh in v1.
3. **Spray mapping:** airbrush deposition — light passes lay faint colour that deepens with
   build-up, and building density progressively reveals the ramp toward its core.

---

## 1. Current state of the repo (accurate as of this writing)

`src/gl/engine.ts` is **not** the validated engine. A later session replaced the WebGL
signed-distance renderer with a Canvas2D "halation compositor": three hard-coded coloured blooms
(`#fc413d`, `#fec700`, `#3186ff`) made by blurring dilated copies of the text mask, three presets,
a placement point, and diagnostic modes. It typechecks and runs, but:

- it cannot express the references' measured band structure (see §2) — gaussian halos are not
  distance bands;
- the gradient system (9 measured ramps) is unreachable — colour is hard-coded;
- regions, spray, curves, and history are orphaned (present in the repo, called by nothing);
- it allocates ~8 full-res canvases per frame with CPU blurs — it will not stay interactive.

Two genuinely useful things came from that rewrite — **keep both**:
- `src/image/render.ts` — image loading + luminance/alpha mask extraction (start of image mode);
- `src/data/deposition.ts` — `depositAlpha(a) = 1 − e^(−2.2a)`, the correct airbrush transfer,
  already wired into `src/data/spray.ts`.

### File-by-file verdict

| File | Verdict |
|---|---|
| `src/gl/engine.ts` | **Replace entirely** with the engine in §4. Salvage nothing but the idea of an optional bloom pass (§6.3). |
| `src/text/render.ts` | **Keep as is.** SVG-based text rendering with `font-variation-settings`. Do NOT switch to canvas 2D text — canvas cannot reach the variable axes (percentage `font-stretch` rejected, `oblique Ndeg` dropped). This was measured, not assumed. |
| `src/data/gradients.ts` | **Ramp definitions keep; LUT builder RESTORE.** The 9 ramp arcs and brand hexes are intact, but `buildLutData` was rewritten for the halation model (transparent inside, dark "seam" at the edge) and no longer matches §2.1–2.2. Rebuild it exactly per §2.2: core stop `colours[0]×0.18` at t=0 (alpha 1), `colours[0]` at t=0.52, colours evenly to t=0.92, all full alpha, single fade to alpha 0 at t=1 holding the last colour. |
| `src/data/curve.ts` | **Keep.** Monotone-cubic (Fritsch–Carlson) multi-knob curve + LUT baking. v1 binds ONE curve globally (see §5). |
| `src/data/spray.ts` | **Keep** (airbrush grain dabs + deposition + mask atlas with per-tile clipping). |
| `src/data/history.ts` | **Keep.** Undo infrastructure incl. mask snapshots. |
| `src/image/render.ts` | **Keep, extend** in Phase 5. |
| `src/ui/GizmoLayer.tsx` | **Keep, simplify:** regions draw/move/resize/rotate + spray + body-click select + delete. Remove the warp-mesh node layer entirely for v1 (the `Region.mesh` field may stay in the type, unused). |
| `src/ui/CurveEditor.tsx`, `XYPad.tsx`, `Panel.tsx` | **Keep.** |
| `src/App.tsx` | **Rewire** to the new engine params; restore the Gradient chips panel; remove halation presets/diagnostics. |
| `.claude/launch.json` | **Leave as attach-only** (`url`, no command). The preview harness cannot spawn processes under `~/Documents` (macOS EPERM); start vite from a user/agent shell, then attach. |

---

## 2. Ground truths — measured from `Refs/`, the plan must reproduce these

> `Refs/` is local-only and not part of this repository — it holds third-party imagery gathered
> as visual reference. The measurements below were taken from it and are reproduced here in full,
> which is what the implementation is actually checked against.

These numbers came from pixel-sampling the reference files. They are acceptance criteria, not
suggestions.

### 2.1 The effect is ONE mechanism

A dark silhouette coloured by a **single 1D ramp indexed by signed distance to its own contour**.
Cross-section through the D of `Refs/Screenshot…5.05.28` (row y=285) is a palindrome:

```
#E0E3EC → #C45E4E → #D1B350 → #648BDE → #07152F → #648BDE → #D1B350 → #C45E4E → #E0E3EC
   bg        red      yellow     blue      core      blue      yellow     red        bg
```

The near-black fill is not separate — it is `LUT(0)`. Whole effect = one texture fetch:
`t = clamp(0.5 + sd / (2·band), 0, 1); rgba = LUT(t)`. `band` (half-width, px) is the only
spatially varying quantity. It is a **smooth** ramp (measured: 3 direction changes over 120 px —
no banding rings).

### 2.2 Colour model

Brand scale: red `#FC413D`, yellow `#FEC700`, green `#00AF57`, blue `#3186FF`, purple `#4B31E3`,
pink `#FFACC2`. Ramps are **ordered arcs**, inside→out:

- `ref-speed`: [blue, yellow, red]  ·  `ref-96`: [purple, red, yellow]
- plus the 7 documented pairs (red-yellow, yellow-green, green-blue, blue-purple, red-pink,
  red-purple, pink-purple).

LUT construction (already in `gradients.ts`): core = `colours[0] × 0.18` at t=0; `colours[0]` full
strength at t=0.52; last colour at t=0.92; alpha fades to 0 at t=1 **holding the last colour** so
interpolation can't fringe. The warm stops are compressed into the outer ~15% — that asymmetry IS
the falloff character.

### 2.3 "Light and elegant" is coverage, not opacity

Measured on the photo refs: peak saturation 0.64–0.96 but glow coverage only **<0.1%–2.6% of the
frame**. Fully saturated colour over a tiny area. Consequences:
- **Never** add an opacity/"blend" dilution control — it was built once and read as "diluted".
- The band must be **narrower than a letter stroke's half-width** or the ramp fills the letter
  instead of rimming it. `MAX_BAND = 0.075` of frame height; default `bandFrac = 0.018`.

### 2.4 Untouched type stays clean

Where influence ≈ 0: solid dark letterform, **zero** colour (verified 0 stray warm px in 229,500
sampled), edges antialiased over ~2 px. This requires computing the silhouette's own coverage
separately from the ramp: `coverage = clamp(0.5 − sd/1.4, 0, 1)`, then cross-fade to the ramp by
influence (`smoothstep(0, 0.06, infl)` for box regions). Do not floor the band globally — that puts
a hairline fringe on every letter in the frame (a shipped bug, since fixed).

### 2.5 Validation reference

The prior engine, reproducing the `96%` ref (single word, ramp `ref-96`, no regions, band ≈2.2% of
height), sampled outside→in: `#FEC501 → #FC433C → #8D37A5` against the reference's
`#F4CB57 → #DB5541 → #833AA5` — same hue order, brand hexes hit within a few units. **Phase 1 is
done when this test passes again.**

---

## 3. The architectural law (the root cause of the previous regression)

> **Distort the shape. Then build the field. Then apply the ramp. Never distort the field or the
> sampling.**

The previous build cached the SDF for interactivity, which forced every distortion (melt, smear,
warp, grain-jitter) to operate on the *field* or on *where it was sampled*. A blurred distance
field is no longer a distance field: band spacing goes uneven, chroma turns to mush, and the owner
accurately described the output as "the paper is getting wet." The references' melted D still has
a crisp ordered rim because the distortion happened to the **contour** and the ramp was computed
afterwards.

Pipeline order, non-negotiable:

```
1. SILHOUETTE   text raster (SVG/variable-font) or image mask (luminance)
2. SHAPE OPS    melt / distortion applied to the silhouette ALPHA (Canvas2D or GL pass)
3. FIELD        seed → jump-flood → signed distance   (re-run whenever 1–2 change)
4. RAMP         influence-modulated band → one LUT fetch  (re-run on any param)
5. FINISH       grain, optional soft bloom             (screen-space, subtle)
```

The JFA is ~11 passes and costs a few ms at preview resolution (1400 px long edge). Re-running it
when distortion params change is acceptable and was the accepted trade. Cache stage 3 only while
stages 1–2 are unchanged.

---

## 4. The engine to rebuild (WebGL2)

Context: `webgl2`, `{alpha:true, premultipliedAlpha:false, preserveDrawingBuffer:true,
antialias:false}`; requires `EXT_color_buffer_float`. Buffers: seeds `RG32F` ×2 (ping/pong),
distance `R32F`. Fullscreen-triangle vertex shader (`gl_VertexID` trick, no attributes).

**Texture-upload hygiene (previously caused a heisenbug):** always bind uploads to a dedicated
scratch unit (`gl.activeTexture(TEXTURE7)`) — binding on whatever unit is active silently repoints
samplers.

### 4.1 Seed pass (sub-pixel boundary)

For each pixel: boundary if any 4-neighbour crosses alpha 0.5 relative to self. Refine along the
alpha gradient so antialiased glyph edges don't stair-step:

```glsl
vec2 g = vec2(r - l, u - d) * 0.5;      // neighbour alphas
float gm = length(g);
vec2 seed = (gm > 1e-4) ? p + (g/gm) * ((0.5 - a)/gm) : p;
// non-boundary pixels write (-1,-1)
```

### 4.2 Jump flood

Standard JFA: steps from `2^ceil(log2(max(w,h)))−1` halving to 1; each pass samples the 3×3
neighbourhood at ±step, keeps the nearest valid seed (compare squared distance; skip seeds with
x<0 and taps outside the viewport).

### 4.3 Resolve

`dist = (seed.x < 0) ? FAR : min(distance(p, seed), FAR)` with `FAR = max(w,h)` (clamped so any
later blur of the *silhouette* isn't poisoned by sentinels); sign negative where source alpha ≥ 0.5.

### 4.4 Draw pass

Influence field (regions combine with `max`):

- **Box region** (rounded box; a circle is the special case hx==hy, round=1):
  centre `a.xy` (uv), half-extents `a.zw` (fractions of frame *height*; multiply local x by
  aspect), corner-radius fraction, rotation. `e = clamp(−sdRoundBox(q, a.zw, r·inradius) /
  inradius, 0, 1)`, then through the shared falloff-curve LUT.
  Dragging a region centre off-frame with a large radius flattens it into a directional ramp —
  this is how one gizmo covers both radial and linear reference layouts. Preserve it.
- **Spray region:** influence read from the mask atlas (one tile per region, `MASK_TILE = 384`,
  tiles clipped at composite time AND sample-clamped ~1.5 px inside the tile in-shader — both are
  required, or masks leak into neighbouring regions as floating blobs).

Colour:

```glsl
float sd   = texture(uSd, uv).r;
float cov  = clamp(0.5 - sd / 1.4, 0.0, 1.0);
vec4 solid = vec4(LUT(0.0).rgb, cov);
float band = max(uBandMax * infl, 1.0);            // never < 1 px while active
float t    = clamp(0.5 + sd / (2.0 * band), 0.0, 1.0);
```

- Box regions: `c = mix(solid, LUT(t), smoothstep(0.0, 0.06, infl))`.
- **Spray regions (deposition mapping — decision #3):** let `s` = sprayed density (the mask is
  already deposition-shaped by `depositAlpha` at dab time). No gate. Build-up reveals the ramp
  progressively toward the core, and strength scales with density:

  ```glsl
  float tSpray = mix(1.0, t, s);        // faint pass shows only the outer warm haze
  vec4 col     = texture(uLut, vec2(tSpray, 0.5));
  col.a       *= s;                     // tonal build-up
  c = mix(solid, col, s);
  ```

  A light pass = faint warm dusting near the contour; repeated passes deepen and cool toward the
  full band. This is the airbrush.

Composite source-over in straight alpha against the background colour (`Ref #E0E3EC`, white,
black, transparent w/ checker).

### 4.5 Melt (Phase 4 — the first shape op, and the template for all others)

Melt is **blur-then-threshold on the silhouette alpha**, before the field:
soften the silhouette raster with a gaussian proportional to `melt·influence`* then re-threshold
around 0.5 (keep a ~1.5 px soft edge for AA). Counters close, corners round, forms swell — and the
ramp stays crisp because the field is rebuilt from the melted contour.

*Influence-weighted shape ops need influence available at silhouette resolution — render the
influence field to a small offscreen target first (it is cheap and low-frequency), sample it in
the melt pass. Where influence is 0 the silhouette must be bit-identical to the input (acceptance
test: untouched letters unchanged, 0 px diff).

---

## 5. UI (v1) — respect the "fewest controls" brief

Panels (collapsible, live badges — `Panel.tsx` exists):

- **Type** — textarea, align L/C/R, weight/width XY pad, slant toggle, Round slider, tracking,
  leading. (All exists.)
- **Gradient** — the 9 ramp chips. (Exists in `gradients.ts`; restore the panel.)
- **Effect** — Intensity (band, default 0.018/max 0.075) · Melt (Phase 4) · Grain (Phase 6) ·
  Bloom (Phase 6, default 0).
- **Regions** — region list (select/delete), spray brush toggle + size, **one shared Falloff
  curve** (bind the existing CurveEditor to a single global curve; feed the same curve to every
  region row of the atlas, or collapse the atlas to one row).
- **Output** — aspect presets, background, PNG export 1×/2×/4×.

Interaction rules that must survive (each fixed a real complaint): body-click selects a region;
press promotes to draw only after ~1.2% frame travel (bare clicks must NOT create regions);
deleting the last region is legal (= effect applies evenly); undo (⌘Z/⇧⌘Z) covers sprays including
mask snapshots.

---

## 6. Phases, in order, each with a hard acceptance test

1. **Restore the SDF engine + ramp.** Accept: the §2.5 `96%` reproduction passes (sample a
   horizontal scanline via canvas readback; hue order purple→red→yellow outside-in, brand hexes
   within ~6 units); SPEED cross-section is palindromic and smooth.
2. **Regions + shared curve.** Accept: untouched far type has 0 coloured px; a region dragged
   off-frame produces a directional ramp; region add/delete/undo round-trips.
3. **Spray deposition.** Accept: repeated passes over one spot strictly increase colour presence
   toward an asymptote (measure mean Δ against clean render after 1, 3, 8 passes); a single pass
   reads faint, never a solid blob; painted footprint ≈ brush circle (+ band width only).
4. **Melt as a shape op.** Accept: with heavy melt under a region, the melted contour's rim is
   still an ordered, tight ramp (scanline: monotonic hue sequence, no scrambling); zero-influence
   letters bit-identical to unmelted render.
5. **Image mode.** Silhouette from `image/render.ts` luminance mask (threshold + softness),
   base image desaturate/tint slider (single slider, defaults derived from the chosen ramp).
   Accept: plausible reproduction of `baseball.png` (B&W base + warm rim on the bat area via one
   spray/region).
6. **Finishing.** Film grain: hash noise in luminance, anchored to normalized coords ×1400 so
   export scales match preview; subtle default. Optional bloom: gaussian glow of the *coloured
   band only* (not the type), composited `screen`/`plus-lighter` at low default; this is the one
   salvaged idea from the halation rewrite. Accept: grain/bloom at 0 are bit-identical to off.
7. **Exports.** PNG at 1–4× (re-render at scale, restore preview after — sequence-token the async
   draws; two draws in flight once corrupted the preview). SVG contour bands remain deferred —
   note in UI if promised.

Defer explicitly (recorded so nobody "helpfully" re-adds them): per-region curves, warp mesh,
smear, noise warp, unbound canvas paint (the AURA-video behaviour — owner chose bound deposition),
any opacity/blend dilution control.

---

## 7. Pitfall ledger (every one of these bit us during the original build)

- Blurring/jittering the FIELD or the sample position → "wet paper". The law in §3.
- Canvas 2D text cannot reach variable-font axes; keep the SVG path. Fonts must be embedded as a
  data URI inside the SVG (Image-loaded SVG cannot fetch); subset lives at
  `public/fonts/GSF-display.woff2`, regenerate with `npm run font`.
- Band wider than stroke half-width → fill, not rim (§2.3).
- Global band floor → fringe on every letter (§2.4).
- Mask atlas: clip tiles at composite AND clamp samples in-shader (§4.4).
- GL texture uploads on a scratch unit only (§4).
- Async silhouette renders: own canvas per render + monotonically-increasing draw token; drop
  stale completions.
- `Refs/` is git-ignored and not distributed (third-party reference imagery). Every number this
  document cites was measured before it was excluded, so the spec is self-contained; but if you
  want to re-measure, you need to put the reference files back yourself.
- Dev server: harness cannot spawn under `~/Documents` (EPERM). Start vite from a shell
  (`npm run dev`, port 5178); `launch.json` is attach-only. Or relocate the project.
- Spray: mesh/effect weights must not be gated by the falloff curve where the curve is ~0 at the
  place the control lives (the edge-node deadzone bug) — relevant if the mesh ever returns.

---

## 8. Implementation record

All phases implemented and verified by measurement (readback from the live canvas, not by eye).

| Phase | Acceptance | Measured |
|---|---|---|
| 1 SDF + ramp | 96% hues within ~6; palindromic, smooth | yellow Δ1, red Δ1, **purple Δ0**; order correct. Palindrome over 206 mirrored pairs: mean Δ0.8, median 0, max 11 (edge AA). 3 direction changes — the reference itself measured 3 |
| 2 Regions + curve | 0 colour on untouched type; off-frame ⇒ directional; add/delete/undo | **0** coloured px on untouched third vs 9,058 under region. Off-frame quarters 0/0/319/2249 monotonic. Bare click 0→0, drag 0→1, delete/undo/redo round-trips |
| 3 Spray deposition | build-up to an asymptote; faint single pass; footprint ≈ brush | mask alpha 3→6→9→18→36 over 12 passes (monotonic, first pass 3/255). Canvas chroma 32.6→40.7→43.0 (asymptotic). Footprint 134×129 px vs 147 px brush |
| 4 Melt as shape op | ordered rim under heavy melt; zero-influence identical | **0** changed px on zero-influence type. t profile melt-off 0.90→0.75→0.60→0.46→0.31→0.15 vs melt-on identical spacing to 0.12; inversions 1 in both (the medial axis — correct) |
| 5 Image mode | B&W base + localized warm rim | saturated px outside region 4,928→**0**, inside 5,775, base desaturated |
| 6 Grain + bloom | both bit-identical at 0 | grain on 4,350,516 differing bytes / off **0**; bloom on 2,422,126 / off **0** |
| 7 Exports | PNG 1–4×, preview restored | 1400×1050, 2800×2100, 5600×4200 exact; preview restored each time; no allocation failure at 4× |

### Bugs found and fixed during implementation

1. **`RG32F` is not writable on this driver** despite `checkFramebufferStatus` reporting COMPLETE.
   Measured directly: `R32F` accepted writes, `RG32F` stayed zero, so every pixel's nearest seed was
   the origin and the field became "distance to (0,0)". Seeds now use `RGBA32F`.
2. **Float targets sampled `LINEAR`.** `R32F`/`RG32F` are not filterable without
   `OES_texture_float_linear`; sampling them linear returns garbage. `makeTarget` now picks
   `NEAREST` for any `FLOAT` target.
3. **A new Engine never received a silhouette.** HMR (and StrictMode's double mount) constructs a
   fresh Engine whose source texture has never been uploaded; WebGL samples an incomplete texture as
   `(0,0,0,1)` — alpha 1 — so the entire frame read as "inside" and rendered solid core colour. The
   raster-signature cache is now invalidated whenever an Engine is created.
4. **Spray spawned a region per stroke.** `onSpray` resolved its target from `selected`, which has
   not flushed between two quick strokes. A brush session now owns its target in a ref and does not
   re-validate it against `regionsRef` (the region it just created is not in state yet).
5. **Bloom pass wrote nothing.** Pass 0 rendered into `bloomTmp` while that same texture was bound
   to a sampler the shader declares — a feedback loop, undefined in WebGL. `uBlur` now points at the
   scene texture during pass 0.
6. **Image mode buried the photo.** The silhouette was composited as a solid core-colour fill, which
   is right for text (the letterform *is* the artwork) and wrong for photographs (the mask only says
   *where*). Image mode now draws the rim only, fading toward the interior so the subject reads
   through.

### Deviations from the plan

- `renderImageLayers` gained a `desaturate` argument (Phase 5 needs the base treatment slider the
  plan specifies in §6.5; the existing signature had no way to express it).
- The engine no longer supersamples. The previous compositor rendered at up to 2× and downscaled;
  the SDF engine renders at the requested resolution, so `renderWidth`/`renderHeight` equal the
  canvas size.

### Still deferred (unchanged from §6)

Per-region curves, warp mesh, smear, noise warp, unbound canvas paint, any opacity/blend dilution
control, and SVG contour-band export.

### Follow-up fixes (post-acceptance)

7. **Spray was binary — the shader read the wrong channel.** `spraySegment` paints white whose
   density lives in **alpha**, but the mask was sampled as `.r`. Canvas uploads arrive
   un-premultiplied, so red is 255 wherever any paint exists at all. Measured before the fix: rim
   thickness 34 px at densities 0.03 / 0.12 / 0.35 / 0.90 — completely unresponsive. After: 3 / 8 /
   16 / 32 px with chroma held at 211–254.
8. **Softness read as grey mud.** The spray branch did `mix(solid, col, spray)`, lerping saturated
   colour toward the near-black core (`mix(#09182E, #FEC700, 0.5)` = `#836F17`, olive). Removed;
   drawn and sprayed regions now share one colour path and lightness is expressed as a NARROWER
   band, per §2.3's measured "full saturation over small coverage".
9. **Sprayed density no longer goes through the shared falloff curve.** That curve shapes a *drawn*
   region's spatial falloff; a paint mask is already a falloff. Passing one through the other made
   the brush a switch (default S maps 0.32 → 0.06 but 0.68 → 0.90). Spray uses density directly
   with a mild `pow(e, 0.72)`.
10. **Phantom contours in empty canvas.** The sub-pixel seed refinement `(0.5 - a) / gm` explodes on
    near-threshold pixels with a shallow alpha gradient — `a = 0.4, gm = 0.005` threw a seed 20 px
    away, so the distance field reported a contour 1 px from a spot where source alpha was 0, and a
    full ramp blob rendered over empty background. The step is now clamped to ±1.5 px.

### Behaviour change requested by the owner

- **No regions now means NO effect** (plain artwork), not "applies evenly". Influence starts at 0
  and only accumulates from regions, so the gradient is strictly opt-in. This supersedes the
  §5 interaction note that deleting the last region leaves the effect applied evenly.

- **Image mode was removed**, on the owner's call that it was not working well. Gone: the Source
  Text/Image toggle, the Image mask panel, `src/image/render.ts`, and the engine's `uBase` /
  `uHasBase` path with its separate rim-only colour branch. §2's image measurements and §8's
  "Phase 5 Image mode" row are kept as a record of what was built and measured, but they no
  longer describe shipping behaviour. The draw shader now has a single colour path.

- **The editable falloff curve was removed** from the UI, also on the owner's call ("not really
  doing anything"). This is accurate: a drawn region's rounded-box edge is already a smooth
  falloff, and band width (Intensity) is what actually reads. `DEFAULT_CURVE` is now baked into
  a module-level LUT in `App.tsx`, so the shader path and the rendering are unchanged — only the
  control is gone. `Region.curve` went with it, which also retires the deferred per-region-curve
  hook listed in §7.

- **Lightness** (`uLight`, Effect panel). A lighter application, asked for as "less heavy…
  in terms of transparency". §2.3 says light is *coverage, not opacity*, so this is mostly
  coverage: the ramp reaches its core sooner inside the contour (less of the letter filled)
  and the outer bleed thins fastest, with only a modest global alpha term (0.42) carrying
  the literal transparency the request named. Measured sweep at intensity 0.04, one region:

  | light | coloured px | peak chroma |
  |------:|------------:|------------:|
  | 0.0   | 44573       | 254         |
  | 0.35  | 42731       | 194         |
  | 0.7   | 34569       | 148         |
  | 1.0   | 12210       | 124         |

  Area falls 3.7×. Saturation *does* slide, so the top of the slider is a genuine wash —
  §2.3's warning still applies up there. An earlier, coverage-only version held chroma
  better but moved area only 7% across the whole range and read as no control at all.

- **Clear canvas** — drops every region, spray mask and extent in one action, and is a
  normal undo entry. Verified exact: 1 region / 44573 px → 0 / 0 → undo → 1 / 44573 with
  the slider values unchanged; a shape region plus a sprayed region both clear to zero.
