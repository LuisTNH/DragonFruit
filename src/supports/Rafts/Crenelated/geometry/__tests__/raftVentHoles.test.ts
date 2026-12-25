import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';

import { geometryVolumeMm3 } from '@/features/printing/modelResinVolume';
import { DEFAULT_RAFT_SETTINGS } from '../../RaftDefaults';
import type { RaftSettings, SupportBaseCircle } from '../../RaftTypes';
import { raftChamferInsetMm } from '../computeRaftFootprint';
import { buildRaftFootprintMeshes, generateChamferedBaseFromPolygons } from '../generateRaftFromFootprint';
import {
  differencePolygonSets,
  offsetPolygonSet,
  pointToSegmentMm,
  polygonSetAreaMm2,
  polygonSetContains,
  ringToPolygon,
  type PolygonWithHoles,
} from '../polygonSet2d';
import { computeRaftVentHoles } from '../raftVentHoles';

/** Clipper rounds to a micrometre, so every cut boundary may sit that far off. */
const CLIPPER_TOLERANCE_MM = 0.003;

const VENTED: RaftSettings = { ...DEFAULT_RAFT_SETTINGS, ventHolesEnabled: true };

const rect = (width: number, height: number, cx = 0, cy = 0): THREE.Vector2[] => [
  new THREE.Vector2(cx - width / 2, cy - height / 2),
  new THREE.Vector2(cx + width / 2, cy - height / 2),
  new THREE.Vector2(cx + width / 2, cy + height / 2),
  new THREE.Vector2(cx - width / 2, cy + height / 2),
];

const cornerFeet = (half: number, r = 1): SupportBaseCircle[] => [
  { x: -half, y: -half, r },
  { x: half, y: -half, r },
  { x: half, y: half, r },
  { x: -half, y: half, r },
];

/** Deterministic pseudo-random feet (mulberry32). */
function scatteredFeet(seed: number, count: number, half: number): SupportBaseCircle[] {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: count }, () => ({
    x: (random() * 2 - 1) * half,
    y: (random() * 2 - 1) * half,
    r: 0.4 + random() * 1.2,
  }));
}

const centreOf = (ring: readonly THREE.Vector2[]) => {
  const box = new THREE.Box2().setFromPoints(ring as THREE.Vector2[]);
  return box.getCenter(new THREE.Vector2());
};

function distanceToRings(point: THREE.Vector2, rings: readonly (readonly THREE.Vector2[])[]): number {
  let distance = Infinity;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      distance = Math.min(distance, pointToSegmentMm(point.x, point.y, a.x, a.y, b.x, b.y));
    }
  }
  return distance;
}

const ringsOf = (polys: readonly PolygonWithHoles[]) => polys.flatMap((p) => [p.outer, ...p.holes]);

function assertWatertight(mesh: THREE.Mesh): void {
  const index = mesh.geometry.getIndex();
  assert.ok(index);
  const directed = new Map<string, number>();
  for (let i = 0; i < index.count; i += 3) {
    const tri = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    for (let e = 0; e < 3; e += 1) {
      const key = `${tri[e]}-${tri[(e + 1) % 3]}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  for (const [key, uses] of directed) {
    const [a, b] = key.split('-');
    assert.equal(uses, 1, `edge ${key} used ${uses} times`);
    assert.equal(directed.get(`${b}-${a}`), 1, `edge ${key} has no opposite`);
  }
}

/** Area of the flat triangles at `z`; a folded cap covers more than its outline does. */
function capAreaMm2(mesh: THREE.Mesh, z: number): number {
  const position = mesh.geometry.getAttribute('position');
  const index = mesh.geometry.getIndex()!;
  const zValue = Math.fround(z);
  let area = 0;
  for (let i = 0; i < index.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => index.getX(i + k));
    if ([a, b, c].some((v) => position.getZ(v) !== zValue)) continue;
    area += Math.abs(
      (position.getX(b) - position.getX(a)) * (position.getY(c) - position.getY(a))
      - (position.getX(c) - position.getX(a)) * (position.getY(b) - position.getY(a)),
    ) / 2;
  }
  return area;
}

function assertVentedPlate(circles: SupportBaseCircle[], raft: RaftSettings, clearance?: PolygonWithHoles[]) {
  const plain = buildRaftFootprintMeshes({ circles, raft: { ...raft, ventHolesEnabled: false }, clearance });
  const vented = buildRaftFootprintMeshes({ circles, raft, clearance });
  assert.ok(plain.baseMesh && vented.baseMesh);

  const vents = computeRaftVentHoles({ footprint: vented.footprint, feet: circles, raft }).flat();
  const ventArea = polygonSetAreaMm2(vents);
  const footprintArea = polygonSetAreaMm2(vented.footprint);

  assertWatertight(vented.baseMesh);
  const expected = geometryVolumeMm3(plain.baseMesh.geometry) - ventArea * raft.thickness;
  const volume = geometryVolumeMm3(vented.baseMesh.geometry);
  assert.ok(Math.abs(volume - expected) < 1e-4 * expected, `volume ${volume}, expected ${expected}`);
  const topArea = capAreaMm2(vented.baseMesh, raft.thickness);
  assert.ok(Math.abs(topArea - (footprintArea - ventArea)) < 0.02, `top cap ${topArea}`);
  const bottomArea = capAreaMm2(vented.baseMesh, 0);
  const plainBottomArea = capAreaMm2(plain.baseMesh, 0);
  assert.ok(Math.abs(bottomArea - (plainBottomArea - ventArea)) < 0.02, `bottom cap ${bottomArea}`);

  return { plain, vented, vents };
}

test('a 40 x 40 plate takes the hand-counted 5 x 5 grid', () => {
  // Centres stay 1.5 + 2 mm off the edge, so |x| <= 16.5: 0, +-6, +-12.
  const [holes] = computeRaftVentHoles({
    footprint: [ringToPolygon(rect(40, 40))],
    feet: [],
    raft: VENTED,
  });
  assert.equal(holes.length, 25);
  const xs = [...new Set(holes.map((hole) => Math.round(centreOf(hole.outer).x)))].sort((a, b) => a - b);
  assert.deepEqual(xs, [-12, -6, 0, 6, 12]);
  for (const hole of holes) {
    assert.equal(hole.outer.length, 32);
    assert.equal(hole.holes.length, 0);
  }
});

test('a hole exactly at the edge distance is kept on every side', () => {
  // 2 * (12 + 1.5 + 2) = 31 puts the outermost centres on the limit.
  const count = (size: number, cx: number) => computeRaftVentHoles({
    footprint: [ringToPolygon(rect(size, size, cx, 0.1))],
    feet: [],
    raft: VENTED,
  })[0].length;
  assert.equal(count(31, 0.1), 25);
  assert.equal(count(30.99, 0.1), 9);
});

test('each separate raft area anchors its own grid', () => {
  const footprint = [ringToPolygon(rect(20, 20, 3.3, 0)), ringToPolygon(rect(20, 20, 50.7, 7.7))];
  const holes = computeRaftVentHoles({ footprint, feet: [], raft: VENTED });
  assert.equal(holes.length, 2);
  for (const [index, centre] of [[0, [3.3, 0]], [1, [50.7, 7.7]]] as const) {
    assert.equal(holes[index].length, 9);
    assert.ok(holes[index].some((hole) => centreOf(hole.outer).distanceTo(new THREE.Vector2(...centre)) < 1e-6));
  }
});

test('whole holes keep their distance from the outline and from model cut-outs', () => {
  const footprint: PolygonWithHoles[] = [{ outer: rect(50, 40), holes: [rect(12, 9, 5, 3).reverse()] }];
  const variants: Array<Partial<RaftSettings>> = [
    {},
    { wallThickness: 1.8, thickness: 1 },
    { wallEnabled: false, wallThickness: 1.8, thickness: 1 },
    { wallEnabled: false, thickness: 2 },
  ];
  const expectedClearance = [2, 3.3, 2, 2.5];
  variants.forEach((patch, i) => {
    const raft = { ...VENTED, ...patch };
    const wall = raft.wallEnabled ? raft.wallThickness : 0;
    const clearance = Math.max(2, wall + raftChamferInsetMm(raft) + 0.5);
    assert.ok(Math.abs(clearance - expectedClearance[i]) < 1e-9);

    const holes = computeRaftVentHoles({ footprint, feet: [], raft }).flat();
    assert.ok(holes.length > 0);
    for (const hole of holes) {
      const centre = centreOf(hole.outer);
      assert.ok(polygonSetContains(footprint, centre.x, centre.y));
      const distance = distanceToRings(centre, ringsOf(footprint)) - raft.ventHoleDiameterMm / 2;
      assert.ok(distance >= clearance - 1e-5, `${distance} < ${clearance}`);
    }
  });
});

test('the plate stays closed under every foot and 0.3 mm around it', () => {
  const feet = scatteredFeet(7, 60, 22);
  const holes = computeRaftVentHoles({
    footprint: [ringToPolygon(rect(50, 50))],
    feet,
    raft: VENTED,
  }).flat();
  assert.ok(holes.some((hole) => hole.outer.length !== 32), 'some hole is cut by a foot');
  for (const foot of feet) {
    const centre = new THREE.Vector2(foot.x, foot.y);
    assert.ok(!polygonSetContains(holes, foot.x, foot.y));
    assert.ok(distanceToRings(centre, ringsOf(holes)) >= foot.r + 0.3 - CLIPPER_TOLERANCE_MM);
  }
});

test('a foot narrows the hole it touches instead of removing it', () => {
  const feet = [{ x: 1.5, y: 0, r: 0.5 }];
  const holes = computeRaftVentHoles({ footprint: [ringToPolygon(rect(10, 10))], feet, raft: VENTED }).flat();
  assert.equal(holes.length, 1);
  const area = polygonSetAreaMm2(holes);
  assert.ok(area > 5 && area < 7, `area ${area}`);
});

test('remnants are at least 0.8 mm wide and 1.5 mm2 large', () => {
  for (let seed = 1; seed <= 12; seed += 1) {
    const holes = computeRaftVentHoles({
      footprint: [ringToPolygon(rect(50, 50))],
      feet: scatteredFeet(seed, 90, 22),
      raft: { ...VENTED, ventHoleDiameterMm: 3 + (seed % 3) },
    }).flat();
    for (const hole of holes) {
      assert.ok(polygonSetAreaMm2([hole]) >= 1.5);
      const core = offsetPolygonSet([hole], -0.39, 'round');
      const regrown = offsetPolygonSet(core, 0.39 + CLIPPER_TOLERANCE_MM, 'round');
      const narrow = polygonSetAreaMm2(differencePolygonSets([hole], regrown));
      assert.ok(narrow < 0.01, `seed ${seed}: ${narrow} mm2 is narrower than 0.8 mm`);
    }
  }
});

test('a foot leaving only a sliver closes the hole', () => {
  // 3 mm hole, 2.6 mm covered: a 0.2 mm ring.
  const holes = computeRaftVentHoles({
    footprint: [ringToPolygon(rect(10, 10))],
    feet: [{ x: 0, y: 0, r: 1 }],
    raft: VENTED,
  }).flat();
  assert.deepEqual(holes, []);
});

test('a foot standing free inside a large hole keeps its own patch of plate', () => {
  const raft = { ...VENTED, ventHoleDiameterMm: 6, ventHoleSpacingMm: 12, wallEnabled: false };
  const circles = [...cornerFeet(9), { x: 0, y: 0, r: 1 }];
  const { vents } = assertVentedPlate(circles, raft);
  assert.equal(vents.length, 1);
  assert.equal(vents[0].holes.length, 1);
});

test('the order of the feet does not change the plate', () => {
  const circles = [...cornerFeet(20), ...scatteredFeet(3, 40, 19)];
  const shuffled = circles.map((_, i) => circles[(i * 7 + 5) % circles.length]);
  const [a, b] = [circles, shuffled].map((input) => buildRaftFootprintMeshes({ circles: input, raft: VENTED }).baseMesh!);
  assert.deepEqual(a.geometry.getAttribute('position').array, b.geometry.getAttribute('position').array);
  assert.deepEqual(a.geometry.getIndex()!.array, b.geometry.getIndex()!.array);
});

test('the plate is watertight and loses exactly the hole area times its thickness', () => {
  const { vents } = assertVentedPlate(cornerFeet(18.3), VENTED);
  assert.equal(vents.length, 25);

  for (let seed = 1; seed <= 15; seed += 1) {
    assertVentedPlate([...cornerFeet(20), ...scatteredFeet(seed, 5 * seed, 20)], {
      ...VENTED,
      thickness: 0.3 + (seed % 4) * 0.6,
      chamferAngle: 45 + (seed % 4) * 15,
      ventHoleDiameterMm: 2 + (seed % 5),
      ventHoleSpacingMm: 3 + (seed % 5) * 2,
    });
  }
});

test('a plate trimmed around a model takes holes too', () => {
  const clearance = [ringToPolygon(rect(12, 10, 2, 1))];
  const { vented, vents } = assertVentedPlate(cornerFeet(20), VENTED, clearance);
  assert.equal(vented.footprint[0].holes.length, 1);
  assert.ok(vents.length > 0);
});

test('hole outlines sharing a point or collinear vertices leave no open edge', () => {
  const ring = (...points: Array<[number, number]>) => points.map(([x, y]) => new THREE.Vector2(x, y));
  const touching = [
    ring([0, 0], [-2, 1], [-4, 0], [-2, -1]),
    ring([0, 0], [2, -1], [4, 0], [2, 1]),
  ];
  const collinear = [ring([-3, 0], [-2, 1], [-1, 1], [0, 1], [1, 1], [2, 0]), ring([4, 1], [6, 1], [5, 0])];
  for (const holes of [touching, collinear]) {
    const plate = { outer: rect(20, 20), holes };
    const mesh = generateChamferedBaseFromPolygons([plate], VENTED, new Set(holes));
    assertWatertight(mesh);
    assert.ok(Math.abs(capAreaMm2(mesh, VENTED.thickness) - polygonSetAreaMm2([plate])) < 1e-3);
  }
});

test('a lobe too small for its chamfer stays closed beside a vented one', () => {
  const hole = rect(3, 3).reverse();
  const plate = [{ outer: rect(20, 20), holes: [hole] }, ringToPolygon(rect(1, 1, 20, 0))];
  assertWatertight(generateChamferedBaseFromPolygons(plate, { thickness: 2, chamferAngle: 45 }, new Set([hole])));
});

test('holes stay off the mitred corners of a model cut-out at the bottom face', () => {
  const raft = { ...VENTED, thickness: 2, wallEnabled: false, ventHoleDiameterMm: 2, ventHoleSpacingMm: 3 };
  const inset = raftChamferInsetMm(raft);
  for (let shift = 0; shift < 3; shift += 0.25) {
    const cut = rect(12, 12, shift, shift);
    const holes = computeRaftVentHoles({
      footprint: [{ outer: rect(50, 50), holes: [cut.slice().reverse()] }], feet: [], raft,
    }).flat();
    assert.ok(holes.length > 0);
    const flare = rect(12 + 2 * inset, 12 + 2 * inset, shift, shift);
    for (const hole of holes) {
      assert.ok(distanceToRings(centreOf(hole.outer), [flare]) >= raft.ventHoleDiameterMm / 2 + 0.5 - 1e-5);
    }
  }
});

test('hole walls are vertical', () => {
  const { vented, vents } = assertVentedPlate(cornerFeet(18.3), VENTED);
  const position = vented.baseMesh!.geometry.getAttribute('position');
  const at = (z: number) => {
    const keys = new Set<string>();
    for (let i = 0; i < position.count; i += 1) {
      if (position.getZ(i) === z) keys.add(`${position.getX(i)},${position.getY(i)}`);
    }
    return keys;
  };
  const top = at(VENTED.thickness);
  const bottom = at(0);
  for (const point of vents.flatMap((vent) => vent.outer)) {
    const key = `${Math.fround(point.x)},${Math.fround(point.y)}`;
    assert.ok(top.has(key) && bottom.has(key));
  }
});

test('only the solid plate changes: footprint, wall and line mode stay', () => {
  const circles = cornerFeet(18.3);
  const plain = buildRaftFootprintMeshes({ circles, raft: DEFAULT_RAFT_SETTINGS });
  const vented = buildRaftFootprintMeshes({ circles, raft: VENTED });
  assert.deepEqual(vented.footprint, plain.footprint);
  assert.deepEqual(
    vented.wallMesh!.geometry.getAttribute('position').array,
    plain.wallMesh!.geometry.getAttribute('position').array,
  );
  assert.equal(buildRaftFootprintMeshes({ circles, raft: { ...VENTED, bottomMode: 'line' } }).baseMesh, null);
});

test('feet outside the footprint circles close the plate as well', () => {
  const circles = cornerFeet(18.3);
  const open = buildRaftFootprintMeshes({ circles, raft: VENTED });
  const closed = buildRaftFootprintMeshes({ circles, raft: VENTED, feet: [{ x: 0, y: 0, r: 1.5 }] });
  assert.deepEqual(closed.footprint, open.footprint);
  const lost = geometryVolumeMm3(closed.baseMesh!.geometry) - geometryVolumeMm3(open.baseMesh!.geometry);
  assert.ok(Math.abs(lost - polygonSetAreaMm2(computeRaftVentHoles({
    footprint: [ringToPolygon(rect(10, 10))], feet: [], raft: VENTED,
  }).flat()) * VENTED.thickness) < 1e-3);
});
