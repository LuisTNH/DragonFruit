import assert from 'node:assert/strict';
import test from 'node:test';

import { transformModelInDocument } from '../../../../scripts/cli/sceneTransformModel';
import { idsOf, payloadOf, storeIdsAfterRemoving, supportsOf } from '../../../supports/__tests__/helpers/modelSupportFixtures';
import type { VoxlDocumentV1, VoxlModelEntry } from '../voxl/types';

const transform = { position: { x: 0, y: 0, z: 5 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };

/** Models `a` and `b` linked, `c` alone; `withSupports` carry one support of every type. */
function sceneOf(withSupports: string[], { linked = true } = {}): VoxlDocumentV1 {
  const linkGroupId = linked ? 'l' : undefined;
  const models = [
    { id: 'a', linkGroupId, transform: structuredClone(transform) },
    { id: 'b', linkGroupId, transform: { ...structuredClone(transform), position: { x: 40, y: 0, z: 5 } } },
    { id: 'c', transform: { ...structuredClone(transform), position: { x: -40, y: 0, z: 5 } } },
  ];
  return {
    magic: 'VOXL',
    version: 1,
    meta: { generator: 'test', createdAt: '', updatedAt: '', units: 'mm', coordinateSystem: 'right-handed-z-up' },
    scene: { activeModelId: 'a', selectedModelIds: ['a'] },
    models: models as VoxlModelEntry[],
    supports: payloadOf(...withSupports.map((id) => supportsOf(id))),
  } as VoxlDocumentV1;
}

const tilt = { rotation: { x: 0.3, y: 0, z: 0 } };

test('a tilt of a supported model is refused and leaves the document as it was', () => {
  const doc = sceneOf(['a', 'c']);
  const copy = structuredClone(doc);

  assert.throws(() => transformModelInDocument({ doc, modelId: 'a', target: tilt }), /invalidate supports: \d+ on 'a'\. Pass --delete-supports/);
  assert.deepEqual(doc, copy);
});

test('a resize asks about the supports of a linked model too', () => {
  const doc = sceneOf(['b']);
  const copy = structuredClone(doc);

  assert.throws(() => transformModelInDocument({ doc, modelId: 'a', target: { scale: { x: 2, y: 2, z: 2 } } }), /on 'b'/);
  assert.deepEqual(doc, copy);
});

test('with --delete-supports the supports of the model and its link group go, as the app deletes them', () => {
  const doc = sceneOf(['a', 'b', 'c']);
  const input = structuredClone(doc.supports);

  const { deletedSupports } = transformModelInDocument({ doc, modelId: 'a', target: tilt, deleteSupports: true });

  assert.deepEqual(idsOf(doc.supports), storeIdsAfterRemoving(input, ['a', 'b']));
  assert.deepEqual(idsOf(doc.supports).trunks, ['c-trunk']);
  assert.equal(deletedSupports, 20);
  assert.equal(doc.models[0].transform.rotation.x, 0.3);
  assert.equal(doc.models[1].transform.rotation.x, 0.3);
  assert.equal(doc.models[2].transform.rotation.x, 0);
});

test('a move or a turn about Z keeps the supports and needs no flag', () => {
  for (const target of [{ position: { x: 3, y: 4, z: 5 } }, { rotation: { x: 0, y: 0, z: 1.2 } }]) {
    const doc = sceneOf(['a', 'b']);
    // The id fixture's stumps carry no joint to seat after a move.
    doc.supports.stumps = [];
    const ids = idsOf(doc.supports);

    const { deletedSupports } = transformModelInDocument({ doc, modelId: 'a', target });

    assert.equal(deletedSupports, 0);
    assert.deepEqual(idsOf(doc.supports), ids);
  }
});

test('a tilt with no supports on the models it moves needs no flag', () => {
  const doc = sceneOf(['c']);
  const ids = idsOf(doc.supports);

  transformModelInDocument({ doc, modelId: 'a', target: tilt });

  assert.deepEqual(idsOf(doc.supports), ids);
  assert.equal(doc.models[1].transform.rotation.x, 0.3);
});

test('an unlinked model leaves its neighbours\' supports alone', () => {
  const doc = sceneOf(['a', 'b'], { linked: false });

  transformModelInDocument({ doc, modelId: 'a', target: tilt, deleteSupports: true });

  assert.deepEqual(idsOf(doc.supports).trunks, ['b-trunk']);
});
