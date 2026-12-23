const test = require('node:test');
const assert = require('node:assert/strict');
const { createChartUrl } = require('./quickchart');

const respond = (ok, body) => async () => ({ ok, status: ok ? 200 : 500, statusText: ok ? 'OK' : 'Server Error', json: async () => body });

test('createChartUrl returns the url on success', async () => {
    assert.equal(await createChartUrl({}, respond(true, { url: 'https://quickchart.io/chart/render/x' })), 'https://quickchart.io/chart/render/x');
});

test('createChartUrl returns null on an error status, a missing url, or a network failure', async () => {
    assert.equal(await createChartUrl({}, respond(false, { error: 'boom' })), null);
    assert.equal(await createChartUrl({}, respond(true, { success: false })), null);
    assert.equal(await createChartUrl({}, async () => { throw new Error('ECONNRESET'); }), null);
});
