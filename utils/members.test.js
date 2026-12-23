const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const M = require('./members');
const { filterChoices } = require('./autocomplete');

let h;
beforeEach(() => {
    h = new Database(':memory:');
    h.exec(`
        CREATE TABLE warbands (id INTEGER PRIMARY KEY, name TEXT);
        CREATE TABLE members (id INTEGER PRIMARY KEY AUTOINCREMENT, ingame_name TEXT NOT NULL UNIQUE,
            discord_id TEXT UNIQUE, discord_name TEXT, first_seen TEXT NOT NULL DEFAULT '2026-01-01',
            active INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0, warband_id INTEGER);
        CREATE TABLE member_name_history (member_id INTEGER, old_name TEXT, new_name TEXT, changed_at TEXT);
        CREATE TABLE name_corrections (ocr_name TEXT PRIMARY KEY, correct_name TEXT, source TEXT);
        INSERT INTO warbands VALUES (1, 'Kingdom');
        INSERT INTO members (id, ingame_name, discord_id, discord_name, active, pending, warband_id) VALUES
            (1, 'EMT_Ray', '111', 'ray', 1, 0, 1),
            (2, 'EMTxRay', NULL, NULL, 1, 0, NULL),
            (3, 'Newbie', NULL, NULL, 1, 1, NULL),
            (4, 'Gone', '444', 'gone', 0, 0, NULL);
    `);
});

test('findMemberByName is exact and case-insensitive, so _ is not a wildcard', () => {
    assert.equal(M.findMemberByName(h, 'emt_ray').id, 1);
    assert.equal(M.findMemberByName(h, '  EMTxRay ').id, 2);
    assert.equal(M.findMemberByName(h, 'EMT%'), null);
    assert.equal(M.findMemberByName(h, ''), null);
});

test('findMemberByDiscordId adds the warband name', () => {
    const row = M.findMemberByDiscordId(h, '111');
    assert.equal(row.ingame_name, 'EMT_Ray');
    assert.equal(row.warband_name, 'Kingdom');
    assert.equal(M.findMemberByDiscordId(h, '999'), null);
});

test('memberNames filters on active and pending', () => {
    assert.deepEqual(M.memberNames(h, { active: true, pending: false }), ['EMT_Ray', 'EMTxRay']);
    assert.deepEqual(M.memberNames(h, { active: true }), ['EMT_Ray', 'EMTxRay', 'Newbie']);
    assert.deepEqual(M.memberNames(h, { pending: true }), ['Newbie']);
    assert.deepEqual(M.memberNames(h, { active: false }), ['Gone']);
});

test('renameMember renames, records history and an OCR alias in one go', () => {
    const r = M.renameMember(h, () => assert.fail('no merge'), 3, 'Veteran', 'admin');
    assert.deepEqual(r, { merged: false, oldName: 'Newbie' });
    const row = h.prepare('SELECT ingame_name, pending FROM members WHERE id = 3').get();
    assert.deepEqual({ ...row }, { ingame_name: 'Veteran', pending: 0 });
    assert.equal(h.prepare('SELECT new_name FROM member_name_history WHERE member_id = 3').get().new_name, 'Veteran');
    assert.equal(h.prepare("SELECT correct_name FROM name_corrections WHERE ocr_name = 'newbie'").get().correct_name, 'Veteran');
});

test('renameMember merges into an existing name instead', () => {
    const calls = [];
    const r = M.renameMember(h, (keep, drop) => calls.push([keep, drop]), 2, 'emt_ray', 'admin');
    assert.deepEqual(calls, [[1, 2]]);
    assert.equal(r.merged, true);
    assert.equal(r.into, 1);
});

test('linkDiscord moves an account that was linked to someone else', () => {
    const r = M.linkDiscord(h, 2, '111', 'ray');
    assert.equal(r.unlinkedFrom, 'EMT_Ray');
    assert.equal(r.replaced, null);
    assert.equal(h.prepare('SELECT discord_id FROM members WHERE id = 1').get().discord_id, null);
    assert.equal(h.prepare('SELECT discord_id FROM members WHERE id = 2').get().discord_id, '111');
});

test('linkDiscord reports the account it replaced, and null unlinks', () => {
    assert.deepEqual(M.linkDiscord(h, 4, '555', 'new'), { unlinkedFrom: null, replaced: '444' });
    assert.deepEqual(M.linkDiscord(h, 4, null, null), { unlinkedFrom: null, replaced: '555' });
    assert.equal(h.prepare('SELECT discord_id FROM members WHERE id = 4').get().discord_id, null);
});

test('filterChoices matches anywhere, ignores case and caps at 25', () => {
    const items = Array.from({ length: 40 }, (_, i) => `Name${i}`);
    assert.equal(filterChoices(items, '').length, 25);
    assert.deepEqual(filterChoices(items, 'ME3'), [
        { name: 'Name3', value: 'Name3' },
        ...Array.from({ length: 10 }, (_, i) => ({ name: `Name3${i}`, value: `Name3${i}` })),
    ]);
    assert.deepEqual(filterChoices([{ id: 7, n: 'Ab' }], 'a', g => ({ name: g.n, value: String(g.id) }), g => g.n),
        [{ name: 'Ab', value: '7' }]);
});
