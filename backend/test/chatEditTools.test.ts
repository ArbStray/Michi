import './isolatedConfigDir';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { formatSkillFile } from 'michi-shared';
import { initDb, closeDb, getDb } from '../src/services/db';
import { saveWorkspace, saveTree, saveNode } from '../src/services/dbRepository';
import { readSettingsPrefs, writePrefs } from '../src/services/prefsConfig';
import { userInstructionsTool } from '../src/agents/userInstructionsTool';
import { editSkillTool } from '../src/agents/skillEditTool';
import type { HostApprovalRequest, HostApprovalResult } from '../src/agents/hostApproval';
import { skillLibraryRoot, skillStatePath } from '../src/services/skills/paths';
import { setBuiltinSkillsForTests } from '../src/services/skills/builtin';
import { readSkillsState } from '../src/services/skills/state';
import { activeTurnRow } from './helpers/checkinNodes';

const NODE = 'node-edit';
const caller = { ownerUserId: null, workspaceId: 'ws', nodeId: NODE, isAgentRun: false };
const text = (result: { content: { text: string }[] }) => result.content[0]!.text;
const codeOf = (result: { content: { text: string }[] }) => /^([A-Z_]+):/.exec(text(result))?.[1];

/** A card that answers `answer` and records what it showed; `during` runs while it is open. */
function card(answer: HostApprovalResult, during?: () => void) {
  const shown: HostApprovalRequest[] = [];
  const approve = async (request: HostApprovalRequest) => { shown.push(request); during?.(); return answer; };
  return { shown, approve };
}
const approved = (during?: () => void) => card({ approved: true }, during);

function setTurn(assistantId: string): void {
  getDb().prepare("UPDATE turns SET status = 'done' WHERE node_id = ?").run(NODE);
  activeTurnRow(NODE, `turn-${assistantId}`, assistantId);
}

before(() => {
  initDb();
  saveWorkspace({ id: 'ws', name: 'Edits', cwd: '/tmp', created_at: 1, updated_at: 1, settings: null });
  saveTree({ id: 'tree', workspace_id: 'ws', root_node_id: NODE, last_active_at: 1, created_at: 1 });
  saveNode({ id: NODE, workspace_id: 'ws', tree_id: 'tree', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
});
after(() => closeDb());
let turns = 0;
beforeEach(() => {
  turns += 1;
  setTurn(`a-${turns}`);
  getDb().prepare('UPDATE nodes SET memory_mode = NULL WHERE id = ?').run(NODE);
});

describe('update_user_instructions', () => {
  const SECRET = 'Call me Captain.';
  const update = (instructions: unknown, approve: ReturnType<typeof card>['approve'], who = caller) => userInstructionsTool(who, { instructions }, approve);

  test('saves after the card shows the whole text as it is and would be, and repeats neither', async () => {
    writePrefs({ userInstructions: 'Reply in Chinese.' });
    const { shown, approve } = approved();
    const result = await update(SECRET, approve);
    assert.equal(JSON.parse(text(result)).status, 'saved');
    assert.equal(readSettingsPrefs().userInstructions, SECRET);
    assert.equal(shown.length, 1);
    assert.deepEqual(shown[0]!.lines, [`Instructions: “Reply in Chinese.” → “${SECRET}”`]);
    assert.ok(!text(result).includes(SECRET) && !text(result).includes('Reply in Chinese.'));
    assert.equal(JSON.parse(text(await update(SECRET, approve))).status, 'unchanged');
    assert.equal(shown.length, 1, 'no card for the text it has');
  });

  test('a declined or unavailable card, or a text changed while it was open, saves nothing', async () => {
    writePrefs({ userInstructions: 'Before.' });
    assert.equal(JSON.parse(text(await update(SECRET, card({ approved: false, reason: 'declined' }).approve))).status, 'declined');
    assert.equal(codeOf(await update(SECRET, card({ approved: false, reason: 'unavailable' }).approve)), 'APPROVAL_UNAVAILABLE');
    assert.equal(readSettingsPrefs().userInstructions, 'Before.');
    const changed = await update(SECRET, approved(() => writePrefs({ userInstructions: 'Elsewhere.' })).approve);
    assert.equal(changed.isError, true);
    assert.equal(JSON.parse(text(changed)).status, 'conflict');
    assert.equal(readSettingsPrefs().userInstructions, 'Elsewhere.');
  });

  test('only a user-sent turn of an ordinary, non-temporary chat asks, and only that turn saves', async () => {
    writePrefs({ userInstructions: 'Before.' });
    const { shown, approve } = approved();
    assert.equal(codeOf(await update(SECRET, approve, { ...caller, isAgentRun: true })), 'REFUSED');
    setTurn('self-wake');
    assert.equal(codeOf(await update(SECRET, approve)), 'REFUSED');
    setTurn('a-temporary');
    getDb().prepare("UPDATE nodes SET memory_mode = 'off' WHERE id = ?").run(NODE);
    assert.equal(codeOf(await update(SECRET, approve)), 'REFUSED');
    assert.equal(shown.length, 0);
    getDb().prepare('UPDATE nodes SET memory_mode = NULL WHERE id = ?').run(NODE);
    // The user stopped and sent another turn while the card was open.
    const late = await update(SECRET, approved(() => setTurn('a-next')).approve);
    assert.equal(codeOf(late), 'REFUSED');
    assert.equal(readSettingsPrefs().userInstructions, 'Before.');
    assert.equal(codeOf(await update('x'.repeat(100_000), approve)), 'INVALID_ARGUMENT');
  });
});

describe('edit_skill', () => {
  const file = (name: string, body: string) => formatSkillFile({ name, description: `About ${name}`, body });
  const skillPath = (name: string) => path.join(skillLibraryRoot(), name, 'SKILL.md');
  const edit = (args: Record<string, unknown>, approve: ReturnType<typeof card>['approve']) => editSkillTool(caller, args, approve);
  beforeEach(() => {
    fs.rmSync(skillLibraryRoot(), { recursive: true, force: true });
    fs.rmSync(skillStatePath(), { force: true });
    setBuiltinSkillsForTests([]);
  });

  test('creates, replaces and deletes a library skill after a card that shows the whole SKILL.md', async () => {
    const first = file('tidy', 'Tidy the notes.');
    const created = approved();
    assert.equal(JSON.parse(text(await edit({ action: 'create', name: 'tidy', content: first }, created.approve))).status, 'created');
    assert.equal(fs.readFileSync(skillPath('tidy'), 'utf8'), first);
    assert.ok(created.shown[0]!.lines.includes(`SKILL.md: “${first}”`));

    const second = file('tidy', 'Tidy the notes, then sort them.');
    const updated = approved();
    assert.equal(JSON.parse(text(await edit({ action: 'update', name: 'tidy', content: second }, updated.approve))).status, 'updated');
    assert.ok(updated.shown[0]!.lines.includes(`SKILL.md: “${first}” → “${second}”`));
    assert.equal(JSON.parse(text(await edit({ action: 'update', name: 'tidy', content: second }, updated.approve))).status, 'unchanged');
    assert.equal(updated.shown.length, 1);

    const removed = approved();
    assert.equal(JSON.parse(text(await edit({ action: 'delete', name: 'tidy' }, removed.approve))).status, 'deleted');
    assert.equal(removed.shown[0]!.presentation?.danger, true);
    assert.equal(fs.existsSync(path.dirname(skillPath('tidy'))), false);
  });

  test('a declined card, an invalid SKILL.md, bundled files or a skill changed while the card was open change nothing', async () => {
    const before = file('tidy', 'Tidy the notes.');
    fs.mkdirSync(path.dirname(skillPath('tidy')), { recursive: true });
    fs.writeFileSync(skillPath('tidy'), before);
    const declined = await edit({ action: 'update', name: 'tidy', content: file('tidy', 'Other.') }, card({ approved: false, reason: 'declined' }).approve);
    assert.equal(JSON.parse(text(declined)).status, 'declined');
    const invalid = approved();
    assert.equal((await edit({ action: 'update', name: 'tidy', content: 'no frontmatter' }, invalid.approve)).isError, true);
    assert.equal(invalid.shown.length, 0);
    assert.equal(fs.readFileSync(skillPath('tidy'), 'utf8'), before);

    const elsewhere = file('tidy', 'Changed in Skills.');
    const conflict = await edit({ action: 'update', name: 'tidy', content: file('tidy', 'Mine.') }, approved(() => fs.writeFileSync(skillPath('tidy'), elsewhere)).approve);
    assert.equal(JSON.parse(text(conflict)).status, 'conflict');
    assert.equal(fs.readFileSync(skillPath('tidy'), 'utf8'), elsewhere);

    fs.writeFileSync(path.join(path.dirname(skillPath('tidy')), 'helper.py'), 'print(1)');
    const bundled = approved();
    assert.equal(codeOf(await edit({ action: 'delete', name: 'tidy' }, bundled.approve)), 'REFUSED');
    assert.equal(bundled.shown.length, 0);
    assert.equal(fs.existsSync(skillPath('tidy')), true);
  });

  test('turns a built-in skill off and on with a card, and only a built-in one', async () => {
    setBuiltinSkillsForTests([['compare', file('compare', 'Compare two things.')]]);
    const off = approved();
    assert.equal(JSON.parse(text(await edit({ action: 'disable', name: 'compare' }, off.approve))).status, 'disabled');
    assert.deepEqual(readSkillsState().builtin.compare, { enabled: false });
    assert.equal(JSON.parse(text(await edit({ action: 'disable', name: 'compare' }, off.approve))).status, 'unchanged');
    assert.equal(off.shown.length, 1);
    assert.equal(JSON.parse(text(await edit({ action: 'enable', name: 'compare' }, approved().approve))).status, 'enabled');
    assert.equal(readSkillsState().builtin.compare, undefined);
    assert.equal(codeOf(await edit({ action: 'disable', name: 'missing' }, approved().approve)), 'NOT_FOUND');
  });
});
