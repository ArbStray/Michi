import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { PAGE_BLOCK_CATALOG } from '../src/pages/blockCatalog';
import { parsePageBlockInput } from '../src/pages/blocks';
import { checkPageComponentProps, parsePageComponentInput, PAGE_COMPONENT_LIMITS, parsePageComponentHostConfig } from '../src/pages/components';
import { parsePageDatabaseOps } from '../src/pages/database';

const viewSave = (config: Record<string, unknown>) => parsePageDatabaseOps([{ op: 'view.save', view: { id: 'v', name: 'Chart', type: 'custom', config: { filters: [], match: 'all', sorts: [], ...config } } }], 'user').ok;

describe('a component host config', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ...[79, 80, 1_600, 1_601, 100.5].map((height): [string, Record<string, unknown>] => [`height ${height}`, { height }]),
    ...[0, 1, 1.5].map((pinnedVersion): [string, Record<string, unknown>] => [`pinnedVersion ${pinnedVersion}`, { pinnedVersion }]),
    ['no componentId', { componentId: '' }],
  ];
  for (const [name, extra] of cases) {
    test(`page blocks and custom views agree with the shared rule: ${name}`, () => {
      const config = { componentId: 'chart', props: {}, ...extra };
      const expected = parsePageComponentHostConfig(config) !== null;
      assert.equal(parsePageBlockInput({ type: 'component', ...config }) !== null, expected, 'page block');
      assert.equal(viewSave(config), expected, 'custom view');
    });
  }

  test('the height range is the limits’ range on every path', () => {
    const at = (height: number) => parsePageComponentHostConfig({ componentId: 'chart', props: {}, height }) !== null;
    assert.deepEqual([PAGE_COMPONENT_LIMITS.heightMin - 1, PAGE_COMPONENT_LIMITS.heightMin, PAGE_COMPONENT_LIMITS.heightMax, PAGE_COMPONENT_LIMITS.heightMax + 1].map(at), [false, true, true, false]);
    const height = (PAGE_BLOCK_CATALOG.component.schema as { properties: { height: { minimum: number; maximum: number } } }).properties.height;
    assert.deepEqual([height.minimum, height.maximum], [PAGE_COMPONENT_LIMITS.heightMin, PAGE_COMPONENT_LIMITS.heightMax]);
  });
});

for (const [patch, message] of [
  [{ name: 'Team progress board' }, 'component.name "Team progress board" must be 2–40 characters of lowercase a–z, digits and -, starting with a letter. Fix: e.g. team-progress-board'],
  [{ color: true }, 'component.color is an unexpected key. Fix: use only name, description, code, propsSchema'],
] as const) {
  test(`component definition reports ${Object.keys(patch)[0]}`, () => {
    assert.deepEqual(parsePageComponentInput(Object.assign({ name: 'valid-name', description: 'Example', code: '<p/>' }, patch)), { ok: false, message });
  });
}

test('reports the array index and numeric constraint of a nested prop', () => {
  assert.deepEqual(checkPageComponentProps({ properties: { readings: { items: { minimum: 0 } } } }, { readings: [1, -2] }), {
    ok: false, message: 'props.readings[1] is -2, below minimum 0. Fix: pass a number at least 0',
  });
});
