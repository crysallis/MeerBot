require('dotenv').config({ quiet: true });
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const os = require('os');

test('tests run against a temp copy of the guild DB, never the real one', () => {
    const p = process.env.GUILD_DB_PATH;
    assert.ok(p, 'GUILD_DB_PATH is unset, run tests with npm test');
    assert.strictEqual(p, process.env.MEERBOT_TEST_DB);
    assert.ok(path.resolve(p).startsWith(path.resolve(os.tmpdir())), `${p} is not in the temp dir`);
});

test('utils/db opens the temp copy', () => {
    const db = require('../utils/db');
    assert.strictEqual(path.resolve(db.name), path.resolve(process.env.MEERBOT_TEST_DB));
});

test('real API keys and relay webhook credentials never reach a test', () => {
    assert.strictEqual(process.env.ANTHROPIC_API_KEY, 'test-key-not-real');
    assert.strictEqual(process.env.DISCORD_TOKEN, 'test-token-not-real');
    const db = require('../utils/db');
    const withCreds = db.prepare('SELECT COUNT(*) AS n FROM translation_relay_channels WHERE webhook_token IS NOT NULL AND channel_id NOT GLOB \'*[^0-9]*\'').get().n;
    assert.strictEqual(withCreds, 0);
});
