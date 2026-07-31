import { useCallback, useRef } from 'react';

type Props = {
  x: number;
  y: number;
  xRange: [number, number];
  yRange: [number, number];
  xLabel: string;
  yLabel: string;
  onChange: (x: number, y: number) => void;
};

/**
 * Weight on X, width on Y. One gesture instead of two sliders --
 * see PLAN.md section 5b.
 */
export function XYPad({ x, y, xRange, yRange, xLabel, yLabel, onChange }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  const nx = (x - xRange[0]) / (xRange[1] - xRange[0]);
  const ny = (y - yRange[0]) / (yRange[1] - yRange[0]);

  const handle = useCallback(
    (e: PointerEvent | React.PointerEvent) => {
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const fx = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const fy = Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height));
      onChange(
        xRange[0] + fx * (xRange[1] - xRange[0]),
        yRange[0] + fy * (yRange[1] - yRange[0]),
      );
    },
    [onChange, xRange, yRange],
  );

  const onDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    handle(e);
  };

  return (
    <div className="xypad-wrap">
      <div
        ref={ref}
        className="xypad"
        onPointerDown={onDown}
        onPointerMove={(e) => e.buttons === 1 && handle(e)}
      >
        <div className="xypad-grid" />
        <div className="xypad-dot" style={{ left: `${nx * 100}%`, bottom: `${ny * 100}%` }} />
        <span className="xypad-x">{xLabel} {Math.round(x)}</span>
        <span className="xypad-y">{yLabel} {Math.round(y)}</span>
      </div>
    </div>
  );
}
