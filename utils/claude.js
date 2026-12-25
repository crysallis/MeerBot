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

async function complete({ feature, refId, model = MODELS.fast, system, messages, maxTokens = 1024, effort = 'medium', targetCount = null }) {
    if (!feature) throw new Error('complete() needs a feature name for claude_usage');
    const request = { model, max_tokens: maxTokens, output_config: { effort }, messages };
    if (system) request.system = system;
    const response = await getClient().messages.create(request);
    recordUsage({ feature, refId, usage: response.usage, targetCount });
    const stop = response.stop_reason;
    if (stop === 'refusal') throw new Error(`Claude refused (${response.stop_details?.category ?? 'no category'})`);
    if (stop === 'max_tokens') throw new Error(`Claude reply cut off at max_tokens (${maxTokens})`);
    if (stop === 'schema_enforcement_failed') throw new Error('Claude reply failed schema enforcement');
    const text = (response.content ?? []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
    if (!text) throw new Error(`Claude returned an empty reply (stop_reason ${stop ?? 'unknown'})`);
    return { text, usage: response.usage, response };
}

// Safety net, kept even though the prompts forbid code fences: an explicit instruction makes a
// fence rare, not impossible (2026-08-09 probe: 0/3 fenced with the instruction, 3/3 without).
function stripCodeFence(text) {
    const fenced = String(text ?? '').match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/);
    return fenced ? fenced[1].trim() : String(text ?? '');
}

function* jsonObjects(text) {
    const s = String(text ?? '');
    let depth = 0, start = -1, inString = false, escaped = false;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
        } else if (ch === '"') {
            if (depth > 0) inString = true;
        } else if (ch === '{') {
            if (depth === 0) start = i;
            depth++;
        } else if (ch === '}' && depth > 0) {
            depth--;
            if (depth === 0) {
                try { yield JSON.parse(s.slice(start, i + 1)); } catch { /* not JSON, keep scanning */ }
            }
        }
    }
}

// Haiku sometimes adds prose before the JSON, or a note or second object after it, which a
// whole-string JSON.parse rejects. Fall back to the first complete object that parses.
function extractJson(raw) {
    const text = stripCodeFence(raw);
    try {
        return JSON.parse(text);
    } catch (err) {
        const first = jsonObjects(text).next();
        if (!first.done) return first.value;
        err.message += ` | raw reply starts: ${JSON.stringify(String(raw ?? '').slice(0, 300))}`;
        throw err;
    }
}

module.exports = { MODELS, complete, recordUsage, stripCodeFence, jsonObjects, extractJson };
