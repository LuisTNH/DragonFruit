# Raft Geometry

DragonFruit raft generation produces a sacrificial base derived from support roots.

## Geometry pipeline

1. Group the support roots into clusters a model standing on the plate separates
   (see [Model clearance](#model-clearance)).
2. Compute a footprint per cluster from its circles (convex hull + margin).
3. Cut whatever the model still covers out of those footprints.
4. Generate the chamfered base plate, with vent holes if they are switched on.
5. Optionally generate a perimeter wall (crenelated where configured).

## Design intent

- Improve adhesion and support network stability.
- Ease removal via chamfer profile.
- Reduce suction issues with perimeter gap strategy.
- Keep the raft material-efficient while still forming a stable base.
- Never let the raft run through a model that rests on the plate.

## Model clearance

A model dropped onto the plate occupies the same volume the raft wants to fill, so
the raft is trimmed where the model stands:

> raft = hull(support roots, margin) − dilate(model plate footprint over the raft
> band, **1 mm**)

- **The band, not the contact patch.** The band runs from the plate (Z = 0) to the
  top of the raft material (`raftBandTopMm`: plate/beam height plus the wall). A
  ball resting on the plate touches it at a point, but over a 2 mm raft its lower
  cap widens by millimetres — cutting only the contact patch would leave the raft
  buried in the ball's flank. `collectModelPlateFootprint` unions the model's
  triangles *inside the band*, projected to XY, so concave and multi-lobed contact
  (two feet, a ring-shaped base) is handled exactly.
- **1 mm is a hard rule**, not a setting: `MODEL_PLATE_CLEARANCE_MM` in
  `modelPlateFootprint.ts`. It is applied by dilating the cut region
  (`inflateModelPlateClearance`), which grows the outside of the footprint and
  shrinks any hole inside it — the raft still keeps 1 mm from a ring-shaped
  contact patch's inner wall.
- **All visible models count.** A raft belongs to one model's supports but has to
  clear every model on the plate, so every call site passes the same visible-model
  list. Preview, export and slice must agree or the printed raft differs from the
  viewport.
- **The model separates rafts, it does not bridge them.** Roots land in one
  cluster only when the line between them clears the model
  (`clusterCirclesAroundClearance`), so two clusters on opposite sides of a model
  get one raft each instead of one raft wrapping around it. Whatever a single
  cluster's hull still covers — roots ringed around a model leave no pair to
  split them — is cut out as before.
- **Line mode drops the beams instead.** A beam whose line would pass through the
  model is never drawn (`filterLineRaftEdges`): cutting it would leave severed
  ends that have to be closed up again, and the two clusters should read as two
  clusters. A beam passing within half a beam width of the clearance counts as in
  the way, since its own width would overlap it.

## Vent holes

Holes through the solid plate let resin drain and relieve suction. They are off by
default (`ventHolesEnabled`) and exist only in the `solid` bottom mode. The
footprint, the wall and line mode never change.

| Setting | Default | Range |
|---|---|---|
| `ventHoleDiameterMm` | 3 | 2 to 10 |
| `ventHoleSpacingMm` (centre to centre) | 6 | diameter + 1 to 30 |

`normalizeRaftSettings` in `RaftState.ts` fills in and clamps the values, so raft
settings stored without them still load.

- **Grid.** Square and axis-aligned, one per footprint polygon, with a grid point at
  the centre of that polygon's bounding box. The feet are sorted before they cut, so
  the order the supports were placed in does not matter.
- **Edge.** A hole exists only if its whole circle keeps `max(2, wall thickness +
  chamfer inset + 0.5)` mm from the outline and from every model cut-out (the wall
  counts only when it is on). It also keeps 0.5 mm from the plate's bottom outline:
  the chamfer is mitred, so a corner of a cut-out reaches further there than the inset.
- **Feet.** Every support foot plus 0.3 mm is subtracted. A foot narrows the holes it
  touches instead of removing them, so a densely supported raft still vents. A small
  foot in the middle of a large hole keeps a separate patch of plate.
- **Remnants.** What a foot leaves is opened with a 0.4 mm disc, which closes
  everything narrower than 0.8 mm. Parts under 1.5 mm² are dropped.
- **Walls are vertical.** Holes in a `PolygonWithHoles` normally flare toward the
  bottom to clear a model. `generateChamferedBaseFromPolygons` keeps the rings passed
  as `verticalRings` straight and triangulates the bottom cap of such a plate on its own.

`computeRaftVentHoles` returns the holes per footprint polygon and `cutRaftVentHoles`
turns them into the plate that `buildRaftFootprintMeshes` hands to the generator.

A type with an inline root (a stump) has no `Roots` record, so the exporter, the slicer
and the resin estimate do not see it in the footprint circles. They pass such bases as
`feet`, which keeps the plate closed under them without changing the footprint.

Triangulation grows faster than linearly with the number of holes. A 200 × 120 mm
raft at the default spacing has about 600 holes; small holes at a tight spacing on a
raft that size reach several thousand and stall the viewport.

## Where it lives

| File | Role |
|---|---|
| `src/supports/Rafts/Crenelated/geometry/modelPlateFootprint.ts` | `collectModelPlateFootprint` (band footprint in world XY, unioned across models), `MODEL_PLATE_CLEARANCE_MM`, per-geometry bottom-triangle index and transform caches |
| `src/supports/Rafts/Crenelated/geometry/polygonRaster2d.ts` | `rasterizePolygonsToRegion` — the polygon soup (one polygon per triangle) into simple nested rings, on a grid |
| `src/supports/Rafts/Crenelated/geometry/polygonSet2d.ts` | Clipper-backed set algebra: `PolygonWithHoles`, `unionPolygonSets`, `differencePolygonSets`, `offsetPolygonSet`, `polygonsFromPolyTree`, `polygonSetToShapes`, `polygonSetAreaMm2` |
| `src/supports/Rafts/Crenelated/geometry/computeRaftFootprint.ts` | `computeRaftFootprintPolygons` (hull minus clearance), `inflateModelPlateClearance`, `raftSolidHeightMm`, `raftChamferInsetMm`, `raftDynamicMarginMm`, `raftBandTopMm`, `raftWallBaseHeightMm` |
| `src/supports/Rafts/Crenelated/geometry/generateRaftFromFootprint.ts` | `buildRaftFootprintMeshes` (the shared seam: footprint + base + wall), `generateChamferedBaseFromPolygons`, `generateWallFromPolygons`, `isUntrimmedFootprint` |
| `src/supports/Rafts/Crenelated/geometry/raftVentHoles.ts` | `computeRaftVentHoles`, `cutRaftVentHoles` |
| `src/supports/Rafts/Crenelated/geometry/insetRingForSolidSide.ts` | `insetRingForSolidSide` — the chamfer inset with a clamped miter, shared by the base and the vent holes |
| `src/supports/Rafts/Crenelated/geometry/offsetRingResolvingFolds.ts` | `offsetRingResolvingFolds` — offset of a concave ring that keeps one point per vertex, for the crenelated wall |
| `src/supports/Rafts/Crenelated/geometry/generateUnionedLineRaftMesh.ts` | line-mode beam network; `filterLineRaftEdges` drops the beams the model is in the way of |

`buildRaftFootprintMeshes` / `computeRaftFootprintPolygons` are reached from the
viewport (`RaftRenderer`, `LineRaftRenderer`, `RaftProxyMeshLayer` via
`ModelAttachedSupportLayer`), the exporter (`ExportManager.exportScene`), the
slicer (`buildSupportAndRaftWorldTriangles` in `features/slicing/rasterLayerZipExport.ts`)
and the resin estimate (`computeSupportAndRaftResinMl` in
`src/features/printing/supportResinVolume.ts`, through `buildRaftMeshesForCircles`).

`buildRaftMeshesForCircles` is the one place that assembles a cluster's raft meshes —
base or line beams, then wall. The exporter slices them and the estimate measures
their volume, so neither can hold a private idea of what the raft prints. Line mode's
beams live there too; they used to be built inline in the exporter.

## Constraints

- **Untrimmed footprints keep the original generators.** A footprint that is still
  one convex ring (`isUntrimmedFootprint`) goes through `generateChamferedBase`,
  `generateCrenelatedWallManual` and `generatePerimeterWall` unchanged, so scenes
  whose models are lifted off the plate render exactly as before. Only a trimmed
  set (holes or several lobes) or a plate with vent holes reaches the set-aware
  builders. A cut that only
  notches the ring leaves it single but concave; the wall then switches to
  `offsetRingResolvingFolds` (see below), and a convex hull never does.
- **Trimmed walls follow outer rings only.** The clearance cut is not the raft's
  perimeter; the base closes that face with its own side wall.
- **The clearance cut can fold a miter.** `insetRingForSolidSide` clamps the
  chamfer miter so a tight concave corner cannot turn the ring inside out. The
  crenelated wall needs its inner and top rings paired vertex for vertex with the
  outer one, so for a concave outer ring it offsets with `offsetRingResolvingFolds`,
  which collapses the cut's edges shorter than the offset to a point. The convex
  inset folded there, and the whole wall fell back to a plain one without its lip
  or drain channels.
- **The cut region is a raster superset.** Unioning the band's triangles with
  Clipper took over a second on a model standing on the plate — a frozen frame on
  load — so `rasterizePolygonsToRegion` draws them on a grid instead. The grid
  reports the region up to a cell larger than it is (0.05–0.25 mm, chosen from the
  footprint size), which only ever *adds* clearance, and simplifies the traced
  boundary so it does not look stepped. A feature thinner than one cell can be
  missed, which for a raft that keeps a millimetre of daylight is not visible.
- **A support root inside the cut loses its raft patch.** The raft cannot both
  clear the model and hold a root that sits under it; the clearance wins.
- **Cost.** `collectModelPlateFootprint` rejects models whose bounding box stays
  above the band, indexes each remaining geometry's bottom triangles once, and
  caches both the local footprint (per scale and band) and the world one (per
  transform). A plate-touching model costs tens of milliseconds the first time and
  nothing afterwards; a model turned only about Z reuses its local footprint.
- `filterLineRaftEdges` is applied by every line-raft caller (viewport, preview,
  exporter, slicer) before `generateUnionedLineRaftMesh` builds the network, so the
  fallback that draws one beam per edge is filtered too.
- The chamfered branch of `generateUnionedLineRaftMesh` (`chamferAngleDeg`) has no
  caller in the app; it now delegates to `generateChamferedBaseFromPolygons`.

## Validation

- No NaN vertices.
- Correct winding and normals.
- Watertight output for export paths: `generateChamferedBaseFromPolygons` builds
  closed shells (every edge shared by two triangles), covered by
  `geometry/__tests__/raftPlateClearance.test.ts`.
- Vent holes: watertight plate, volume lower by exactly hole area times thickness, and
  the distances above, covered by `geometry/__tests__/raftVentHoles.test.ts`.
- The trimmed raft never intersects the model it clears, asserted with
  point-to-triangle distances in the same test file.

## Related pages

- `docs/dev/slicing-engine/index.md` — the raft reaches the print through the same
  world-triangle buffer as the supports.
- `docs/dev/support-system.md` — support roots, the source of the hull.
