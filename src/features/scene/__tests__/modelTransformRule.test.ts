import assert from 'node:assert/strict';
import test from 'node:test';

import { payloadRecords } from '../../../supports/PlacementLogic/SupportModelLinker';
import { payloadOf, supportsOf } from '../../../supports/__tests__/helpers/modelSupportFixtures';
import { modelsMovingWith, supportsFollowGesture, supportsFollowTransform, supportsOfModels } from '../modelTransformRule';

const at = (rotation: [number, number, number], scale: [number, number, number] = [1, 1, 1]) => ({
  rotation: { x: rotation[0], y: rotation[1], z: rotation[2] },
  scale: { x: scale[0], y: scale[1], z: scale[2] },
});
const START = at([0.1, 0.2, 0.3], [1, 2, 1]);

test('supports follow a turn about Z, not a tilt or a resize', () => {
  assert.equal(supportsFollowTransform({ before: START, after: START }), true);
  assert.equal(supportsFollowTransform({ before: START, after: at([0.1, 0.2, 2], [1, 2, 1]) }), true);
  assert.equal(supportsFollowTransform({ before: START, after: at([0.1 + 1e-7, 0.2, 0.3], [1, 2, 1]) }), true);
  assert.equal(supportsFollowTransform({ before: START, after: at([0.5, 0.2, 0.3], [1, 2, 1]) }), false);
  assert.equal(supportsFollowTransform({ before: START, after: at([0.1, 0.5, 0.3], [1, 2, 1]) }), false);
  for (const scale of [[2, 2, 1], [1, 3, 1], [1, 2, 0.5], [-1, 2, 1]] as const) {
    assert.equal(supportsFollowTransform({ before: START, after: at([0.1, 0.2, 0.3], [...scale]) }), false, `scale ${scale}`);
  }
});

test('a gizmo drag asks on a tilt or a resize', () => {
  assert.equal(supportsFollowGesture({ operation: 'move', axis: 'z' }), true);
  assert.equal(supportsFollowGesture({ operation: 'rotate', axis: 'z' }), true);
  assert.equal(supportsFollowGesture({ operation: 'rotate' }), true);
  assert.equal(supportsFollowGesture({ operation: 'rotate', axis: 'x' }), false);
  assert.equal(supportsFollowGesture({ operation: 'rotate', axis: 'y' }), false);
  assert.equal(supportsFollowGesture({ operation: 'scale', axis: 'uniform' }), false);
});

test('a moved model brings its link group, once each', () => {
  const models = [
    { id: 'a', linkGroupId: 'l' },
    { id: 'b' },
    { id: 'c', linkGroupId: 'l' },
    { id: 'd', linkGroupId: 'm' },
    { id: 'e', linkGroupId: 'm' },
  ];

  assert.deepEqual(modelsMovingWith({ models, modelIds: ['b'] }), ['b']);
  assert.deepEqual(modelsMovingWith({ models, modelIds: ['c'] }), ['c', 'a']);
  assert.deepEqual(modelsMovingWith({ models, modelIds: ['a', 'c', 'a'] }), ['a', 'c']);
  assert.deepEqual(modelsMovingWith({ models, modelIds: ['b', 'd'] }), ['b', 'd', 'e']);
  assert.deepEqual(modelsMovingWith({ models, modelIds: [] }), []);
});

test('only models that carry supports are named, with the count the dialog shows', () => {
  const supports = payloadRecords(payloadOf(supportsOf('a'), supportsOf('c')));

  const supported = supportsOfModels({ supports, modelIds: ['b', 'c', 'a', 'c'] });

  // Every record that carries a modelId: two roots and one of each support type. Knots carry none.
  assert.deepEqual(supported, [{ modelId: 'c', count: 10 }, { modelId: 'a', count: 10 }]);
});
