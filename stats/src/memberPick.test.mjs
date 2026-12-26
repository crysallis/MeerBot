import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSeason, seasonOptions, findMember, findMe } from './memberPick.mjs';

const seasons = [
    { id: 1, name: 'Crown of Ashes', active: 0, hasData: true },
    { id: 3, name: 'Waves of Intrigue', active: 0, hasData: false },
    { id: 8, name: 'Veil of Memories', active: 1, hasData: true },
];
const members = [{ id: 5, ingame_name: 'Sir_Bob' }, { id: 9, ingame_name: '张三' }];

test('seasonOptions keeps only seasons with data', () => {
    assert.deepEqual(seasonOptions(seasons).map(s => s.id), [1, 8]);
});

test('resolveSeason: all, a season with data, otherwise the active season', () => {
    assert.equal(resolveSeason('all', seasons), '');
    assert.equal(resolveSeason('1', seasons), '1');
    assert.equal(resolveSeason('3', seasons), '8');
    assert.equal(resolveSeason('99', seasons), '8');
    assert.equal(resolveSeason(undefined, seasons), '8');
    assert.equal(resolveSeason(null, seasons.filter(s => !s.active)), '');
});

test('findMember matches the exact name in any case', () => {
    assert.equal(findMember(members, 'sir_bob').id, 5);
    assert.equal(findMember(members, '张三').id, 9);
    assert.equal(findMember(members, 'Sir'), undefined);
    assert.equal(findMember(members, null), undefined);
});

test('findMe follows the member id, not a name frozen at login', () => {
    assert.equal(findMe(members, { memberId: 5, ingameName: 'Old_Name' }).ingame_name, 'Sir_Bob');
    assert.equal(findMe(members, { memberId: null, ingameName: 'Sir_Bob' }), undefined);
    assert.equal(findMe(members, null), undefined);
});
