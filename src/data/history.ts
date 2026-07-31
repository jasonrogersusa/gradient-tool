import { MASK_TILE } from '../gl/engine';
import type { Region } from '../ui/GizmoLayer';
import type { Extent } from './spray';

/**
 * Undo covers regions AND their sprayed masks. Masks live outside React state
 * (they are mutable canvases), so a snapshot has to copy them explicitly or
 * undoing a spray stroke would appear to do nothing.
 */
export type Snapshot = {
  regions: Region[];
  masks: Map<number, HTMLCanvasElement>;
  extents: Map<number, Extent>;
  params: Record<string, unknown>;
};

function copyCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = MASK_TILE;
  c.height = MASK_TILE;
  c.getContext('2d')!.drawImage(src, 0, 0);
  return c;
}

export function snapshot(
  regions: Region[],
  masks: Map<number, HTMLCanvasElement>,
  extents: Map<number, Extent>,
  params: Record<string, unknown>,
): Snapshot {
  const copied = new Map<number, HTMLCanvasElement>();
  masks.forEach((m, id) => copied.set(id, copyCanvas(m)));
  return {
    // Deep enough: curve points and mesh offsets are replaced wholesale by the
    // editors, but cloning them keeps a restored snapshot independent.
    regions: regions.map((r) => ({
      ...r,
      curve: { points: r.curve.points.map((p) => ({ ...p })) },
      mesh: r.mesh.map((p) => ({ ...p })),
    })),
    masks: copied,
    extents: new Map([...extents].map(([id, e]) => [id, { ...e }])),
    params: { ...params },
  };
}

const LIMIT = 60;

export class History {
  private past: Snapshot[] = [];
  private future: Snapshot[] = [];
  private lastTag = '';
  private lastAt = 0;

  /**
   * Call immediately BEFORE a change. Repeated calls with the same tag inside
   * the coalesce window collapse into one entry, so dragging a node or a
   * slider is a single undo step rather than hundreds.
   */
  push(tag: string, take: () => Snapshot, coalesceMs = 600): void {
    const now = performance.now();
    if (this.lastTag === tag && now - this.lastAt < coalesceMs) {
      this.lastAt = now;
      return;
    }
    this.past.push(take());
    if (this.past.length > LIMIT) this.past.shift();
    this.future = [];
    this.lastTag = tag;
    this.lastAt = now;
  }

  undo(take: () => Snapshot): Snapshot | null {
    const prev = this.past.pop();
    if (!prev) return null;
    this.future.push(take());
    this.lastTag = '';
    return prev;
  }

  redo(take: () => Snapshot): Snapshot | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push(take());
    this.lastTag = '';
    return next;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }
}
