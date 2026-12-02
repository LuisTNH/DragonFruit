import * as THREE from 'three';

import {
  linkedPeerTransform,
  linkedScaleBreaks,
  modelsMovingWith,
  supportsFollowTransform,
  supportsOfModels,
} from '../../src/features/scene/modelTransformRule';
import type { VoxlDocumentV1, VoxlModelEntry } from '../../src/features/scene/voxl/types';
import { migrateLegacySupportPayload } from '../../src/supports/importMigrations';
import { payloadRecords, withoutModelSupports } from '../../src/supports/PlacementLogic/SupportModelLinker';
import { withModelSupportsTransformed } from '../../src/supports/modelSupportPayload';
import { eulerFromGlobalEuler } from '../../src/utils/rotation';
import { transformProblem } from './transformLimits';

/** `scene transform-model` on a loaded document, apart from the CLI entry point so tests can call it. */

type Vec3 = { x: number; y: number; z: number };

/** A file's model transform as the math objects the support rule reads. */
function threeTransform(t: Pick<VoxlModelEntry['transform'], 'position' | 'rotation' | 'scale'>) {
  return {
    position: new THREE.Vector3(t.position.x, t.position.y, t.position.z),
    rotation: eulerFromGlobalEuler(t.rotation),
    scale: new THREE.Vector3(t.scale.x, t.scale.y, t.scale.z),
  };
}

/**
 * Moves a model, its link group and their supports, as the app does; throws and
 * leaves `doc` as it was when the move is refused. A tilt or resize the supports
 * cannot follow deletes them only with `deleteSupports`, the app's "Delete &
 * Continue". A plate lock lives in the session rather than the file, so there is
 * none to honour. Returns how many supports were deleted, counted as the app's
 * dialog counts them (knots and the rest of the cascade go too).
 */
export function transformModelInDocument({ doc, modelId, target, deleteSupports = false }: {
  doc: VoxlDocumentV1;
  modelId: string;
  target: { position?: Vec3; rotation?: Vec3; scale?: Vec3 };
  deleteSupports?: boolean;
}): { deletedSupports: number } {
  const model = doc.models.find((m) => m.id === modelId);
  if (!model) throw new Error(`Model '${modelId}' not found`);

  const next = {
    position: target.position ?? model.transform.position,
    rotation: target.rotation ?? model.transform.rotation,
    scale: target.scale ?? model.transform.scale,
  };
  const targetProblem = transformProblem(next);
  if (targetProblem) throw new Error(`transform-model: ${targetProblem}`);
  const startProblem = transformProblem(model.transform);
  if (startProblem) throw new Error(`Model '${modelId}' cannot move from where the file has it: ${startProblem}`);

  const before = threeTransform(model.transform);
  const after = threeTransform(next);
  const peerIds = modelsMovingWith({ models: doc.models, modelIds: [modelId] }).slice(1);
  const moves = [
    { entry: model, before, after },
    ...peerIds.map((peerId) => {
      const peer = doc.models.find((m) => m.id === peerId)!;
      const peerBefore = threeTransform(peer.transform);
      return { entry: peer, before: peerBefore, after: linkedPeerTransform({ peerBefore, before, after }) };
    }),
  ];
  for (const { entry, before: from, after: to } of moves) {
    if (entry !== model && linkedScaleBreaks(from.scale, to.scale)) {
      throw new Error(`--scale would take linked model '${entry.id}' to 0 or flip it: a link group moves by the same change`);
    }
    const peerProblem = transformProblem(entry.transform) ?? transformProblem(to);
    if (entry !== model && peerProblem) throw new Error(`Linked model '${entry.id}' cannot move: ${peerProblem}`);
  }

  let supports = doc.supports;
  let deletedSupports = 0;
  if (!supportsFollowTransform({ before: model.transform, after: next })) {
    const supported = supportsOfModels({
      supports: payloadRecords(migrateLegacySupportPayload(supports)),
      modelIds: moves.map(({ entry }) => entry.id),
    });
    const count = supported.reduce((total, entry) => total + entry.count, 0);
    if (supported.length > 0 && !deleteSupports) {
      const names = supported.map((entry) => `'${entry.modelId}'`).join(', ');
      throw new Error(
        `--rotate about X or Y and --scale invalidate supports: ${count} on ${names}. `
        + 'Pass --delete-supports to delete them and move, as the app does after asking',
      );
    }
    if (supported.length > 0) {
      supports = withoutModelSupports({ payload: supports, modelIds: supported.map((entry) => entry.modelId) }).payload;
      deletedSupports = count;
    }
  }

  const movedRecords = new Set<string>();
  for (const { entry, before: from, after: to } of moves) {
    supports = withModelSupportsTransformed({
      payload: supports,
      modelId: entry.id,
      beforeTransform: from,
      afterTransform: to,
      movedRecords,
    }).payload;
    entry.transform = {
      ...entry.transform,
      position: { x: to.position.x, y: to.position.y, z: to.position.z },
      rotation: { ...entry.transform.rotation, x: to.rotation.x, y: to.rotation.y, z: to.rotation.z },
      scale: { x: to.scale.x, y: to.scale.y, z: to.scale.z },
    };
  }
  doc.supports = supports;
  return { deletedSupports };
}
