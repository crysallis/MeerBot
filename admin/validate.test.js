'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateRecurrence, validateTextJob, validateReactionRule } = require('./validate');

const job = { name: 'n', channel_id: '1', body: 'b', fire_at: '2027-01-01T00:00:00Z', recurrence: 'daily:1' };

test('a full text job needs name, channel, body, a date and a valid schedule', () => {
    assert.equal(validateTextJob(job), null);
    assert.equal(validateTextJob({ ...job, name: ' ' }), 'name is required');
    assert.equal(validateTextJob({ ...job, channel_id: '' }), 'channel_id is required');
    assert.equal(validateTextJob({ ...job, body: undefined }), 'body is required');
    assert.equal(validateTextJob({ ...job, fire_at: 'soon' }), 'Invalid fire_at datetime');
    assert.match(validateTextJob({ ...job, recurrence: 'hourly:1' }), /recurrence must be/);
    assert.match(validateTextJob({ ...job, days_of_week: '0' }), /at least one day/);
    assert.match(validateTextJob({ ...job, mentions: [{ type: 'role' }] }), /id is required/);
});

test('a partial text job checks only what it sends', () => {
    assert.equal(validateTextJob({ title: 'x' }, { partial: true }), null);
    assert.equal(validateTextJob({ body: '' }, { partial: true }), 'body is required');
    assert.match(validateTextJob({ days_of_week: '9' }, { partial: true }), /1-7/);
});

test('recurrence rules', () => {
    assert.equal(validateRecurrence('monthly:1', -1, 3), null);
    assert.match(validateRecurrence('monthly:1', 0), /day_of_month/);
    assert.match(validateRecurrence('daily:1', null, 2), /last_day_offset can only/);
    assert.match(validateRecurrence('monthly:1', 15, 2), /last_day_offset can only/);
});

const rule = { name: 'r', pattern: 'hi', pattern_type: 'contains', response_type: 'reply', response_content: 'yo' };

test('reaction rule checks', () => {
    assert.equal(validateReactionRule(rule), null);
    assert.equal(validateReactionRule({ ...rule, name: '' }), 'name is required');
    assert.match(validateReactionRule({ ...rule, pattern_type: 'fuzzy' }), /pattern_type must be/);
    assert.match(validateReactionRule({ ...rule, response_type: 'shout' }), /response_type must be/);
    assert.match(validateReactionRule({ ...rule, response_content: '' }), /response text, an embed/);
    assert.equal(validateReactionRule({ ...rule, response_content: '', embed_title: 'T' }), null);
    assert.equal(validateReactionRule({ ...rule, response_type: 'emoji', response_content: '' }), null);
    assert.match(validateReactionRule({ ...rule, pattern_type: 'regex', pattern: 'a'.repeat(31) }), /too long/);
    assert.equal(validateReactionRule({ ...rule, pattern_type: 'regex', pattern: '(' }), 'Invalid regex pattern');
    assert.equal(validateReactionRule({ ...rule, pattern_type: 'regex', pattern: undefined }), null);
});
