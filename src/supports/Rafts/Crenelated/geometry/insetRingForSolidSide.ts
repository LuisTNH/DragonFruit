import * as THREE from 'three';
import { insetConvexPolygon } from './insetConvexPolygon';

/**
 * Move a ring toward the solid by `distanceMm` (holes grow outward instead of
 * shrinking) with a clamped miter, so a tight concave corner — which the
 * clearance cut can produce — cannot fold the ring over itself.
 */
export function insetRingForSolidSide(
  ring: readonly THREE.Vector2[],
  isHole: boolean,
  distanceMm: number,
): THREE.Vector2[] {
  const inset = insetConvexPolygon(ring as THREE.Vector2[], isHole ? -distanceMm : distanceMm);
  if (inset.length !== ring.length) return ring.map((p) => p.clone());

  const maxShift = Math.max(distanceMm * 4, 1e-4);
  return inset.map((point, index) => {
    const dx = point.x - ring[index].x;
    const dy = point.y - ring[index].y;
    const length = Math.hypot(dx, dy);
    if (length <= maxShift || length === 0) return point;
    const scale = maxShift / length;
    return new THREE.Vector2(ring[index].x + dx * scale, ring[index].y + dy * scale);
  });
}
