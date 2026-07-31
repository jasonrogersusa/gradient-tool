import { useRef } from 'react';
import {
  addKnob, curvePath, MAX_KNOBS, moveKnob, removeKnob, type Curve,
} from '../data/curve';

const SIZE = 240;

type Props = { curve: Curve; onChange: (c: Curve) => void };

/**
 * Sculpts the ramp from hairline to full bloom. Knobs are free-form so the
 * profile can dip and rise again, which puts concentric bands of effect inside
 * a single region instead of one monotonic falloff.
 */
export function CurveEditor({ curve, onChange }: Props) {
  const ref = useRef<SVGSVGElement>(null);
  const dragging = useRef<number | null>(null);

  const toLocal = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height)),
    };
  };

  const onMove = (e: React.PointerEvent) => {
    const i = dragging.current;
    if (i === null) return;
    const p = toLocal(e);
    onChange(moveKnob(curve, i, p.x, p.y));
  };

  const grab = (e: React.PointerEvent, index: number) => {
    e.stopPropagation();
    dragging.current = index;
    ref.current?.setPointerCapture(e.pointerId);
  };

  // Clicking empty space drops a new knob and immediately starts dragging it.
  const onBackgroundDown = (e: React.PointerEvent) => {
    const p = toLocal(e);
    const { curve: next, index } = addKnob(curve, p.x, p.y);
    if (index < 0) return;
    dragging.current = index;
    ref.current?.setPointerCapture(e.pointerId);
    onChange(next);
  };

  const last = curve.points.length - 1;

  return (
    <div className="curve-wrap">
      <svg
        ref={ref}
        className="curve"
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        onPointerDown={onBackgroundDown}
        onPointerMove={onMove}
        onPointerUp={(e) => {
          dragging.current = null;
          ref.current?.releasePointerCapture(e.pointerId);
        }}
      >
        <rect className="curve-bg" x={0} y={0} width={SIZE} height={SIZE} rx={6} />
        {[0.25, 0.5, 0.75].map((g) => (
          <g key={g} className="curve-grid">
            <line x1={g * SIZE} y1={0} x2={g * SIZE} y2={SIZE} />
            <line x1={0} y1={g * SIZE} x2={SIZE} y2={g * SIZE} />
          </g>
        ))}
        <path className="curve-path" d={curvePath(curve, SIZE)} />
        {curve.points.map((p, i) => (
          <circle
            key={i}
            className="curve-knob"
            data-end={i === 0 || i === last}
            cx={p.x * SIZE}
            cy={(1 - p.y) * SIZE}
            r={7}
            onPointerDown={(e) => grab(e, i)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onChange(removeKnob(curve, i));
            }}
          />
        ))}
      </svg>
      <p className="hint">
        Click to add a knob, drag to shape, double-click to remove
        ({curve.points.length}/{MAX_KNOBS}). Dips make concentric bands.
      </p>
    </div>
  );
}
