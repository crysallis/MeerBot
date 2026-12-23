const test = require('node:test');
const assert = require('node:assert');
const { dispatchReaction } = require('./reactionGate');

const quietLog = { errors: [], error(...args) { this.errors.push(args.join(' ')); } };

function makeReaction({ partial = true, fetchFails = false } = {}) {
    const r = {
        partial,
        fetches: 0,
        message: { id: 'm1', channelId: 'c1' },
        async fetch() {
            this.fetches++;
            if (fetchFails) throw new Error('Unknown Message');
            this.partial = false;
            return this;
        },
    };
    return r;
}

function handler(name, claims, runs) {
    return { name, claims: () => claims, run: (reaction) => { runs.push([name, reaction.partial]); } };
}

test('a reaction nobody claims is never fetched and runs nothing', async () => {
    const runs = [];
    const reaction = makeReaction();
    const ran = await dispatchReaction(reaction, {}, [handler('a', false, runs), handler('b', false, runs)], quietLog);
    assert.deepStrictEqual(ran, []);
    assert.strictEqual(reaction.fetches, 0);
    assert.deepStrictEqual(runs, []);
});

test('a claimed partial reaction is fetched once, then only the claimers run, on the full reaction', async () => {
    const runs = [];
    const reaction = makeReaction();
    const ran = await dispatchReaction(reaction, {}, [
        handler('a', true, runs), handler('b', false, runs), handler('c', true, runs),
    ], quietLog);
    assert.deepStrictEqual(ran, ['a', 'c']);
    assert.strictEqual(reaction.fetches, 1);
    assert.deepStrictEqual(runs, [['a', false], ['c', false]]);
});

test('a reaction that is already complete is not fetched', async () => {
    const runs = [];
    const reaction = makeReaction({ partial: false });
    await dispatchReaction(reaction, {}, [handler('a', true, runs)], quietLog);
    assert.strictEqual(reaction.fetches, 0);
    assert.strictEqual(runs.length, 1);
});

test('a failed fetch runs nothing', async () => {
    const runs = [];
    const reaction = makeReaction({ fetchFails: true });
    const ran = await dispatchReaction(reaction, {}, [handler('a', true, runs)], quietLog);
    assert.deepStrictEqual(ran, []);
    assert.deepStrictEqual(runs, []);
});

test('one handler throwing, in its claim or its run, does not stop the others', async () => {
    const runs = [];
    const reaction = makeReaction({ partial: false });
    const ran = await dispatchReaction(reaction, {}, [
        { name: 'badClaim', claims: () => { throw new Error('db down'); }, run: () => runs.push('badClaim') },
        { name: 'badRun', claims: () => true, run: async () => { throw new Error('boom'); } },
        handler('good', true, runs),
    ], quietLog);
    assert.deepStrictEqual(ran, ['badRun', 'good']);
    assert.deepStrictEqual(runs, [['good', false]]);
});
