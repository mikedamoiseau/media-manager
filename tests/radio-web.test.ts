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

test("radio zap: through this device's filter when the station is in it, else through All", async () => {
  const { zapStations } = await import('../web/src/radio.ts');
  const s = (number: number, name: string) => ({ number, name, logo: null });
  const all = { label: 'All channels', all: true, stations: [s(1, 'Une'), s(2, 'Info'), s(40, 'Klassiek')] };
  const fr = { label: 'France', all: false, stations: [s(1, 'Une'), s(2, 'Info')] };
  const groups = [fr, all];
  assert.equal(zapStations(groups, 'France', 'Info')?.label, 'France');
  assert.equal(zapStations(groups, 'France', 'Klassiek')?.label, 'All channels', 'not in the filter: All');
  assert.equal(zapStations(groups, '', 'Info')?.label, 'All channels');
  assert.equal(zapStations(groups, 'France', 'Elsewhere'), undefined, "a station the TV doesn't list: no steps");
  assert.equal(zapStations([], 'France', 'Info'), undefined);
});

test('favourites: a filter first, in channel-number order, from All; played in All, as Lumen mirrors them; none: no filter', async () => {
  const { radioGroups, playLabel, groupName, shownGroup, FAVOURITES } = await import('../web/src/radio.ts');
  const s = (number: number, name: string) => ({ number, name, logo: null });
  const all = { label: 'All channels', all: true, stations: [s(1, 'Une'), s(2, 'Info'), s(40, 'Klassiek')] };
  const fr = { label: 'France', all: false, stations: [s(1, 'Une'), s(2, 'Info')] };
  const list = { kidsView: false, groups: [fr, all], favourites: ['Klassiek', 'Gone FM', 'Une'] };
  const groups = radioGroups(list);
  assert.deepEqual(groups.map(groupName), ['Favourites', 'France', 'All']);
  assert.deepEqual(groups[0]!.stations.map((x) => x.name), ['Une', 'Klassiek'], "by number; a name the TV doesn't have left out");
  assert.equal(playLabel(groups, groups[0]!), 'All channels');
  assert.equal(playLabel(groups, fr), 'France');
  assert.equal(shownGroup(groups, FAVOURITES)?.label, FAVOURITES);
  assert.deepEqual(radioGroups({ ...list, favourites: [] }).map(groupName), ['France', 'All']);
  assert.deepEqual(radioGroups({ ...list, favourites: null }).map(groupName), ['France', 'All']);
  assert.equal(shownGroup(radioGroups({ ...list, favourites: [] }), FAVOURITES)?.label, 'All channels', 'no favourites left: All');
});
