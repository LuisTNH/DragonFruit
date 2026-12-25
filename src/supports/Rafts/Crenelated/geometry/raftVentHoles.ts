import * as THREE from 'three';
import type { RaftSettings, SupportBaseCircle } from '../RaftTypes';
import { raftChamferInsetMm } from './computeRaftFootprint';
import { insetRingForSolidSide } from './insetRingForSolidSide';
import {
  buildClearanceEdgeGrid,
  differencePolygonSets,
  gridSegmentBlocked,
  offsetPolygonSet,
  polygonSetAreaMm2,
  polygonSetContains,
  ringToPolygon,
  type PolygonWithHoles,
} from './polygonSet2d';

/**
 * Vent holes through the solid raft plate: a square grid of circles per raft
 * area, minus the support feet. A foot only narrows the holes it touches, so a
 * densely supported raft still vents.
 */

const HOLE_SEGMENTS = 32;
const FOOT_SEGMENTS = 64;
const MIN_EDGE_DISTANCE_MM = 2;
const EDGE_RESERVE_MM = 0.5;
const FOOT_CLEARANCE_MM = 0.3;
/** Anything narrower than twice this closes. */
const OPENING_RADIUS_MM = 0.4;
const MIN_HOLE_AREA_MM2 = 1.5;
/** Keeps float noise from dropping the holes on one side of a symmetric plate. */
const GRID_EPS_MM = 1e-6;

function circleRing(x: number, y: number, radius: number, segments: number): THREE.Vector2[] {
  return Array.from({ length: segments }, (_, i) => {
    const angle = (i / segments) * Math.PI * 2;
    return new THREE.Vector2(x + radius * Math.cos(angle), y + radius * Math.sin(angle));
  });
}

/** Circumscribed, so the clearance also holds at the middle of each side. */
function footPolygon(foot: SupportBaseCircle): PolygonWithHoles {
  const radius = (foot.r + FOOT_CLEARANCE_MM) / Math.cos(Math.PI / FOOT_SEGMENTS);
  return ringToPolygon(circleRing(foot.x, foot.y, radius, FOOT_SEGMENTS));
}

/** What the feet leave of a hole, without the parts too small to stay open. */
function cutFeet(hole: PolygonWithHoles, feet: readonly SupportBaseCircle[]): PolygonWithHoles[] {
  const open = differencePolygonSets([hole], feet.map(footPolygon));
  const core = offsetPolygonSet(open, -OPENING_RADIUS_MM, 'round');
  return offsetPolygonSet(core, OPENING_RADIUS_MM, 'round')
    .filter((part) => polygonSetAreaMm2([part]) >= MIN_HOLE_AREA_MM2);
}

/** The vent holes of each footprint polygon, in the footprint's order. */
export function computeRaftVentHoles(args: {
  footprint: readonly PolygonWithHoles[];
  feet: readonly SupportBaseCircle[];
  raft: RaftSettings;
}): PolygonWithHoles[][] {
  const { footprint, raft } = args;
  const radius = raft.ventHoleDiameterMm / 2;
  const spacing = raft.ventHoleSpacingMm;
  const wall = raft.wallEnabled ? Math.max(0, raft.wallThickness) : 0;
  const inset = raftChamferInsetMm(raft);
  const edgeDistance = radius + Math.max(MIN_EDGE_DISTANCE_MM, wall + inset + EDGE_RESERVE_MM);
  // Sorted so that the cut does not depend on the order the supports were placed in.
  const feet = [...args.feet].sort((a, b) => a.x - b.x || a.y - b.y || a.r - b.r);

  return footprint.map((poly) => {
    // The chamfer is mitred, so at a corner of a model cut-out the bottom outline
    // reaches further into the plate than the inset itself.
    const bottom: PolygonWithHoles = {
      outer: insetRingForSolidSide(poly.outer, false, inset),
      holes: poly.holes.map((hole) => insetRingForSolidSide(hole, true, inset)),
    };
    const edges = buildClearanceEdgeGrid([poly]);
    const bottomEdges = buildClearanceEdgeGrid([bottom]);
    if (!edges || !bottomEdges) return [];

    const box = new THREE.Box2().setFromPoints(poly.outer);
    const center = box.getCenter(new THREE.Vector2());
    const size = box.getSize(new THREE.Vector2());
    const stepsX = Math.floor((size.x / 2 - edgeDistance + GRID_EPS_MM) / spacing);
    const stepsY = Math.floor((size.y / 2 - edgeDistance + GRID_EPS_MM) / spacing);

    const holes: PolygonWithHoles[] = [];
    for (let iy = -stepsY; iy <= stepsY; iy += 1) {
      for (let ix = -stepsX; ix <= stepsX; ix += 1) {
        const x = center.x + ix * spacing;
        const y = center.y + iy * spacing;
        if (!polygonSetContains([poly], x, y) || !polygonSetContains([bottom], x, y)) continue;
        if (gridSegmentBlocked(edges, x, y, x, y, edgeDistance - GRID_EPS_MM)) continue;
        if (gridSegmentBlocked(bottomEdges, x, y, x, y, radius + EDGE_RESERVE_MM - GRID_EPS_MM)) continue;

        const hole = ringToPolygon(circleRing(x, y, radius, HOLE_SEGMENTS));
        const touching = feet.filter(
          (foot) => Math.hypot(foot.x - x, foot.y - y) < radius + foot.r + FOOT_CLEARANCE_MM,
        );
        if (touching.length === 0) holes.push(hole);
        else holes.push(...cutFeet(hole, touching));
      }
    }
    return holes;
  });
}

/**
 * The plate with its vent holes cut out, and the rings whose walls are vertical.
 * A foot standing free inside a hole keeps its patch of plate as an own polygon.
 */
export function cutRaftVentHoles(
  footprint: readonly PolygonWithHoles[],
  ventHoles: readonly PolygonWithHoles[][],
): { plate: PolygonWithHoles[]; verticalRings: Set<readonly THREE.Vector2[]> } {
  const all = ventHoles.flat();
  return {
    plate: [
      ...footprint.map((poly, i) => ({
        outer: poly.outer,
        holes: [...poly.holes, ...ventHoles[i].map((hole) => hole.outer)],
      })),
      ...all.flatMap((hole) => hole.holes.map(ringToPolygon)),
    ],
    verticalRings: new Set(all.flatMap((hole) => [hole.outer, ...hole.holes])),
  };
}
