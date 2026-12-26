import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUrl, buildUrl, pickOption, rememberUrl, takeRememberedUrl } from './urlState.mjs';

test('parses tab, name, filters and the preview flag', () => {
    assert.deepEqual(parseUrl('?tab=power&power-season=4&warband=RiffRaff'), { tab: 'power', member: null, params: { 'power-season': '4', warband: 'RiffRaff' }, preview: false });
    assert.deepEqual(parseUrl('?tab=member&name=Sir_Bob%20%C3%98&season=8&preview'), { tab: 'member', member: 'Sir_Bob Ø', params: { season: '8' }, preview: true });
    assert.deepEqual(parseUrl(''), { tab: null, member: null, params: {}, preview: false });
    assert.deepEqual(parseUrl('?preview'), { tab: null, member: null, params: {}, preview: true });
});

test('a malformed value does not throw', () => {
    assert.equal(parseUrl('?tab=member&name=%E0%A4%A').member, '%E0%A4%A');
});

test('build is the inverse of parse', () => {
    for (const s of ['?tab=power&power-season=4&warband=RiffRaff', '?tab=member&name=%E5%BC%A0%E4%B8%89', '?tab=guildduel', '?tab=member&name=Sir_Bob%20%C3%98&season=8&preview', '?tab=member&name=a%2Bb%26c%3Dd%25']) {
        assert.equal(buildUrl(parseUrl(s)), s);
    }
});

test('names with plus, ampersand, equals and percent round-trip', () => {
    assert.equal(parseUrl(buildUrl({ tab: 'member', member: 'a+b&c=d%' })).member, 'a+b&c=d%');
});

test('empty filters are left out and the flag goes last', () => {
    assert.equal(buildUrl({ tab: 'power', params: { 'power-season': '', warband: 'Kingdom' } }), '?tab=power&warband=Kingdom');
    assert.equal(buildUrl({ tab: 'overview', preview: true }), '?tab=overview&preview');
    assert.equal(buildUrl({ tab: null }), '/');
    assert.equal(buildUrl({ tab: null, preview: true }), '?preview');
});

test('pickOption ignores values that are not offered', () => {
    assert.equal(pickOption(['', '3', '4'], '4'), '4');
    assert.equal(pickOption(['', '3'], '9'), null);
    assert.equal(pickOption(['a'], undefined), null);
});

test('a remembered address is returned once', () => {
    const s = new Map();
    const storage = { getItem: k => s.get(k) ?? null, setItem: (k, v) => s.set(k, v), removeItem: k => s.delete(k) };
    rememberUrl(storage, '?tab=member&name=X');
    assert.equal(takeRememberedUrl(storage), '?tab=member&name=X');
    assert.equal(takeRememberedUrl(storage), null);
    rememberUrl(storage, '');
    assert.equal(takeRememberedUrl(storage), null);
});
