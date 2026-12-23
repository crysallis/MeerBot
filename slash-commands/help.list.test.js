require('dotenv').config();
const test = require('node:test');
const assert = require('node:assert/strict');
const { COMMANDS, commandListText } = require('./help');

const EMBED_DESCRIPTION_LIMIT = 4096;
const EMBED_FIELD_LIMIT = 25;

test('/help list for a member who can see every command fits one embed description', () => {
    const all = Object.keys(COMMANDS);
    assert.ok(all.length > EMBED_FIELD_LIMIT, 'test only matters once there are more commands than embed fields');
    const text = commandListText(all);
    assert.ok(text.length <= EMBED_DESCRIPTION_LIMIT, `description is ${text.length} chars`);
    for (const k of all) assert.ok(text.includes(`**/${k}**`), `missing /${k}`);
    assert.ok(text.includes('**/help**'));
});

test('/help detail view of every command stays within the 25-field limit', () => {
    for (const [k, info] of Object.entries(COMMANDS)) {
        assert.ok(info.subcommands.length <= EMBED_FIELD_LIMIT, `/${k} has ${info.subcommands.length} subcommands`);
    }
});
