const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { replacePermGroup, PermRuleError } = require('./permissionRules');

function makeDb() {
    const h = new Database(':memory:');
    h.exec(`CREATE TABLE command_permissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, command TEXT NOT NULL, subcommand TEXT,
        type TEXT NOT NULL CHECK(type IN ('role', 'channel')), value_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(command, subcommand, type, value_id))`);
    return h;
}
const rows = h => h.prepare('SELECT command, subcommand, type, value_id FROM command_permissions ORDER BY id').all();

test('edit swaps the old rules for the new ones', () => {
    const h = makeDb();
    replacePermGroup(h, { command: 'warn', roleIds: ['r1', 'r2'] });
    const ids = h.prepare('SELECT id FROM command_permissions').all().map(r => r.id);
    replacePermGroup(h, { deleteIds: ids, command: 'warn', roleIds: ['r3'], channelIds: ['c1'] });
    assert.deepEqual(rows(h), [
        { command: 'warn', subcommand: null, type: 'role', value_id: 'r3' },
        { command: 'warn', subcommand: null, type: 'channel', value_id: 'c1' },
    ]);
});

test('a failure partway keeps the old rules, so the command is never left open', () => {
    const h = makeDb();
    replacePermGroup(h, { command: 'warn', roleIds: ['r1'] });
    const ids = h.prepare('SELECT id FROM command_permissions').all().map(r => r.id);
    h.exec(`CREATE TRIGGER boom BEFORE INSERT ON command_permissions WHEN NEW.value_id = 'bad'
            BEGIN SELECT RAISE(ABORT, 'boom'); END`);
    assert.throws(() => replacePermGroup(h, { deleteIds: ids, command: 'warn', roleIds: ['r2', 'bad'] }));
    assert.deepEqual(rows(h), [{ command: 'warn', subcommand: null, type: 'role', value_id: 'r1' }]);
});

test('remove group deletes with no new rules', () => {
    const h = makeDb();
    replacePermGroup(h, { command: 'warn', subcommand: 'add', roleIds: ['r1'] });
    const ids = h.prepare('SELECT id FROM command_permissions').all().map(r => r.id);
    replacePermGroup(h, { deleteIds: ids });
    assert.deepEqual(rows(h), []);
});

test('adding a rule that already exists is skipped, including whole-command rules', () => {
    const h = makeDb();
    replacePermGroup(h, { command: 'warn', roleIds: ['r1'] });
    const { added } = replacePermGroup(h, { command: 'warn', roleIds: ['r1', 'r2'] });
    assert.equal(added, 1);
    assert.equal(rows(h).length, 2);
});

test('refuses rules without a command, and an empty request', () => {
    const h = makeDb();
    assert.throws(() => replacePermGroup(h, { roleIds: ['r1'] }), PermRuleError);
    assert.throws(() => replacePermGroup(h, {}), PermRuleError);
});
