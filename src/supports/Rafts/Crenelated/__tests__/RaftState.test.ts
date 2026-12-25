import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RAFT_SETTINGS } from '../RaftDefaults';
import type { RaftSettings } from '../RaftTypes';
import {
  clearRaftSettingsForModel,
  getRaftSettings,
  getRaftSettingsForModel,
  setRaftSettings,
  setRaftSettingsForModel,
  updateRaftSettings,
} from '../RaftState';

function reset(): void {
  setRaftSettings(DEFAULT_RAFT_SETTINGS);
}

test('a line base never keeps a wall', () => {
  reset();
  updateRaftSettings({ bottomMode: 'line' });
  assert.equal(getRaftSettings().wallEnabled, false);
});

test('the mode round-trip restores a wall that was on', () => {
  reset();
  assert.equal(getRaftSettings().wallEnabled, true);

  updateRaftSettings({ bottomMode: 'line' });
  updateRaftSettings({ bottomMode: 'solid' });

  assert.equal(getRaftSettings().wallEnabled, true);
});

test('the mode round-trip keeps a wall the user turned off', () => {
  reset();
  updateRaftSettings({ wallEnabled: false });

  updateRaftSettings({ bottomMode: 'line' });
  updateRaftSettings({ bottomMode: 'solid' });

  assert.equal(getRaftSettings().wallEnabled, false);
});

test('settings stored without vent holes load with them off', () => {
  const { ventHolesEnabled, ventHoleDiameterMm, ventHoleSpacingMm, ...stored } = DEFAULT_RAFT_SETTINGS;
  assert.deepEqual([ventHolesEnabled, ventHoleDiameterMm, ventHoleSpacingMm], [false, 3, 6]);

  setRaftSettings(stored as RaftSettings);
  assert.deepEqual(getRaftSettings(), { ...DEFAULT_RAFT_SETTINGS, footprintBorderMargin: 0.05 });

  setRaftSettingsForModel('model', stored as RaftSettings);
  assert.equal(getRaftSettingsForModel('model').ventHolesEnabled, false);
  assert.equal(getRaftSettingsForModel('model').ventHoleDiameterMm, 3);
  assert.equal(getRaftSettingsForModel('model').ventHoleSpacingMm, 6);
  clearRaftSettingsForModel('model');
});

test('vent hole settings survive a save and load', () => {
  reset();
  updateRaftSettings({ ventHolesEnabled: true, ventHoleDiameterMm: 4, ventHoleSpacingMm: 8 });
  const saved = JSON.stringify(getRaftSettings());
  reset();
  setRaftSettings(JSON.parse(saved) as RaftSettings);
  assert.equal(JSON.stringify(getRaftSettings()), saved);
});

test('vent hole sizes stay in range, and the spacing leaves 1 mm between holes', () => {
  const cases: Array<[number, number, number, number]> = [
    [0, 6, 2, 6],
    [25, 6, 10, 11],
    [5, 5, 5, 6],
    [3, 99, 3, 30],
    [Number.NaN, Number.NaN, 3, 6],
  ];
  for (const [diameter, spacing, expectedDiameter, expectedSpacing] of cases) {
    reset();
    updateRaftSettings({ ventHoleDiameterMm: diameter, ventHoleSpacingMm: spacing });
    assert.equal(getRaftSettings().ventHoleDiameterMm, expectedDiameter);
    assert.equal(getRaftSettings().ventHoleSpacingMm, expectedSpacing);
  }
  reset();
});
