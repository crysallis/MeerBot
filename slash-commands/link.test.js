const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { linkByName } = require('./link');

let h;
beforeEach(() => {
    h = new Database(':memory:');
    h.exec(`
        CREATE TABLE warbands (id INTEGER PRIMARY KEY, name TEXT);
        CREATE TABLE members (id INTEGER PRIMARY KEY AUTOINCREMENT, ingame_name TEXT NOT NULL UNIQUE,
            discord_id TEXT UNIQUE, discord_name TEXT, first_seen TEXT NOT NULL,
            active INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0, warband_id INTEGER);
        CREATE TABLE name_corrections (ocr_name TEXT PRIMARY KEY, correct_name TEXT, source TEXT);
        INSERT INTO members (id, ingame_name, discord_id, discord_name, first_seen, active) VALUES
            (1, 'OldMain', '111', 'me', '2026-01-01', 1),
            (2, 'NewMain', NULL, NULL, '2026-01-01', 1);
    `);
});

test('linking an account already on another member moves it instead of failing', () => {
    const r = linkByName(h, '111', 'me', 'newmain');
    assert.equal(r.name, 'NewMain');
    assert.equal(r.unlinkedFrom, 'OldMain');
    assert.equal(r.created, false);
    const rows = h.prepare('SELECT ingame_name, discord_id FROM members ORDER BY id').all().map(x => ({ ...x }));
    assert.deepEqual(rows, [{ ingame_name: 'OldMain', discord_id: null }, { ingame_name: 'NewMain', discord_id: '111' }]);
});

test('linking an unknown name adds a member and never renames the old one', () => {
    const r = linkByName(h, '111', 'me', 'Brand New');
    assert.equal(r.created, true);
    assert.equal(r.unlinkedFrom, 'OldMain');
    assert.equal(h.prepare('SELECT ingame_name FROM members WHERE id = 1').get().ingame_name, 'OldMain');
    assert.equal(h.prepare("SELECT discord_id FROM members WHERE ingame_name = 'Brand New'").get().discord_id, '111');
});
