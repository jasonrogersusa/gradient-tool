import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import {
  Engine,
  type DiagnosticMode,
  type HalationPreset,
} from './gl/engine';
import { loadFont, renderText, typeKey, type TextParams } from './text/render';
import { loadImageFile, renderImageLayers, type MaskMode } from './image/render';
import { Panel } from './ui/Panel';

const PREVIEW_LONG_EDGE = 1400;

const ASPECTS = [
  { id: '1x1', label: '1:1', ratio: 1 },
  { id: '4x5', label: '4:5', ratio: 4 / 5 },
  { id: '4x3', label: '4:3', ratio: 4 / 3 },
  { id: '16x9', label: '16:9', ratio: 16 / 9 },
  { id: '9x16', label: '9:16', ratio: 9 / 16 },
] as const;

type Background = {
  id: string;
  label: string;
  css: string;
  rgba: [number, number, number, number];
};

const BACKGROUNDS: Background[] = [
  { id: 'ref', label: 'Ref', css: '#e0e3ec', rgba: [0.878, 0.891, 0.925, 1] },
  { id: 'white', label: 'White', css: '#fff', rgba: [1, 1, 1, 1] },
  { id: 'black', label: 'Black', css: '#000', rgba: [0, 0, 0, 1] },
  { id: 'none', label: 'None', css: 'transparent', rgba: [0, 0, 0, 0] },
];

const PRESETS: {
  id: HalationPreset;
  label: string;
  placement: { x: number; y: number };
  bloomSize: number;
}[] = [
  { id: 'localized', label: 'Local', placement: { x: 0.72, y: 0.52 }, bloomSize: 0.28 },
  { id: 'directional', label: 'Directional', placement: { x: 0.84, y: 0.52 }, bloomSize: 0.34 },
  { id: 'tight', label: 'Tight', placement: { x: 0.5, y: 0.5 }, bloomSize: 0.10 },
];

const DIAGNOSTICS: { id: DiagnosticMode; label: string }[] = [
  { id: 'final', label: 'Final' },
  { id: 'source', label: 'Source mask' },
  { id: 'influence', label: 'Influence' },
  { id: 'outer', label: 'Outer bloom' },
  { id: 'inner', label: 'Inner bloom' },
];

type Point = { x: number; y: number };

function PlacementLayer({
  frameRef,
  value,
  disabled,
  onChange,
}: {
  frameRef: RefObject<HTMLDivElement>;
  value: Point;
  disabled: boolean;
  onChange: (point: Point) => void;
}) {
  const dragging = useRef(false);

  const place = (event: ReactPointerEvent<HTMLDivElement>) => {
    const frame = frameRef.current;
    if (!frame || disabled) return;
    const rect = frame.getBoundingClientRect();
    onChange({
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    });
  };

  return (
    <div
      className="placement-layer"
      data-disabled={disabled}
      onPointerDown={(event) => {
        if (disabled) return;
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        place(event);
      }}
      onPointerMove={(event) => {
        if (dragging.current) place(event);
      }}
      onPointerUp={(event) => {
        dragging.current = false;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}
      onPointerCancel={() => { dragging.current = false; }}
    >
      {!disabled && (
        <button
          className="placement-handle"
          style={{ left: `${value.x * 100}%`, top: `${value.y * 100}%` }}
          aria-label="Effect placement"
          onKeyDown={(event) => {
            const step = event.shiftKey ? 0.05 : 0.01;
            if (event.key === 'ArrowLeft') onChange({ ...value, x: Math.max(0, value.x - step) });
            else if (event.key === 'ArrowRight') onChange({ ...value, x: Math.min(1, value.x + step) });
            else if (event.key === 'ArrowUp') onChange({ ...value, y: Math.max(0, value.y - step) });
            else if (event.key === 'ArrowDown') onChange({ ...value, y: Math.min(1, value.y + step) });
            else return;
            event.preventDefault();
          }}
        />
      )}
    </div>
  );
}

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
  const [baseColor, setBaseColor] = useState('#05070b');

  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [imageName, setImageName] = useState('');
  const [maskImage, setMaskImage] = useState<HTMLImageElement | null>(null);
  const [maskName, setMaskName] = useState('');
  const [maskMode, setMaskMode] = useState<MaskMode>('luminance');
  const [maskThreshold, setMaskThreshold] = useState(0.52);
  const [maskSoftness, setMaskSoftness] = useState(0.12);
  const [imageVersion, setImageVersion] = useState(0);

  const [strength, setStrength] = useState(0.9);
  const [bloomSize, setBloomSize] = useState(0.28);
  const [preset, setPreset] = useState<HalationPreset>('localized');
  const [placement, setPlacement] = useState<Point>({ x: 0.72, y: 0.52 });
  const [diagnostic, setDiagnostic] = useState<DiagnosticMode>('final');
  const [aspect, setAspect] = useState('4x3');
  const [backgroundId, setBackgroundId] = useState('ref');

  const ratio = useMemo(
    () => ASPECTS.find((item) => item.id === aspect)?.ratio ?? 4 / 3,
    [aspect],
  );
  const background = useMemo(
    () => BACKGROUNDS.find((item) => item.id === backgroundId) ?? BACKGROUNDS[0],
    [backgroundId],
  );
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
        setReady(true);
      })
      .catch((cause) => setError(String((cause as Error).message ?? cause)));
    return () => { cancelled = true; };
  }, []);

  const draw = useCallback(async (
    longEdge: number,
    diagnosticOverride: DiagnosticMode = diagnostic,
  ) => {
    const engine = engineRef.current;
    if (!engine) return;
    const sequence = ++drawSequence.current;
    const { w, h } = sizeFor(longEdge);
    engine.resize(w, h);
    const renderW = engine.renderWidth;
    const renderH = engine.renderHeight;

    const signature = mode === 'text'
      ? `text|${typeKey(textParams)}|${renderW}x${renderH}`
      : `image|${imageVersion}|${maskMode}|${maskThreshold}|${maskSoftness}|${renderW}x${renderH}`;

    if (signature !== rasterSignature.current) {
      let source: HTMLCanvasElement;
      if (mode === 'image' && image) {
        const layers = renderImageLayers(
          image,
          maskImage,
          maskMode,
          maskThreshold,
          maskSoftness,
          renderW,
          renderH,
        );
        source = layers.mask;
        engine.setBase(layers.base);
      } else if (mode === 'image') {
        source = document.createElement('canvas');
        source.width = renderW;
        source.height = renderH;
      } else {
        source = await renderText(textParams, renderW, renderH);
      }
      if (sequence !== drawSequence.current) return;
      engine.setSource(source);
      rasterSignature.current = signature;
    }

    engine.render({
      strength,
      bloomSize,
      placement,
      preset,
      baseColor,
      hasBase: mode === 'image' && image !== null,
      diagnostic: diagnosticOverride,
      background: background.rgba,
    });
  }, [
    diagnostic, sizeFor, mode, textParams, imageVersion, maskMode,
    maskThreshold, maskSoftness, image, maskImage, strength, bloomSize,
    placement, preset, baseColor, background,
  ]);

  useEffect(() => {
    if (!ready) return;
    void draw(PREVIEW_LONG_EDGE).catch((cause) => {
      setError(String((cause as Error).message ?? cause));
    });
  }, [ready, draw]);

  const chooseImage = useCallback(async (file: File | undefined) => {
    if (!file) return;
    try {
      const loaded = await loadImageFile(file);
      setImage(loaded);
      setImageName(file.name);
      setImageVersion((value) => value + 1);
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
      setImageVersion((value) => value + 1);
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
      await draw(PREVIEW_LONG_EDGE * scale, 'final');
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `halation-${Date.now()}.png`;
      anchor.click();
      URL.revokeObjectURL(url);
    } finally {
      rasterSignature.current = '';
      await draw(PREVIEW_LONG_EDGE);
    }
  }, [draw]);

  const selectPreset = (next: HalationPreset) => {
    setPreset(next);
    const target = PRESETS.find((item) => item.id === next);
    if (target) {
      setPlacement(target.placement);
      setBloomSize(target.bloomSize);
    }
  };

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
          <PlacementLayer
            frameRef={frameRef}
            value={placement}
            disabled={preset === 'tight' || diagnostic !== 'final'}
            onChange={setPlacement}
          />
          {diagnostic !== 'final' && (
            <div className="diagnostic-badge">
              {DIAGNOSTICS.find((item) => item.id === diagnostic)?.label}
            </div>
          )}
        </div>
        <p className="stage-hint">
          {preset === 'tight' ? 'Tight applies evenly across the artwork.' : 'Drag the target directly on the artwork.'}
        </p>
      </main>

      <aside className="rail">
        <h1>Gradient Tool <span>halation core</span></h1>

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
                <textarea value={text} rows={3} onChange={(event) => setText(event.target.value)} />
              </section>
              <section>
                <label>Base artwork <input type="color" value={baseColor} onChange={(event) => setBaseColor(event.target.value)} /></label>
              </section>
            </>
          ) : (
            <section>
              <label className="file-button">
                {image ? 'Replace image' : 'Choose image'}
                <input type="file" accept="image/*" onChange={(event) => void chooseImage(event.target.files?.[0])} />
              </label>
              {!image && <p className="hint">Upload transparent artwork or a photograph with a separate mask.</p>}
            </section>
          )}
        </Panel>

        <Panel title="Effect" badge="3 controls">
          <section>
            <label>Style</label>
            <div className="segmented">
              {PRESETS.map((item) => (
                <button key={item.id} data-on={preset === item.id} onClick={() => selectPreset(item.id)}>
                  {item.label}
                </button>
              ))}
            </div>
          </section>
          <section>
            <label>Strength <em>{Math.round(strength * 100)}</em></label>
            <input type="range" min={0} max={1} step={0.01} value={strength}
              onChange={(event) => setStrength(Number(event.target.value))} />
            <label>Bloom size <em>{Math.round(bloomSize * 100)}</em></label>
            <input type="range" min={0} max={1} step={0.01} value={bloomSize}
              onChange={(event) => setBloomSize(Number(event.target.value))} />
            <p className="hint">
              Placement is controlled directly on the artwork instead of with X/Y sliders.
            </p>
          </section>
        </Panel>

        {mode === 'text' && (
          <Panel title="Typography" badge="advanced" defaultOpen={false}>
            <section>
              <label>Alignment</label>
              <div className="segmented">
                {(['left', 'center', 'right'] as const).map((item) => (
                  <button key={item} data-on={align === item} onClick={() => setAlign(item)}>
                    {item[0].toUpperCase() + item.slice(1)}
                  </button>
                ))}
              </div>
              <label>Weight <em>{Math.round(weight)}</em></label>
              <input type="range" min={1} max={1000} step={1} value={weight}
                onChange={(event) => setWeight(Number(event.target.value))} />
              <label>Width <em>{Math.round(width)}</em></label>
              <input type="range" min={25} max={151} step={1} value={width}
                onChange={(event) => setWidth(Number(event.target.value))} />
              <label>Round <em>{Math.round(round)}</em></label>
              <input type="range" min={0} max={100} step={1} value={round}
                onChange={(event) => setRound(Number(event.target.value))} />
              <label>Tracking <em>{tracking.toFixed(3)}</em></label>
              <input type="range" min={-0.08} max={0.3} step={0.005} value={tracking}
                onChange={(event) => setTracking(Number(event.target.value))} />
              <label>Leading <em>{lineHeight.toFixed(2)}</em></label>
              <input type="range" min={0.6} max={1.6} step={0.01} value={lineHeight}
                onChange={(event) => setLineHeight(Number(event.target.value))} />
              <button className="toggle" data-on={slant} onClick={() => setSlant((value) => !value)}>
                Slant
              </button>
            </section>
          </Panel>
        )}

        {mode === 'image' && (
          <Panel title="Image mask" badge={maskMode} defaultOpen={false}>
            <section>
              <div className="segmented">
                {(['alpha', 'luminance', 'manual'] as MaskMode[]).map((item) => (
                  <button key={item} data-on={maskMode === item} onClick={() => { setMaskMode(item); rasterSignature.current = ''; }}>
                    {item[0].toUpperCase() + item.slice(1)}
                  </button>
                ))}
              </div>
              {maskMode === 'manual' && (
                <label className="file-button">
                  {maskImage ? `Mask: ${maskName}` : 'Choose grayscale mask'}
                  <input type="file" accept="image/*" onChange={(event) => void chooseMask(event.target.files?.[0])} />
                </label>
              )}
              {maskMode !== 'alpha' && (
                <>
                  <label>Threshold <em>{maskThreshold.toFixed(2)}</em></label>
                  <input type="range" min={0} max={1} step={0.01} value={maskThreshold}
                    onChange={(event) => { setMaskThreshold(Number(event.target.value)); rasterSignature.current = ''; }} />
                  <label>Mask softness <em>{maskSoftness.toFixed(2)}</em></label>
                  <input type="range" min={0.01} max={0.4} step={0.01} value={maskSoftness}
                    onChange={(event) => { setMaskSoftness(Number(event.target.value)); rasterSignature.current = ''; }} />
                </>
              )}
            </section>
          </Panel>
        )}

        <Panel title="Diagnostics" badge={DIAGNOSTICS.find((item) => item.id === diagnostic)?.label} defaultOpen={false}>
          <section>
            <div className="diagnostic-grid">
              {DIAGNOSTICS.map((item) => (
                <button key={item.id} data-on={diagnostic === item.id} onClick={() => setDiagnostic(item.id)}>
                  {item.label}
                </button>
              ))}
            </div>
            <p className="hint">Inspect the source, placement field, and bloom layers independently.</p>
          </section>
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
      </aside>
    </div>
  );
}
