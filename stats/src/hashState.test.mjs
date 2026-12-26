import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHash, buildHash, pickOption, rememberHash, takeRememberedHash } from './hashState.mjs';

test('parses tab, member and params', () => {
    assert.deepEqual(parseHash('#power?season=4&warband=RiffRaff'), { tab: 'power', member: null, params: { season: '4', warband: 'RiffRaff' } });
    assert.deepEqual(parseHash('#member/Sir_Bob%20%C3%98?season=8'), { tab: 'member', member: 'Sir_Bob Ø', params: { season: '8' } });
    assert.deepEqual(parseHash(''), { tab: null, member: null, params: {} });
    assert.deepEqual(parseHash('#member'), { tab: 'member', member: null, params: {} });
});

test('a malformed member name does not throw', () => {
    assert.equal(parseHash('#member/%E0%A4%A').member, '%E0%A4%A');
});

test('build is the inverse of parse', () => {
    for (const h of ['#power?season=4&warband=RiffRaff', '#member/%E5%BC%A0%E4%B8%89', '#guildduel', '#member/Sir_Bob%20%C3%98?season=8']) {
        assert.equal(buildHash(parseHash(h)), h);
    }
});

test('empty params are left out of the hash', () => {
    assert.equal(buildHash({ tab: 'power', member: null, params: { season: '', warband: 'Kingdom' } }), '#power?warband=Kingdom');
});

test('pickOption ignores values that are not offered', () => {
    assert.equal(pickOption(['', '3', '4'], '4'), '4');
    assert.equal(pickOption(['', '3'], '9'), null);
    assert.equal(pickOption(['a'], undefined), null);
});

test('a remembered hash is returned once', () => {
    const s = new Map();
    const storage = { getItem: k => s.get(k) ?? null, setItem: (k, v) => s.set(k, v), removeItem: k => s.delete(k) };
    rememberHash(storage, '#member/X');
    assert.equal(takeRememberedHash(storage), '#member/X');
    assert.equal(takeRememberedHash(storage), null);
    rememberHash(storage, '');
    assert.equal(takeRememberedHash(storage), null);
});
