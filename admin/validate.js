'use strict';
const { MONTHLY_LAST_DAY } = require('../utils/jobScheduler');

const PATTERN_TYPES  = ['contains', 'exact', 'regex', 'mention'];
const RESPONSE_TYPES = ['reply', 'message', 'emoji', 'dm'];
const REGEX_MAX = 30;

const blank = v => !String(v ?? '').trim();

function validateRecurrence(recurrence, dayOfMonth, lastDayOffset) {
    const [unit, n] = (recurrence || 'daily:1').split(':');
    const count = parseInt(n || '1', 10);
    if (!['daily', 'weekly', 'monthly'].includes(unit) || isNaN(count) || count < 1) {
        return 'recurrence must be daily:N, weekly:N, or monthly:N (N >= 1)';
    }
    if (unit === 'monthly') {
        const dom = parseInt(dayOfMonth, 10);
        if (dayOfMonth === undefined || dayOfMonth === null || isNaN(dom) || dom === 0 || dom < -1 || dom > 31) {
            return 'day_of_month is required for monthly recurrence (1-31, or -1 for last day of month)';
        }
    }
    // A leftover offset from switching the dropdown must not silently apply.
    if (lastDayOffset !== undefined && lastDayOffset !== null && lastDayOffset !== 0) {
        if (unit !== 'monthly' || parseInt(dayOfMonth, 10) !== MONTHLY_LAST_DAY) {
            return 'last_day_offset can only be set when day_of_month is -1 (last day of month)';
        }
        const offset = parseInt(lastDayOffset, 10);
        if (isNaN(offset) || offset < 0) return 'last_day_offset must be a non-negative integer';
    }
    return null;
}

function validateDaysOfWeek(daysOfWeek) {
    if (!daysOfWeek) return null;
    if (String(daysOfWeek) === '0') return 'select at least one day, or leave blank for every day';
    const days = String(daysOfWeek).split(',').map(s => parseInt(s.trim(), 10));
    if (days.some(d => isNaN(d) || d < 1 || d > 7)) return 'days_of_week must be comma-separated 1-7';
    return null;
}

function validateMentions(mentions) {
    if (!mentions) return null;
    if (!Array.isArray(mentions)) return 'mentions must be an array';
    for (const m of mentions) {
        if (!['everyone', 'here', 'role'].includes(m?.type)) return 'mentions[].type must be everyone, here, or role';
        if (m.type === 'role' && !m.id) return 'mentions[].id is required for role mentions';
    }
    return null;
}

// partial: an update checks only the fields it sends; a create needs them all plus a schedule.
function validateTextJob(job, { partial = false } = {}) {
    const checks = key => !partial || job[key] !== undefined;
    if (checks('name') && blank(job.name)) return 'name is required';
    if (checks('channel_id') && !job.channel_id) return 'channel_id is required';
    if (checks('body') && blank(job.body)) return 'body is required';
    if (!partial) {
        if (!job.fire_at || isNaN(new Date(job.fire_at))) return 'Invalid fire_at datetime';
        const recurErr = validateRecurrence(job.recurrence, job.day_of_month, job.last_day_offset);
        if (recurErr) return recurErr;
    }
    return validateDaysOfWeek(job.days_of_week) || validateMentions(job.mentions);
}

// Checks a whole rule: the request body on create, the stored row merged with the body on update.
function validateReactionRule(rule) {
    if (blank(rule.name)) return 'name is required';
    if (!PATTERN_TYPES.includes(rule.pattern_type)) return `pattern_type must be one of: ${PATTERN_TYPES.join(', ')}`;
    if (!RESPONSE_TYPES.includes(rule.response_type)) return `response_type must be one of: ${RESPONSE_TYPES.join(', ')}`;
    const hasEmbed = rule.embed_title || rule.embed_description || rule.embed_image_url || rule.embed_thumbnail_url || rule.embed_footer_text;
    if (blank(rule.response_content) && !hasEmbed && rule.response_type !== 'emoji') {
        return 'Provide response text, an embed, or both';
    }
    if (rule.pattern_type === 'regex') {
        const pattern = String(rule.pattern ?? '');
        if (pattern.length > REGEX_MAX) return `Regex pattern too long (max ${REGEX_MAX} characters)`;
        try { new RegExp(pattern); } catch { return 'Invalid regex pattern'; }
    }
    return null;
}

module.exports = { validateRecurrence, validateDaysOfWeek, validateMentions, validateTextJob, validateReactionRule };
