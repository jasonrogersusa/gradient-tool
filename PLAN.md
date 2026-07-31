> **SUPERSEDED.** This file describes the Canvas2D "halation" renderer, which is being replaced.
> The authoritative implementation spec — including the measured reference numbers the renderer
> must reproduce — is **[REBUILD.md](REBUILD.md)**. Do not implement from this file.

# Gradient Tool V3 — Current Architecture

## Visual model

The references contain two related outputs that share one accumulated influence field:

1. A chromatic contour aura attached to the source silhouette.
2. Optional free aerosol colour that may continue across empty canvas.

They are composited layers, not mutually exclusive brush modes:

```text
background
  → base artwork
  → contour aura × influence
  → free aerosol × sprayed influence
```

The source geometry determines where contour colours sit. The brush and shape
regions determine where and how strongly the effect is revealed.

## Render pipeline

1. Build a source mask.
   - Text: rasterised Google Sans Flex alpha.
   - Transparent image: uploaded alpha.
   - Photograph: luminance approximation or imported grayscale mask.
2. Seed the source boundary at sub-pixel alpha crossings.
3. Run jump flood and resolve a signed distance field.
4. Combine shape and spray regions into an influence field.
5. Map negative distance through Inside Reach and positive distance through
   Outside Reach.
6. Sample the ordered aura LUT.
7. Let influence control aura opacity and width by independent amounts.
8. Add optional free aerosol using sprayed influence only.
9. Composite background, base artwork, aura, and aerosol with premultiplied
   source-over math.

The base artwork colour is independent from the aura palette. Untouched text
therefore remains black (or the selected base colour) when the gradient changes.

## Brush model

Spray is accumulated by elapsed time. Pointer segments are resampled at fixed
spatial intervals and each frame's deposit is divided across those samples.
This prevents browser pointer-event frequency from controlling density.

The transfer is exponential source-over:

```text
dab alpha = 1 - exp(-flow × deltaTime × gain)
```

A quick pass is faint, dwelling builds smoothly, and repeated passes approach
full influence without crossing a threshold. Brush controls are Size, Flow,
and Softness. Grain is added after the ordered contour colours are established,
so it cannot destroy the distance structure.

## Diagnostics

The old A/B/C/D mechanism comparison has been removed. The diagnostic views now
show the actual render pipeline:

- Source mask
- Signed distance field
- Full aura without influence
- Influence field
- Final composite

If Full Aura does not resemble the target contour treatment, spray tuning is
not considered a valid fix.

## Image workflow

- **Alpha** is for transparent PNG artwork.
- **Luminance** is a fast threshold-and-softness approximation.
- **Manual** accepts a grayscale mask and is the reliable route for the supplied
  baseball, basketball, and golf references.

Automated subject segmentation and internal-edge detection remain later work.
The current renderer already consumes the resulting mask without architectural
changes.

## Reference calibration order

1. `Screenshot 2026-07-30 at 5.05.15 PM.png` — directional SPORTS buildup.
2. `Screenshot 2026-07-30 at 5.05.28 PM.png` — strong inside/outside SPEED aura.
3. `Screenshot 2026-07-29 at 10.51.17 PM.png` — full contour ordering.
4. `spray tool ref.mp4` — free aerosol and gradual buildup.
5. `basketball.png`, `baseball.png`, `golf.png` — supplied object masks.

## Deliberately deferred

- Shape distortion / warp. It must be applied to the source mask before the
  distance field is rebuilt; warping or blurring the finished SDF muddies bands.
- Automated subject segmentation.
- Internal photographic edge detection.
- Editable custom colour-stop positions.
- Save/recall and animation.

Mesh data remains in the region model for a later pre-SDF distortion pass, but
the UI no longer claims that inactive warp controls are available.

## Validation

Run:

```bash
npm run check
```

This performs TypeScript checking, render-math tests, and a production build.
PNG export always forces the Final composite even when a diagnostic is visible.
