const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { markPresence, activePresence, avatarUrl } = require('./webSession');

function memDb() {
    const h = new Database(':memory:');
    h.exec(`CREATE TABLE panel_presence (site TEXT NOT NULL DEFAULT 'admin', discord_id TEXT NOT NULL,
            name TEXT, avatar TEXT, last_seen TEXT NOT NULL, PRIMARY KEY (site, discord_id))`);
    return h;
}

test('presence is kept per site, so one user can be on both at once', () => {
    const h = memDb();
    const user = { id: '1', name: 'Eve', avatar: 'a.png' };
    assert.equal(markPresence(h, 'admin', user), '1');
    markPresence(h, 'stats', user);
    markPresence(h, 'stats', { id: '2', name: 'Bob' });
    assert.deepEqual(activePresence(h, 'admin').map(u => u.discord_id), ['1']);
    assert.deepEqual(activePresence(h, 'stats').map(u => u.discord_id).sort(), ['1', '2']);
});

test('no user means no heartbeat', () => {
    const h = memDb();
    assert.equal(markPresence(h, 'stats', undefined), null);
    assert.equal(activePresence(h, 'stats').length, 0);
});

test('a repeat heartbeat updates the row instead of adding one', () => {
    const h = memDb();
    markPresence(h, 'admin', { id: '1', name: 'Old' });
    markPresence(h, 'admin', { id: '1', name: 'New' });
    const rows = activePresence(h, 'admin');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'New');
});

test('viewers outside the window are hidden and day-old rows are pruned', () => {
    const h = memDb();
    const ago = s => new Date(Date.now() - s * 1000).toISOString();
    h.prepare('INSERT INTO panel_presence VALUES (?, ?, ?, ?, ?)').run('stats', 'idle', 'Idle', null, ago(300));
    h.prepare('INSERT INTO panel_presence VALUES (?, ?, ?, ?, ?)').run('stats', 'gone', 'Gone', null, ago(2 * 86400));
    assert.equal(activePresence(h, 'stats').length, 0);
    assert.equal(h.prepare('SELECT COUNT(*) n FROM panel_presence').get().n, 1);
});

test('avatarUrl prefers the guild avatar, then the account avatar, then the default', () => {
    const user = { id: '175928847299117063', avatar: 'a_abc' };
    assert.match(avatarUrl(user, { avatar: 'g1' }, '99'), /guilds\/99\/users\/175928847299117063\/avatars\/g1\.png/);
    assert.match(avatarUrl(user, null, '99'), /avatars\/175928847299117063\/a_abc\.gif/);
    assert.match(avatarUrl({ id: '175928847299117063' }, null, '99'), /embed\/avatars\/\d\.png$/);
});
