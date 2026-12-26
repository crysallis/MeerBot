const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildTestDb } = require('./build-test-db');

test('refuses to overwrite an existing file, before running Python', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-test-db-'));
    const out = path.join(dir, 'guild.db');
    fs.writeFileSync(out, 'keep me');
    try {
        assert.throws(
            () => buildTestDb({ minerDir: dir, out, python: 'no-such-python-should-never-run' }),
            (err) => err.message.includes(out) && err.message.includes('already exists'),
        );
        assert.equal(fs.readFileSync(out, 'utf8'), 'keep me');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
