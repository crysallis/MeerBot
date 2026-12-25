// Load environment variables first, before any modules are imported. The first test below
// requires slash-commands/*.js, which transitively requires utils/db.js · that module
// reads process.env.GUILD_DB_PATH at module-load time (not inside a function), so dotenv
// must run before that require chain fires or the DB connection fails.
require('dotenv').config();

const test = require('node:test');
const assert = require('node:assert/strict');
const { commandFiles } = require('./utils/commandFiles');

test('every slash command file exports a valid {data, execute} shape', () => {
  const files = commandFiles();
  assert.ok(files.length > 0, 'expected at least one slash command file');

  for (const file of files) {
    const cmd = require(file);
    assert.ok(cmd?.data, `${file}: missing "data" export`);
    assert.equal(typeof cmd.data.name, 'string', `${file}: data.name must be a string`);
    assert.equal(typeof cmd.execute, 'function', `${file}: missing "execute" function export`);
  }
});

test('admin/server.js loads without throwing', () => {
  assert.doesNotThrow(() => require('./admin/server.js'));
});

test('stats/server.js loads without throwing', () => {
  assert.doesNotThrow(() => require('./stats/server.js'));
});
