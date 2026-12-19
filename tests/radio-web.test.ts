import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupName, shownGroup } from '../web/src/radio.ts';

test("radio filters: Kodi's all-channels group is All; this device's group while the TV has it", () => {
  const groups = [{ label: 'Toutes les chaînes', all: true, stations: [] }, { label: 'France', all: false, stations: [] }];
  assert.equal(groupName(groups[0]!), 'All');
  assert.equal(groupName(groups[1]!), 'France');
  assert.equal(shownGroup(groups, 'France')?.label, 'France');
  assert.equal(shownGroup(groups, 'Belgium')?.label, 'Toutes les chaînes', 'a group this TV lacks');
  assert.equal(shownGroup([groups[1]!, groups[0]!], 'Belgium')?.label, 'Toutes les chaînes', 'All, wherever Kodi lists it');
  assert.equal(shownGroup([], ''), undefined);
});
