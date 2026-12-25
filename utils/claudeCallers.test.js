require('dotenv').config({ quiet: true });
const test = require('node:test');
const assert = require('node:assert/strict');
const Anthropic = require('@anthropic-ai/sdk');
const db = require('./db');
const claude = require('./claude');
const { outputTokenBudget } = require('./relayLimits');

const MessagesProto = Object.getPrototypeOf(new Anthropic({ apiKey: 'test-key' }).messages);

async function capture(replyText, fn) {
    const saved = { create: MessagesProto.create, usage: db.insertClaudeUsage };
    const sent = [];
    MessagesProto.create = async body => {
        sent.push(body);
        return { stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: replyText }] };
    };
    db.insertClaudeUsage = () => {};
    try { await fn(); } finally { MessagesProto.create = saved.create; db.insertClaudeUsage = saved.usage; }
    return sent;
}

test('MODELS point at Haiku 5.5 and Sonnet 5.6', () => {
    assert.deepEqual(claude.MODELS, { fast: 'claude-haiku-5-5', writer: 'claude-sonnet-5-6' });
});

test('complete() always sends an explicit effort, medium unless the caller picks one', async () => {
    const sent = await capture('ok', async () => {
        await claude.complete({ feature: 'test', messages: [] });
        await claude.complete({ feature: 'test', messages: [], effort: 'low' });
    });
    assert.deepEqual(sent.map(b => b.output_config), [{ effort: 'medium' }, { effort: 'low' }]);
});

test('the OG message runs at low effort with room for thinking', async () => {
    const { generateOgMessage } = require('./handlers/anniversaryCheck');
    const sent = await capture('Name made it.', () => generateOgMessage('Name', 2, '<@1>'));
    assert.equal(sent[0].max_tokens, 2048);
    assert.equal(sent[0].output_config.effort, 'low');
});

test('the relay runs at low effort on the fast model with the line budget', async () => {
    const { callClaude } = require('./handlers/translationRelayHandler');
    const sent = await capture('{"Spanish":["hola"]}', () => callClaude('English', ['Spanish'], ['hello'], 'relay-test'));
    assert.equal(sent[0].model, claude.MODELS.fast);
    assert.equal(sent[0].output_config.effort, 'low');
    assert.equal(sent[0].max_tokens, outputTokenBudget(['hello'], 1));
});

test('the newsletter writes on Sonnet at medium effort with a 16000 cap', () => {
    const { NEWSLETTER_REQUEST } = require('../slash-commands/newsletter');
    assert.deepEqual(NEWSLETTER_REQUEST, { model: claude.MODELS.writer, effort: 'medium', maxTokens: 16000 });
});

test('the relay sends a schema with one required string array per target language', async () => {
    const { callClaude } = require('./handlers/translationRelayHandler');
    const sent = await capture('{"Spanish":["hola"],"Russian":["привет"]}', () => callClaude('English', ['Spanish', 'Russian'], ['hello'], 'relay-test'));
    const lines = { type: 'array', items: { type: 'string' } };
    assert.deepEqual(sent[0].output_config.format, {
        type: 'json_schema',
        schema: { type: 'object', properties: { Spanish: lines, Russian: lines }, required: ['Spanish', 'Russian'], additionalProperties: false },
    });
});

test('Ask sends the {reply, flagged} schema', async () => {
    const { ASK_SCHEMA } = require('./handlers/askHandler');
    assert.deepEqual(ASK_SCHEMA, {
        type: 'object',
        properties: { reply: { type: 'string' }, flagged: { type: 'boolean' } },
        required: ['reply', 'flagged'],
        additionalProperties: false,
    });
});

test('the relay still rejects a translation with the wrong number of lines, which a schema cannot express', async () => {
    const { callClaude } = require('./handlers/translationRelayHandler');
    await assert.rejects(
        capture('{"Spanish":["hola"]}', () => callClaude('English', ['Spanish'], ['hello', 'bye'], 'relay-test')),
        /array of 2 line\(s\) for Spanish/);
});

test('an OG message too long for an embed falls back to the hand-written one', async () => {
    const { generateOgMessage } = require('./handlers/anniversaryCheck');
    let out;
    await capture('Name '.repeat(1000), async () => { out = await generateOgMessage('Name', 2, '<@1>'); });
    assert.match(out, /That's not nothing/);
    assert.ok(out.length <= 4096);
});

test('the relay schema lists a language once even when two channels share it', () => {
    const { translationSchema } = require('./handlers/translationRelayHandler');
    const schema = translationSchema(['Spanish', 'Spanish', 'Russian']);
    assert.deepEqual(schema.required, ['Spanish', 'Russian']);
    assert.deepEqual(Object.keys(schema.properties), ['Spanish', 'Russian']);
});
