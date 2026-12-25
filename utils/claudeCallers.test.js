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
