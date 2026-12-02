import * as THREE from 'three';
import { getSupportsForModel } from '@/supports/PlacementLogic/SupportModelLinker';
import { MODEL_ID_COLLECTION_KEYS, type SupportCollectionKey } from '@/supports/supportTypeRegistry';
import type { SupportState } from '@/supports/types';
import { eulerFromGlobalEuler } from '@/utils/rotation';

/**
 * What happens to supports and linked models when a model moves. The app's
 * transform handlers and `scene transform-model` both decide through here
 * (ADR-0045).
 */

type Vec3 = { x: number; y: number; z: number };

/** A model's place on the plate, in the manager's shape. */
export interface PeerTransform {
  position: THREE.Vector3;
  rotation: THREE.Euler;
  scale: THREE.Vector3;
}

/**
 * Where a linked model goes when another model of its group moves from `before`
 * to `after`: it takes the same change, added to its own transform. Pure, so the
 * manager and the CLI move a link group alike (ADR-0045).
 */
export function linkedPeerTransform({ peerBefore, before, after }: {
  peerBefore: PeerTransform;
  before: PeerTransform;
  after: PeerTransform;
}): PeerTransform {
  return {
    position: peerBefore.position.clone().add(after.position.clone().sub(before.position)),
    rotation: eulerFromGlobalEuler({
      x: peerBefore.rotation.x + after.rotation.x - before.rotation.x,
      y: peerBefore.rotation.y + after.rotation.y - before.rotation.y,
      z: peerBefore.rotation.z + after.rotation.z - before.rotation.z,
    }),
    scale: peerBefore.scale.clone().add(after.scale.clone().sub(before.scale)),
  };
}

/**
 * A link group scales by the same difference, not the same factor, so a smaller
 * peer can land on 0, which no support can follow back, or come out mirrored.
 */
export function linkedScaleBreaks(
  before: { x: number; y: number; z: number },
  after: { x: number; y: number; z: number },
): boolean {
  return (['x', 'y', 'z'] as const).some((axis) => after[axis] === 0 || Math.sign(after[axis]) !== Math.sign(before[axis]));
}

type LinkedModel = { id: string; linkGroupId?: string; transform: { scale: Vec3 } };

/**
 * Whether these moves would take a linked model that is not among them to a scale
 * that `linkedScaleBreaks` refuses. A peer follows the first update of its group, as
 * in the manager. A move that leaves the scale alone never counts, so a peer that
 * already stands wrong can still be moved. `before` is for a caller that passes its
 * own starting point instead of the model's stored transform.
 */
export function linkedUpdatesBreakScale({ models, updates }: {
  models: LinkedModel[];
  updates: Array<{ id: string; transform: { scale: Vec3 }; before?: { scale: Vec3 } }>;
}): boolean {
  const claimed = new Set(updates.map((update) => update.id));
  return updates.some((update) => {
    const model = models.find((candidate) => candidate.id === update.id);
    if (!model?.linkGroupId) return false;
    const before = (update.before ?? model.transform).scale;
    const after = update.transform.scale;
    const delta = { x: after.x - before.x, y: after.y - before.y, z: after.z - before.z };
    const peers = models.filter((peer) => peer.linkGroupId === model.linkGroupId && !claimed.has(peer.id));
    peers.forEach((peer) => claimed.add(peer.id));
    if (delta.x === 0 && delta.y === 0 && delta.z === 0) return false;
    return peers.some(({ transform: { scale } }) => linkedScaleBreaks(scale, {
      x: scale.x + delta.x,
      y: scale.y + delta.y,
      z: scale.z + delta.z,
    }));
  });
}

/** Below this a rotation or scale counts as unchanged, as in the transform panel. */
const SUPPORT_FOLLOW_EPSILON = 1e-6;

/**
 * Whether a model's supports can follow it from `before` to `after`. A move or a
 * turn about Z keeps them standing; a tilt about X or Y, or a resize, does not,
 * and the supports have to go first.
 */
export function supportsFollowTransform({ before, after }: {
  before: { rotation: Vec3; scale: Vec3 };
  after: { rotation: Vec3; scale: Vec3 };
}): boolean {
  const same = (a: number, b: number) => Math.abs(a - b) <= SUPPORT_FOLLOW_EPSILON;
  return same(before.rotation.x, after.rotation.x)
    && same(before.rotation.y, after.rotation.y)
    && same(before.scale.x, after.scale.x)
    && same(before.scale.y, after.scale.y)
    && same(before.scale.z, after.scale.z);
}

/** `supportsFollowTransform` for a gizmo drag, decided when it starts. */
export function supportsFollowGesture({ operation, axis }: {
  operation: 'move' | 'rotate' | 'scale';
  axis?: 'x' | 'y' | 'z' | 'uniform';
}): boolean {
  if (operation === 'scale') return false;
  return !(operation === 'rotate' && (axis === 'x' || axis === 'y'));
}

/** `modelIds` and every model linked to one of them: a link group moves together. */
export function modelsMovingWith({ models, modelIds }: {
  models: ReadonlyArray<{ id: string; linkGroupId?: string }>;
  modelIds: Iterable<string>;
}): string[] {
  const moving = [...new Set(modelIds)];
  const groups = new Set(models.flatMap((model) => (moving.includes(model.id) && model.linkGroupId ? [model.linkGroupId] : [])));
  const peers = models.filter((model) => model.linkGroupId && groups.has(model.linkGroupId) && !moving.includes(model.id));
  return [...moving, ...peers.map((model) => model.id)];
}

/**
 * Of `modelIds`, the ones that carry supports and how many, in the order given.
 * A transform the supports cannot follow deletes exactly these.
 */
export function supportsOfModels({ supports, modelIds }: {
  supports: Pick<SupportState, SupportCollectionKey>;
  modelIds: Iterable<string>;
}): Array<{ modelId: string; count: number }> {
  return [...new Set(modelIds)].flatMap((modelId) => {
    const ids = getSupportsForModel(supports, modelId);
    const count = MODEL_ID_COLLECTION_KEYS.reduce((total, key) => total + ids[key].length, 0);
    return count > 0 ? [{ modelId, count }] : [];
  });
}
