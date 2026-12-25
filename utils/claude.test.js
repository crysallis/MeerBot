require('dotenv').config({ quiet: true });
const test = require('node:test');
const assert = require('node:assert/strict');
const Anthropic = require('@anthropic-ai/sdk');
const db = require('./db');
const claude = require('./claude');

const MessagesProto = Object.getPrototypeOf(new Anthropic({ apiKey: 'test-key' }).messages);

async function withFakeApi(reply, fn) {
    const saved = MessagesProto.create;
    const sent = [];
    MessagesProto.create = async body => {
        sent.push(body);
        return { usage: { input_tokens: 11, output_tokens: 7 }, content: [{ type: 'text', text: reply }] };
    };
    try { return await fn(sent); } finally { MessagesProto.create = saved; }
}

const usageRows = (feature, refId) =>
    db.prepare('SELECT * FROM claude_usage WHERE feature = ? AND ref_id = ?').all(feature, refId);

test('complete() sends the request and always records usage under its feature', async () => {
    const refId = `claude-test-${Date.now()}`;
    await withFakeApi('  hello  ', async sent => {
        const { text } = await claude.complete({ feature: 'translation', refId, targetCount: 2, system: 'sys', messages: [{ role: 'user', content: 'hi' }], maxTokens: 50 });
        assert.equal(text, 'hello');
        assert.deepEqual(sent[0], { model: claude.MODELS.fast, max_tokens: 50, output_config: { effort: 'medium' }, system: 'sys', messages: [{ role: 'user', content: 'hi' }] });
    });
    const rows = usageRows('translation', refId);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].input_tokens, rows[0].output_tokens, rows[0].target_count], [11, 7, 2]);
    db.prepare('DELETE FROM claude_usage WHERE ref_id = ?').run(refId);
});

test('the OG anniversary message now records its usage', async () => {
    const { generateOgMessage } = require('./handlers/anniversaryCheck');
    const name = `OgTest${Date.now()}`;
    const out = await withFakeApi(`${name} has been here forever.`, () => generateOgMessage(name, 2, '<@1>'));
    assert.equal(out, '<@1> has been here forever.');
    assert.equal(usageRows('anniversary', name).length, 1);
    db.prepare('DELETE FROM claude_usage WHERE ref_id = ?').run(name);
});

test('complete() refuses a call with no feature, so nothing goes unrecorded', async () => {
    await assert.rejects(claude.complete({ messages: [] }), /feature/);
});

async function withFakeResponse(response, fn) {
    const saved = MessagesProto.create;
    MessagesProto.create = async () => ({ usage: { input_tokens: 5, output_tokens: 3 }, ...response });
    try { return await fn(); } finally { MessagesProto.create = saved; }
}

for (const [label, response, pattern] of [
    ['a refusal, naming its category', { stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] }, /refus.*cyber/i],
    ['a reply cut off at max_tokens', { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"a":' }] }, /max_tokens/],
    ['a failed schema', { stop_reason: 'schema_enforcement_failed', content: [{ type: 'text', text: '{}' }] }, /schema/],
    ['an empty reply (thinking only)', { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }] }, /empty/i],
]) {
    test(`complete() throws on ${label}, after recording usage`, async () => {
        const refId = `claude-badstop-${Date.now()}-${Math.random()}`;
        await withFakeResponse(response, () =>
            assert.rejects(claude.complete({ feature: 'translation', refId, messages: [{ role: 'user', content: 'hi' }] }), pattern));
        assert.equal(usageRows('translation', refId).length, 1);
        db.prepare('DELETE FROM claude_usage WHERE ref_id = ?').run(refId);
    });
}

test('complete() ignores thinking blocks and returns only the text', async () => {
    const refId = `claude-thinking-${Date.now()}`;
    const { text } = await withFakeResponse({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'answer' }] },
        () => claude.complete({ feature: 'translation', refId, messages: [{ role: 'user', content: 'hi' }] }));
    assert.equal(text, 'answer');
    db.prepare('DELETE FROM claude_usage WHERE ref_id = ?').run(refId);
});

test('complete() with a schema sends it as output_config.format and returns the parsed data', async () => {
    const schema = { type: 'object', properties: { a: { type: 'integer' } }, required: ['a'], additionalProperties: false };
    const saved = MessagesProto.create;
    const sent = [];
    MessagesProto.create = async body => {
        sent.push(body);
        return { stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"a":1}' }] };
    };
    const refId = `claude-schema-${Date.now()}`;
    try {
        const { data } = await claude.complete({ feature: 'translation', refId, messages: [], effort: 'low', schema });
        assert.deepEqual(data, { a: 1 });
        assert.deepEqual(sent[0].output_config, { effort: 'low', format: { type: 'json_schema', schema } });
    } finally { MessagesProto.create = saved; }
    db.prepare('DELETE FROM claude_usage WHERE ref_id = ?').run(refId);
});

test('complete() with a schema throws and quotes the raw reply when it is not JSON', async () => {
    const refId = `claude-schema-bad-${Date.now()}`;
    await withFakeResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] }, () =>
        assert.rejects(claude.complete({ feature: 'translation', refId, messages: [], schema: { type: 'object' } }), /raw reply starts: "not json"/));
    db.prepare('DELETE FROM claude_usage WHERE ref_id = ?').run(refId);
});
