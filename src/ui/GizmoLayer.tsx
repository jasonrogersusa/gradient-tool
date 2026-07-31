import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Curve } from '../data/curve';

export type MeshPoint = { x: number; y: number };

/**
 * A rounded box, not a circle. Half-extents are in height units so a region
 * keeps its proportions across frame aspects; `round` is a fraction of the
 * shorter half-extent, so round=1 with hx==hy is exactly a circle.
 */
export type Region = {
  id: number;
  x: number; y: number;
  hx: number; hy: number;
  round: number;
  rot: number; // radians, screen space (y down)
  curve: Curve;
  /** MESH_N^2 offsets in this region's own local frame, height units. */
  mesh: MeshPoint[];
  /** Sprayed regions take their influence from a mask; the box is only the
      frame the warp mesh lives in. */
  spray: boolean;
  /** Sprayed mask offset, applied when compositing the atlas so a painted
      region can be dragged after the fact. */
  mx: number; my: number;
  /** While true a sprayed region's box auto-fits the ink. Resizing it by hand
      turns this off, so the mesh frame can be pushed past the sprayed area
      and stay there. */
  fitted: boolean;
};

type Rect = { x: number; y: number; w: number; h: number };
type Mode = 'move' | 'size' | 'round' | 'rot';
/** ox/oy keep the grab point fixed under the cursor instead of snapping. */
type Drag = { id: number; mode: Mode; ox: number; oy: number };
type Draw = { x0: number; y0: number; id: number };

type Props = {
  frameRef: RefObject<HTMLElement>;
  regions: Region[];
  selected: number | null;
  max: number;
  brushOn: boolean;
  brush: number;
  meshN: number;
  onSelect: (id: number | null) => void;
  onUpdate: (id: number, patch: Partial<Region>) => void;
  onAdd: (r: Omit<Region, 'id' | 'curve' | 'mesh' | 'spray' | 'mx' | 'my' | 'fitted'>) => number;
  onDelete: (id: number) => void;
  onMesh: (id: number, index: number, p: MeshPoint) => void;
  onSpray: (x: number, y: number, first: boolean, dt: number) => void;
  onBeginEdit: (tag: string) => void;
};

const rot = (x: number, y: number, a: number) => ({
  x: x * Math.cos(a) - y * Math.sin(a),
  y: x * Math.sin(a) + y * Math.cos(a),
});

export function GizmoLayer({
  frameRef, regions, selected, max, brushOn, brush, meshN,
  onSelect, onUpdate, onAdd, onDelete, onMesh, onSpray, onBeginEdit,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const draw = useRef<Draw | null>(null);
  const meshDrag = useRef<number | null>(null);
  const spraying = useRef(false);
  const sprayPoint = useRef<{ x: number; y: number } | null>(null);
  const sprayFrame = useRef<number | null>(null);
  const sprayTime = useRef(0);
  const pending = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const frame = frameRef.current;
    const host = hostRef.current;
    if (!frame || !host) return;
    const measure = () => {
      const f = frame.getBoundingClientRect();
      const h = host.getBoundingClientRect();
      setRect({ x: f.left - h.left, y: f.top - h.top, w: f.width, h: f.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(frame);
    ro.observe(host);
    return () => ro.disconnect();
  }, [frameRef]);

  useEffect(() => () => {
    if (sprayFrame.current !== null) cancelAnimationFrame(sprayFrame.current);
  }, []);

  if (!rect) return <div ref={hostRef} className="gizmo-host" />;

  const at = (e: React.PointerEvent) => {
    const host = hostRef.current!.getBoundingClientRect();
    return {
      x: (e.clientX - host.left - rect.x) / rect.w,
      y: (e.clientY - host.top - rect.y) / rect.h,
    };
  };

  const local = (p: { x: number; y: number }, r: Region) => {
    const dx = (p.x - r.x) * (rect.w / rect.h);
    const dy = p.y - r.y;
    return rot(dx, dy, -r.rot);
  };

  const meshRest = (r: Region, i: number) => ({
    x: ((i % meshN) / (meshN - 1) * 2 - 1) * r.hx,
    y: (Math.floor(i / meshN) / (meshN - 1) * 2 - 1) * r.hy,
  });

  const px = (r: Region) => ({
    cx: rect.x + r.x * rect.w,
    cy: rect.y + r.y * rect.h,
    hx: r.hx * rect.h,
    hy: r.hy * rect.h,
    rr: r.round * Math.min(r.hx, r.hy) * rect.h,
    deg: (r.rot * 180) / Math.PI,
  });

  const onPointerMove = (e: React.PointerEvent) => {
    const p = at(e);
    if (brushOn) setCursor(p);

    if (spraying.current) {
      sprayPoint.current = p;
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - sprayTime.current) / 1000));
      sprayTime.current = now;
      onSpray(p.x, p.y, false, dt);
      return;
    }

    if (meshDrag.current !== null) {
      const i = meshDrag.current;
      const r = regions.find((x) => x.id === selected);
      if (r) {
        const l = local(p, r);
        const rest = meshRest(r, i);
        onMesh(r.id, i, { x: l.x - rest.x, y: l.y - rest.y });
      }
      return;
    }

    // Promote a press to a draw only once it has actually travelled, so a
    // stray click can never spawn a region.
    if (pending.current && !draw.current) {
      const start = pending.current;
      if (Math.hypot(p.x - start.x, p.y - start.y) > 0.012) {
        pending.current = null;
        if (regions.length < max) {
          onBeginEdit('add');
          const id = onAdd({ x: start.x, y: start.y, hx: 0.02, hy: 0.02, round: 0.4, rot: 0 });
          draw.current = { x0: start.x, y0: start.y, id };
        }
      }
    }

    if (draw.current) {
      const d = draw.current;
      onUpdate(d.id, {
        x: (d.x0 + p.x) / 2,
        y: (d.y0 + p.y) / 2,
        hx: Math.max(0.02, (Math.abs(p.x - d.x0) / 2) * (rect.w / rect.h)),
        hy: Math.max(0.02, Math.abs(p.y - d.y0) / 2),
      });
      return;
    }

    const d = drag.current;
    if (!d) return;
    const r = regions.find((x) => x.id === d.id);
    if (!r) return;

    if (d.mode === 'move') {
      const nx = p.x + d.ox;
      const ny = p.y + d.oy;
      // A sprayed mask moves with its box via an atlas offset.
      const patch: Partial<Region> = r.spray
        ? { x: nx, y: ny, mx: r.mx + (nx - r.x), my: r.my + (ny - r.y) }
        : { x: nx, y: ny };
      onUpdate(d.id, patch);
    } else if (d.mode === 'size') {
      const l = local(p, r);
      onUpdate(d.id, {
        hx: Math.max(0.02, Math.abs(l.x)),
        hy: Math.max(0.02, Math.abs(l.y)),
        fitted: false,
      });
    } else if (d.mode === 'round') {
      const l = local(p, r);
      const lim = Math.min(r.hx, r.hy);
      onUpdate(d.id, { round: Math.min(1, Math.max(0, (r.hx - l.x) / (lim || 1e-4))) });
    } else {
      const dx = (p.x - r.x) * (rect.w / rect.h);
      const dy = p.y - r.y;
      onUpdate(d.id, { rot: Math.atan2(dy, dx) + Math.PI / 2 });
    }
  };

  const end = (e: React.PointerEvent) => {
    if (pending.current) onSelect(null);
    pending.current = null;
    drag.current = null;
    draw.current = null;
    meshDrag.current = null;
    spraying.current = false;
    sprayPoint.current = null;
    if (sprayFrame.current !== null) cancelAnimationFrame(sprayFrame.current);
    sprayFrame.current = null;
    if (hostRef.current?.hasPointerCapture(e.pointerId)) {
      hostRef.current.releasePointerCapture(e.pointerId);
    }
  };

  const grab = (e: React.PointerEvent, r: Region, mode: Mode) => {
    e.stopPropagation();
    hostRef.current?.setPointerCapture(e.pointerId);
    onBeginEdit(`region:${r.id}:${mode}`);
    const p = at(e);
    drag.current = { id: r.id, mode, ox: r.x - p.x, oy: r.y - p.y };
    onSelect(r.id);
  };

  const onBackgroundDown = (e: React.PointerEvent) => {
    const p = at(e);

    if (brushOn) {
      hostRef.current?.setPointerCapture(e.pointerId);
      onBeginEdit('spray');
      spraying.current = true;
      sprayPoint.current = p;
      sprayTime.current = performance.now();
      onSpray(p.x, p.y, true, 1 / 60);
      const tick = (now: number) => {
        if (!spraying.current || !sprayPoint.current) return;
        const dt = Math.min(0.05, Math.max(0.001, (now - sprayTime.current) / 1000));
        sprayTime.current = now;
        onSpray(sprayPoint.current.x, sprayPoint.current.y, false, dt);
        sprayFrame.current = requestAnimationFrame(tick);
      };
      sprayFrame.current = requestAnimationFrame(tick);
      return;
    }

    const inFrame = p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
    if (!inFrame) {
      onSelect(null);
      return;
    }
    hostRef.current?.setPointerCapture(e.pointerId);
    pending.current = p;
  };

  return (
    <div
      ref={hostRef}
      className="gizmo-host"
      data-brush={brushOn || undefined}
      onPointerDown={onBackgroundDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onPointerLeave={() => setCursor(null)}
    >
      <svg className="gizmo-svg">
        {regions.map((r) => {
          const g = px(r);
          const on = r.id === selected;
          const spin = `rotate(${g.deg} ${g.cx} ${g.cy})`;
          return (
            <g key={r.id} className="gizmo" data-on={on} data-hover={r.id === hover}>
              <g transform={spin}>
                {/* Body: selecting and moving works anywhere inside the shape,
                    not only on a small centre dot. */}
                <rect
                  className="body"
                  x={g.cx - g.hx} y={g.cy - g.hy}
                  width={g.hx * 2} height={g.hy * 2}
                  rx={g.rr} ry={g.rr}
                  onPointerDown={(e) => !brushOn && grab(e, r, 'move')}
                  onPointerEnter={() => setHover(r.id)}
                  onPointerLeave={() => setHover((h) => (h === r.id ? null : h))}
                />
                <rect
                  className="box"
                  x={g.cx - g.hx} y={g.cy - g.hy}
                  width={g.hx * 2} height={g.hy * 2}
                  rx={g.rr} ry={g.rr}
                />
                {on && !brushOn && (
                  <>
                    <line className="stem" x1={g.cx} y1={g.cy - g.hy} x2={g.cx} y2={g.cy - g.hy - 26} />
                    <circle
                      className="handle rot" cx={g.cx} cy={g.cy - g.hy - 26} r={6}
                      onPointerDown={(e) => grab(e, r, 'rot')}
                    />
                    {/* Size is live for sprayed regions too: their box is only
                        the mesh frame, so widening it is how the mesh reaches
                        past what was painted. */}
                    <rect
                      className="handle size"
                      x={g.cx + g.hx - 5} y={g.cy + g.hy - 5} width={10} height={10}
                      onPointerDown={(e) => grab(e, r, 'size')}
                    />
                    {!r.spray && (
                      <circle
                        className="handle round" cx={g.cx + g.hx - g.rr} cy={g.cy - g.hy} r={5}
                        onPointerDown={(e) => grab(e, r, 'round')}
                      />
                    )}
                  </>
                )}
              </g>


              {on && !brushOn && (
                <g
                  className="kill"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    onBeginEdit('delete');
                    onDelete(r.id);
                  }}
                >
                  <circle cx={g.cx + g.hx + 14} cy={g.cy - g.hy - 14} r={8} />
                  <path
                    d={`M ${g.cx + g.hx + 11} ${g.cy - g.hy - 17} l 6 6
                        M ${g.cx + g.hx + 17} ${g.cy - g.hy - 17} l -6 6`}
                  />
                </g>
              )}
            </g>
          );
        })}

        {brushOn && cursor && (
          <circle
            className="brush"
            cx={rect.x + cursor.x * rect.w}
            cy={rect.y + cursor.y * rect.h}
            r={brush * rect.h}
          />
        )}
      </svg>
    </div>
  );
}
