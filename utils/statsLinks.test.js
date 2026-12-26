const test = require('node:test');
const assert = require('node:assert/strict');
const { statsUrl, memberStatsUrl, statsLinkRow } = require('./statsLinks');

test('builds the site URL from a bare host', () => {
    assert.equal(statsUrl('', 'stats.example.com'), 'https://stats.example.com/');
    assert.equal(statsUrl('?tab=guildduel', 'stats.example.com'), 'https://stats.example.com/?tab=guildduel');
});

test('a host given with a scheme or trailing slash still gives one clean URL', () => {
    assert.equal(statsUrl('', ' https://stats.example.com/ '), 'https://stats.example.com/');
});

test('no host means no URL', () => {
    assert.equal(statsUrl('', ''), null);
    assert.equal(memberStatsUrl('Crysallis', ''), null);
    assert.equal(statsUrl('', null), null);
});

test('member URL encodes the in-game name', () => {
    assert.equal(memberStatsUrl('Sir_Bob Ø', 'h.io'), 'https://h.io/?tab=member&name=Sir_Bob%20%C3%98');
});

test('link row is a single link button, or null without a URL', () => {
    const row = statsLinkRow('Full stats', 'https://h.io/').toJSON();
    assert.equal(row.components[0].style, 5);
    assert.equal(row.components[0].url, 'https://h.io/');
    assert.equal(row.components[0].label, 'Full stats');
    assert.equal(statsLinkRow('Full stats', null), null);
});
