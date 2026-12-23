const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { commandFiles, SLASH_DIR } = require('./commandFiles');

test('commandFiles lists command modules and never a test file', () => {
    const files = commandFiles();
    assert.ok(files.length > 0);
    assert.ok(files.every(f => f.endsWith('.js') && !f.endsWith('.test.js')));
    assert.ok(fs.readdirSync(SLASH_DIR).some(f => f.endsWith('.test.js')), 'fixture: slash-commands has test files to skip');
});

test('no loader reads slash-commands/ without commandFiles', () => {
    const root = path.join(__dirname, '..');
    for (const rel of ['index.js', 'deploy-commands.js', 'admin/server.js']) {
        const src = fs.readFileSync(path.join(root, rel), 'utf8');
        assert.ok(!/readdirSync/.test(src), `${rel} reads a directory directly; use utils/commandFiles`);
    }
});
