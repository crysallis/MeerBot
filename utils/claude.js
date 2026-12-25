const Anthropic = require('@anthropic-ai/sdk');
const db = require('./db');

const MODELS = {
    fast: 'claude-haiku-5-5',
    writer: 'claude-sonnet-5-6',
};

let client;
function getClient() {
    if (!client) client = new Anthropic();
    return client;
}

function recordUsage({ feature, refId, usage, targetCount }) {
    if (!usage) return;
    try {
        db.insertClaudeUsage({
            feature,
            refId: String(refId ?? 'unknown'),
            inputTokens: usage.input_tokens ?? 0,
            outputTokens: usage.output_tokens ?? 0,
            targetCount: targetCount ?? null,
        });
    } catch (err) {
        console.error(`[Claude] Could not record usage for ${feature}:`, err.message);
    }
}

async function complete({ feature, refId, model = MODELS.fast, system, messages, maxTokens = 1024, effort = 'medium', schema = null, targetCount = null }) {
    if (!feature) throw new Error('complete() needs a feature name for claude_usage');
    const request = { model, max_tokens: maxTokens, output_config: { effort }, messages };
    if (schema) request.output_config.format = { type: 'json_schema', schema };
    if (system) request.system = system;
    const response = await getClient().messages.create(request);
    recordUsage({ feature, refId, usage: response.usage, targetCount });
    const stop = response.stop_reason;
    if (stop === 'refusal') throw new Error(`Claude refused (${response.stop_details?.category ?? 'no category'})`);
    if (stop === 'max_tokens') throw new Error(`Claude reply cut off at max_tokens (${maxTokens})`);
    if (stop === 'schema_enforcement_failed') throw new Error('Claude reply failed schema enforcement');
    const textBlocks = (response.content ?? []).filter(b => b.type === 'text');
    const text = textBlocks.map(b => b.text).join('').trim();
    if (!text) throw new Error(`Claude returned an empty reply (stop_reason ${stop ?? 'unknown'})`);
    const data = schema ? parseJson(textBlocks.at(-1).text) : undefined;
    return { text, data, usage: response.usage, response };
}

function parseJson(raw) {
    try {
        return JSON.parse(raw);
    } catch (err) {
        err.message += ` | raw reply starts: ${JSON.stringify(String(raw ?? '').slice(0, 300))}`;
        throw err;
    }
}

module.exports = { MODELS, complete, recordUsage };
