import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Engine, MAX_REGIONS, MESH_N } from './gl/engine';
import { RAMPS, buildLutData, rampCss } from './data/gradients';
import { buildCurveLut, DEFAULT_CURVE, type Curve } from './data/curve';
import { loadFont, renderText, typeKey, type TextParams } from './text/render';
import { loadImageFile, renderImageLayers, type MaskMode } from './image/render';
import {
  buildAtlas, extentToBounds, growExtent, newMask, spraySegment, type Extent,
} from './data/spray';
import { History, snapshot, type Snapshot } from './data/history';
import { GizmoLayer, type MeshPoint, type Region } from './ui/GizmoLayer';
import { CurveEditor } from './ui/CurveEditor';
import { XYPad } from './ui/XYPad';
import { Panel } from './ui/Panel';

const PREVIEW_LONG_EDGE = 1400;
/** Band must stay narrower than a stroke half-width or the ramp fills the
 *  letter instead of rimming it (REBUILD.md §2.3). */
const MAX_BAND = 0.075;

const flatMesh = (): MeshPoint[] =>
  Array.from({ length: MESH_N * MESH_N }, () => ({ x: 0, y: 0 }));

const ASPECTS = [
  { id: '1x1', label: '1:1', ratio: 1 },
  { id: '4x5', label: '4:5', ratio: 4 / 5 },
  { id: '4x3', label: '4:3', ratio: 4 / 3 },
  { id: '16x9', label: '16:9', ratio: 16 / 9 },
  { id: '9x16', label: '9:16', ratio: 9 / 16 },
] as const;

const BACKGROUNDS: {
  id: string; label: string; css: string; rgba: [number, number, number, number];
}[] = [
  { id: 'ref', label: 'Ref', css: '#e0e3ec', rgba: [0.878, 0.891, 0.925, 1] },
  { id: 'white', label: 'White', css: '#fff', rgba: [1, 1, 1, 1] },
  { id: 'black', label: 'Black', css: '#000', rgba: [0, 0, 0, 1] },
  { id: 'none', label: 'None', css: 'transparent', rgba: [0, 0, 0, 0] },
];

let nextRegionId = 1;

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const rasterSignature = useRef('');
  const drawSequence = useRef(0);

  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [mode, setMode] = useState<'text' | 'image'>('text');
  const [text, setText] = useState('AI AT THE\nSPEED\nOF SPORT.');
  const [weight, setWeight] = useState(1000);
  const [width, setWidth] = useState(58);
  const [slant, setSlant] = useState(false);
  const [round, setRound] = useState(0);
  const [tracking, setTracking] = useState(-0.02);
  const [lineHeight, setLineHeight] = useState(0.86);
  const [align, setAlign] = useState<'left' | 'center' | 'right'>('left');

  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [imageName, setImageName] = useState('');
  const [maskImage, setMaskImage] = useState<HTMLImageElement | null>(null);
  const [maskName, setMaskName] = useState('');
  const [maskMode, setMaskMode] = useState<MaskMode>('luminance');
  const [maskThreshold, setMaskThreshold] = useState(0.52);
  const [maskSoftness, setMaskSoftness] = useState(0.12);
  const [imageVersion, setImageVersion] = useState(0);
  const [desaturate, setDesaturate] = useState(0.85);

  const [rampId, setRampId] = useState('ref-speed');
  const [bandFrac, setBandFrac] = useState(0.018);
  const [melt, setMelt] = useState(0);
  const [grain, setGrain] = useState(0);
  const [bloom, setBloom] = useState(0);
  const [light, setLight] = useState(0);
  const [aspect, setAspect] = useState('4x3');
  const [backgroundId, setBackgroundId] = useState('ref');

  const [curve, setCurve] = useState<Curve>(DEFAULT_CURVE);
  const [regions, setRegions] = useState<Region[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [brushOn, setBrushOn] = useState(false);
  const [brush, setBrush] = useState(0.07);
  const [flow, setFlow] = useState(0.5);
  const [brushSoftness, setBrushSoftness] = useState(0.6);

  const masks = useRef(new Map<number, HTMLCanvasElement>());
  const extents = useRef(new Map<number, Extent>());
  const sprayTarget = useRef<number | null>(null);
  const [maskVersion, setMaskVersion] = useState(0);
  const regionsRef = useRef<Region[]>([]);
  regionsRef.current = regions;

  const ratio = useMemo(
    () => ASPECTS.find((item) => item.id === aspect)?.ratio ?? 4 / 3,
    [aspect],
  );
  const background = useMemo(
    () => BACKGROUNDS.find((item) => item.id === backgroundId) ?? BACKGROUNDS[0],
    [backgroundId],
  );
  const ramp = useMemo(() => RAMPS.find((r) => r.id === rampId) ?? RAMPS[0], [rampId]);
  const lut = useMemo(() => buildLutData(ramp.colors), [ramp]);
  const curveLut = useMemo(() => buildCurveLut(curve), [curve]);

  // ---- undo / redo -------------------------------------------------------
  const history = useRef(new History());
  const undoParams = {
    text, weight, width, slant, round, tracking, lineHeight, align,
    rampId, bandFrac, melt, grain, bloom, light, aspect, backgroundId, desaturate, curve,
  };
  const paramsRef = useRef(undoParams);
  paramsRef.current = undoParams;

  const take = useCallback(
    (): Snapshot => snapshot(
      regionsRef.current, masks.current, extents.current, paramsRef.current,
    ),
    [],
  );

  const beginEdit = useCallback((tag: string) => {
    history.current.push(tag, take);
  }, [take]);

  const applySnapshot = useCallback((s: Snapshot) => {
    setRegions(s.regions);
    masks.current = new Map(s.masks);
    extents.current = new Map(s.extents);
    setMaskVersion((v) => v + 1);
    const p = s.params as typeof undoParams;
    setText(p.text); setWeight(p.weight); setWidth(p.width); setSlant(p.slant);
    setRound(p.round); setTracking(p.tracking); setLineHeight(p.lineHeight);
    setAlign(p.align); setRampId(p.rampId); setBandFrac(p.bandFrac);
    setMelt(p.melt); setGrain(p.grain); setBloom(p.bloom); setLight(p.light);
    setAspect(p.aspect);
    setBackgroundId(p.backgroundId); setDesaturate(p.desaturate);
    setCurve(p.curve);
    rasterSignature.current = '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      if (!meta || e.key.toLowerCase() !== 'z') return;
      const target = e.target as HTMLElement | null;
      if (target && /INPUT|TEXTAREA/.test(target.tagName)) return;
      e.preventDefault();
      const s = e.shiftKey ? history.current.redo(take) : history.current.undo(take);
      if (s) applySnapshot(s);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [take, applySnapshot]);

  // ---- region packing ----------------------------------------------------
  // y is flipped because gl_FragCoord counts up from the bottom while the
  // gizmo works in screen coordinates; rotation flips sign for the same reason.
  const packedRegions = useMemo(() => {
    const a = new Float32Array(MAX_REGIONS * 4);
    const b = new Float32Array(MAX_REGIONS * 4);
    regions.slice(0, MAX_REGIONS).forEach((r, i) => {
      a[i * 4] = r.x;
      a[i * 4 + 1] = 1 - r.y;
      a[i * 4 + 2] = r.hx;
      a[i * 4 + 3] = r.hy;
      b[i * 4] = r.round;
      b[i * 4 + 1] = -r.rot;
      b[i * 4 + 2] = r.spray ? 1 : 0;
    });
    return { a, b };
  }, [regions]);

  const maskAtlas = useMemo(() => {
    void maskVersion;
    return buildAtlas(
      regions.slice(0, MAX_REGIONS).map((r) => ({
        mask: r.spray ? masks.current.get(r.id) ?? null : null,
        mx: r.mx,
        my: r.my,
      })),
    );
  }, [regions, maskVersion]);

  const textParams: TextParams = useMemo(() => ({
    text,
    wght: weight,
    wdth: width,
    slnt: slant ? -10 : 0,
    rond: round,
    tracking,
    lineHeight,
    align,
    padding: 0.06,
  }), [text, weight, width, slant, round, tracking, lineHeight, align]);

  const sizeFor = useCallback((longEdge: number) => (
    ratio >= 1
      ? { w: Math.round(longEdge), h: Math.round(longEdge / ratio) }
      : { w: Math.round(longEdge * ratio), h: Math.round(longEdge) }
  ), [ratio]);

  useEffect(() => {
    let cancelled = false;
    void loadFont()
      .then(() => {
        if (cancelled || !canvasRef.current) return;
        engineRef.current = new Engine(canvasRef.current);
        // A new Engine has a fresh, never-uploaded source texture. WebGL
        // samples an incomplete texture as (0,0,0,1) — alpha 1 — so the whole
        // frame reads as "inside the shape" and renders solid core colour.
        // The raster cache must be invalidated or setSource is never called
        // again (hits on HMR and on StrictMode's double mount).
        rasterSignature.current = '';
        setReady(true);
      })
      .catch((cause) => setError(String((cause as Error).message ?? cause)));
    return () => { cancelled = true; };
  }, []);

  const draw = useCallback(async (longEdge: number) => {
    const engine = engineRef.current;
    if (!engine) return;
    const sequence = ++drawSequence.current;
    const { w, h } = sizeFor(longEdge);
    engine.resize(w, h);

    const signature = mode === 'text'
      ? `text|${typeKey(textParams)}|${w}x${h}`
      : `image|${imageVersion}|${maskMode}|${maskThreshold}|${maskSoftness}|${desaturate}|${w}x${h}`;

    if (signature !== rasterSignature.current) {
      let source: HTMLCanvasElement;
      if (mode === 'image' && image) {
        const layers = renderImageLayers(
          image, maskImage, maskMode, maskThreshold, maskSoftness, w, h, desaturate,
        );
        source = layers.mask;
        engine.setBase(layers.base);
      } else if (mode === 'image') {
        source = document.createElement('canvas');
        source.width = w;
        source.height = h;
      } else {
        source = await renderText(textParams, w, h);
      }
      // A newer draw already landed while we were rasterising; drop this one
      // rather than clobbering it with a stale silhouette.
      if (sequence !== drawSequence.current) return;
      engine.setSource(source);
      rasterSignature.current = signature;
    }

    engine.setLut(lut);
    engine.setCurve(curveLut);
    engine.setMask(maskAtlas);
    engine.render({
      bandMax: bandFrac * h,
      melt: melt * h * 0.05,
      grain,
      bloom,
      light,
      regionsA: packedRegions.a,
      regionsB: packedRegions.b,
      regionCount: Math.min(regions.length, MAX_REGIONS),
      background: background.rgba,
      hasBase: mode === 'image' && image !== null,
    });
  }, [
    sizeFor, mode, textParams, imageVersion, maskMode, maskThreshold,
    maskSoftness, desaturate, image, maskImage, lut, curveLut, maskAtlas,
    bandFrac, melt, grain, bloom, light, packedRegions, regions.length, background,
  ]);

  useEffect(() => {
    if (!ready) return;
    void draw(PREVIEW_LONG_EDGE).catch((cause) => {
      setError(String((cause as Error).message ?? cause));
    });
  }, [ready, draw]);

  // ---- regions -----------------------------------------------------------
  const updateRegion = useCallback((id: number, patch: Partial<Region>) => {
    setRegions((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }, []);

  const addRegion = useCallback((
    r: Omit<Region, 'id' | 'curve' | 'mesh' | 'spray' | 'mx' | 'my' | 'fitted'>,
  ) => {
    const id = nextRegionId++;
    setRegions((rs) => [
      ...rs,
      { ...r, id, curve: DEFAULT_CURVE, mesh: flatMesh(), spray: false, mx: 0, my: 0, fitted: true },
    ]);
    setSelected(id);
    return id;
  }, []);

  const deleteRegion = useCallback((id: number) => {
    // Deleting the last one is legal: zero regions means the effect applies
    // evenly, which is a real state rather than an error.
    setRegions((rs) => rs.filter((r) => r.id !== id));
    masks.current.delete(id);
    extents.current.delete(id);
    if (sprayTarget.current === id) sprayTarget.current = null;
    setMaskVersion((v) => v + 1);
    setSelected(null);
  }, []);

  /** Wipes every region and its painted mask. Undoable like any other edit. */
  const clearAll = useCallback(() => {
    setRegions([]);
    masks.current.clear();
    extents.current.clear();
    sprayTarget.current = null;
    lastSpray.current = null;
    setMaskVersion((v) => v + 1);
    setSelected(null);
  }, []);

  const onSpray = useCallback((x: number, y: number, first: boolean, dt: number) => {
    const rs = regionsRef.current;
    let created: Region | null = null;

    if (first) {
      // The brush session owns its target for as long as it lasts. It is NOT
      // re-validated against `regionsRef` here: a region created by the
      // previous stroke may not have flushed into state yet, and requiring it
      // to be present spawns a fresh region on every pass.
      const existing = sprayTarget.current !== null
        ? { id: sprayTarget.current }
        : rs.find((r) => r.id === selected && r.spray);
      if (existing) {
        sprayTarget.current = existing.id;
      } else {
        if (rs.length >= MAX_REGIONS) return;
        const id = nextRegionId++;
        created = {
          id, x, y, hx: 0.1, hy: 0.1, round: 0, rot: 0,
          curve: DEFAULT_CURVE, mesh: flatMesh(), spray: true,
          mx: 0, my: 0, fitted: true,
        };
        sprayTarget.current = id;
      }
    }

    const id = sprayTarget.current;
    if (id === null) return;

    let mask = masks.current.get(id);
    if (!mask) {
      mask = newMask();
      masks.current.set(id, mask);
    }

    const r = rs.find((v) => v.id === id);
    const ox = r?.mx ?? 0;
    const oy = r?.my ?? 0;
    const prev = lastSpray.current;
    const from = first || !prev ? { x: x - ox, y: y - oy } : prev;
    const to = { x: x - ox, y: y - oy };
    lastSpray.current = to;

    // Amount is time-based so a slow drag deposits like a slow drag, not like
    // a burst of pointer events.
    spraySegment(mask, from, to, brush, ratio, flow * Math.min(dt, 0.1), brushSoftness);

    const ext = growExtent(extents.current.get(id), x, y, brush, ratio);
    extents.current.set(id, ext);
    const box = extentToBounds(ext, ratio);
    setMaskVersion((v) => v + 1);

    if (created) {
      const c = created;
      setRegions((prevRs) => [...prevRs, { ...c, ...box }]);
      setSelected(id);
    } else {
      setRegions((prevRs) =>
        prevRs.map((v) => (v.id === id && v.fitted ? { ...v, ...box } : v)));
    }
  }, [selected, brush, ratio, flow, brushSoftness]);

  const lastSpray = useRef<{ x: number; y: number } | null>(null);

  const chooseImage = useCallback(async (file: File | undefined) => {
    if (!file) return;
    try {
      const loaded = await loadImageFile(file);
      setImage(loaded);
      setImageName(file.name);
      setImageVersion((v) => v + 1);
      setMode('image');
      rasterSignature.current = '';
      setError(null);
    } catch (cause) {
      setError(String((cause as Error).message ?? cause));
    }
  }, []);

  const chooseMask = useCallback(async (file: File | undefined) => {
    if (!file) return;
    try {
      const loaded = await loadImageFile(file);
      setMaskImage(loaded);
      setMaskName(file.name);
      setMaskMode('manual');
      setImageVersion((v) => v + 1);
      rasterSignature.current = '';
      setError(null);
    } catch (cause) {
      setError(String((cause as Error).message ?? cause));
    }
  }, []);

  const exportPng = useCallback(async (scale: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      await draw(PREVIEW_LONG_EDGE * scale);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
      if (blob) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `gradient-${Date.now()}.png`;
        a.click();
        URL.revokeObjectURL(url);
      }
    } finally {
      rasterSignature.current = '';
      await draw(PREVIEW_LONG_EDGE);
    }
  }, [draw]);

  const activeRegion = useMemo<Region | null>(
    () => regions.find((r) => r.id === selected) ?? regions[0] ?? null,
    [regions, selected],
  );

  return (
    <div className="app">
      <main className="stage">
        {error && <div className="error">{error}</div>}
        <div
          ref={frameRef}
          className="frame"
          style={{ aspectRatio: String(ratio), background: background.css }}
          data-checker={background.id === 'none' ? 'on' : undefined}
        >
          <canvas ref={canvasRef} />
        </div>
        <GizmoLayer
          frameRef={frameRef}
          regions={regions}
          selected={selected}
          max={MAX_REGIONS}
          brushOn={brushOn}
          brush={brush}
          meshN={MESH_N}
          onSelect={setSelected}
          onUpdate={updateRegion}
          onAdd={addRegion}
          onDelete={deleteRegion}
          onMesh={() => { /* warp mesh deferred in v1 */ }}
          onSpray={onSpray}
          onBeginEdit={beginEdit}
        />
      </main>

      <aside className="rail">
        <h1>Gradient Tool <span>v3</span></h1>

        <Panel title="Source" badge={mode === 'text' ? 'type' : imageName || 'image'}>
          <section>
            <div className="segmented">
              <button data-on={mode === 'text'} onClick={() => { setMode('text'); rasterSignature.current = ''; }}>
                Text
              </button>
              <button data-on={mode === 'image'} onClick={() => { setMode('image'); rasterSignature.current = ''; }}>
                Image
              </button>
            </div>
          </section>
          {mode === 'text' ? (
            <>
              <section>
                <label>Text</label>
                <textarea
                  value={text}
                  rows={3}
                  onChange={(e) => { beginEdit('text'); setText(e.target.value); }}
                />
                <div className="segmented">
                  {(['left', 'center', 'right'] as const).map((a) => (
                    <button key={a} data-on={align === a} onClick={() => { beginEdit('align'); setAlign(a); }}>
                      {a[0].toUpperCase() + a.slice(1)}
                    </button>
                  ))}
                </div>
              </section>
              <section>
                <label>Weight / Width</label>
                <XYPad
                  x={weight}
                  y={width}
                  xRange={[1, 1000]}
                  yRange={[25, 151]}
                  xLabel="wght"
                  yLabel="wdth"
                  onChange={(x, y) => { beginEdit('wghtwdth'); setWeight(x); setWidth(y); }}
                />
                <div className="inline">
                  <button className="toggle" data-on={slant} onClick={() => { beginEdit('slant'); setSlant((s) => !s); }}>
                    Slant
                  </button>
                  <div style={{ flex: 1 }}>
                    <label>Round <em>{Math.round(round)}</em></label>
                    <input type="range" min={0} max={100} step={1} value={round}
                      onChange={(e) => { beginEdit('round'); setRound(Number(e.target.value)); }} />
                  </div>
                </div>
              </section>
              <section className="row">
                <div>
                  <label>Tracking <em>{tracking.toFixed(3)}</em></label>
                  <input type="range" min={-0.08} max={0.3} step={0.005} value={tracking}
                    onChange={(e) => { beginEdit('tracking'); setTracking(Number(e.target.value)); }} />
                </div>
                <div>
                  <label>Leading <em>{lineHeight.toFixed(2)}</em></label>
                  <input type="range" min={0.6} max={1.6} step={0.01} value={lineHeight}
                    onChange={(e) => { beginEdit('leading'); setLineHeight(Number(e.target.value)); }} />
                </div>
              </section>
            </>
          ) : (
            <>
              <section>
                <label className="file-button">
                  {image ? 'Replace image' : 'Choose image'}
                  <input type="file" accept="image/*" onChange={(e) => void chooseImage(e.target.files?.[0])} />
                </label>
                {!image && <p className="hint">Upload a photograph; the subject is found by luminance.</p>}
              </section>
              {image && (
                <section>
                  <label>Desaturate base <em>{Math.round(desaturate * 100)}</em></label>
                  <input type="range" min={0} max={1} step={0.01} value={desaturate}
                    onChange={(e) => { setDesaturate(Number(e.target.value)); rasterSignature.current = ''; }} />
                  <p className="hint">A full-colour photo swallows the glow; the references are near-monochrome.</p>
                </section>
              )}
            </>
          )}
        </Panel>

        <Panel title="Gradient" badge={ramp.name}>
          <section>
            <div className="chips">
              {RAMPS.map((r) => (
                <button
                  key={r.id}
                  className="chip"
                  data-on={r.id === rampId}
                  title={r.name}
                  style={{ background: rampCss(r.colors) }}
                  onClick={() => { beginEdit('ramp'); setRampId(r.id); }}
                />
              ))}
            </div>
          </section>
        </Panel>

        <Panel title="Effect" badge={Math.round((bandFrac / MAX_BAND) * 100)}>
          <section>
            <label>Intensity <em>{Math.round((bandFrac / MAX_BAND) * 100)}</em></label>
            <input type="range" min={0} max={MAX_BAND} step={0.0005} value={bandFrac}
              onChange={(e) => { beginEdit('intensity'); setBandFrac(Number(e.target.value)); }} />
            <label>Lightness <em>{Math.round(light * 100)}</em></label>
            <input type="range" min={0} max={1} step={0.01} value={light}
              onChange={(e) => { beginEdit('light'); setLight(Number(e.target.value)); }} />
            <p className="hint">
              A lighter touch shrinks how much area the colour covers &mdash; the hues
              stay fully saturated rather than washing out to grey.
            </p>
            <label>Melt <em>{Math.round(melt * 100)}</em></label>
            <input type="range" min={0} max={1} step={0.01} value={melt}
              onChange={(e) => { beginEdit('melt'); setMelt(Number(e.target.value)); }} />
            <label>Grain <em>{Math.round(grain * 100)}</em></label>
            <input type="range" min={0} max={0.6} step={0.005} value={grain}
              onChange={(e) => { beginEdit('grain'); setGrain(Number(e.target.value)); }} />
            <label>Bloom <em>{Math.round(bloom * 100)}</em></label>
            <input type="range" min={0} max={1} step={0.01} value={bloom}
              onChange={(e) => { beginEdit('bloom'); setBloom(Number(e.target.value)); }} />
            <p className="hint">Bloom glows the coloured band only; the artwork stays crisp.</p>
          </section>
        </Panel>

        <Panel title="Regions" badge={`${regions.length}/${MAX_REGIONS}`}>
          <section>
            {regions.length > 0 && (
              <button
                className="linky"
                onClick={() => { beginEdit('clear'); clearAll(); }}
              >
                clear canvas
              </button>
            )}
            <div className="regionlist">
              {regions.map((r, i) => (
                <button
                  key={r.id}
                  className="regionrow"
                  data-on={r.id === activeRegion?.id}
                  onClick={() => setSelected(r.id)}
                >
                  <span className="tag" data-spray={r.spray}>{r.spray ? 'spray' : 'shape'}</span>
                  <span className="rname">Region {i + 1}</span>
                  <span
                    className="rkill"
                    role="button"
                    onClick={(e) => { e.stopPropagation(); beginEdit('delete'); deleteRegion(r.id); }}
                  >
                    &times;
                  </span>
                </button>
              ))}
            </div>
            {regions.length === 0 && (
              <p className="hint">
                No regions &mdash; plain artwork. Drag on the frame to draw one, or
                use the spray brush, to put the gradient somewhere.
              </p>
            )}
          </section>

          <section>
            <label>Spray brush</label>
            <button
              className="toggle wide"
              data-on={brushOn}
              onClick={() => {
                // A new brush session starts a new region unless one is picked.
                sprayTarget.current = null;
                lastSpray.current = null;
                setBrushOn((b) => !b);
              }}
            >
              {brushOn ? 'Spraying — click to stop' : 'Paint a free-form region'}
            </button>
            {brushOn && (
              <>
                <label>Size <em>{Math.round(brush * 100)}</em></label>
                <input type="range" min={0.02} max={0.2} step={0.005} value={brush}
                  onChange={(e) => setBrush(Number(e.target.value))} />
                <label>Flow <em>{Math.round(flow * 100)}</em></label>
                <input type="range" min={0.05} max={1} step={0.01} value={flow}
                  onChange={(e) => setFlow(Number(e.target.value))} />
                <label>
                  Edge <em>{brushSoftness < 0.25 ? 'pencil' : brushSoftness > 0.7 ? 'airbrush' : 'marker'}</em>
                </label>
                <input type="range" min={0} max={1} step={0.01} value={brushSoftness}
                  onChange={(e) => setBrushSoftness(Number(e.target.value))} />
                <p className="hint">
                  Paint density sets how wide the band grows, so a light pass is a
                  thin fully-saturated rim rather than a faded one. Edge runs from a
                  hard pencil to a soft airbrush; Flow is how fast density builds.
                </p>
              </>
            )}
          </section>

          <section>
            <label>Falloff <em>shared</em></label>
            <CurveEditor curve={curve} onChange={(c) => { beginEdit('curve'); setCurve(c); }} />
          </section>

          <p className="hint">
            Drag on empty frame to draw a region; handles set size, corner radius and
            rotation. Park one outside the frame for a directional ramp. &#8984;Z undoes.
          </p>
        </Panel>

        <Panel title="Output">
          <section>
            <label>Frame</label>
            <div className="segmented">
              {ASPECTS.map((item) => (
                <button key={item.id} data-on={aspect === item.id} onClick={() => setAspect(item.id)}>
                  {item.label}
                </button>
              ))}
            </div>
          </section>
          <section>
            <label>Background</label>
            <div className="segmented">
              {BACKGROUNDS.map((item) => (
                <button key={item.id} data-on={backgroundId === item.id} onClick={() => setBackgroundId(item.id)}>
                  {item.label}
                </button>
              ))}
            </div>
          </section>
          <section className="export">
            {[1, 2, 4].map((scale) => (
              <button key={scale} onClick={() => void exportPng(scale)}>Export {scale}&times;</button>
            ))}
          </section>
        </Panel>

        {mode === 'image' && image && (
          <Panel title="Image mask" badge={maskMode} defaultOpen={false}>
            <section>
              <div className="segmented">
                {(['alpha', 'luminance', 'manual'] as MaskMode[]).map((item) => (
                  <button key={item} data-on={maskMode === item}
                    onClick={() => { setMaskMode(item); rasterSignature.current = ''; }}>
                    {item[0].toUpperCase() + item.slice(1)}
                  </button>
                ))}
              </div>
              {maskMode === 'manual' && (
                <label className="file-button">
                  {maskImage ? `Mask: ${maskName}` : 'Choose grayscale mask'}
                  <input type="file" accept="image/*" onChange={(e) => void chooseMask(e.target.files?.[0])} />
                </label>
              )}
              {maskMode !== 'alpha' && (
                <>
                  <label>Threshold <em>{maskThreshold.toFixed(2)}</em></label>
                  <input type="range" min={0} max={1} step={0.01} value={maskThreshold}
                    onChange={(e) => { setMaskThreshold(Number(e.target.value)); rasterSignature.current = ''; }} />
                  <label>Mask softness <em>{maskSoftness.toFixed(2)}</em></label>
                  <input type="range" min={0.01} max={0.4} step={0.01} value={maskSoftness}
                    onChange={(e) => { setMaskSoftness(Number(e.target.value)); rasterSignature.current = ''; }} />
                </>
              )}
            </section>
          </Panel>
        )}
      </aside>
    </div>
  );
}
