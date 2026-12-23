require('dotenv').config({ quiet: true });
const test = require('node:test');
const assert = require('node:assert/strict');
const { lastYearWindow } = require('./birthdayCheck');

test('lastYearWindow spans 14 days either side, across month ends', () => {
    const w = lastYearWindow(12, 3, new Date('2026-12-22T00:00:00Z'));
    assert.equal(w.target, '2025-12-03T00:00:00.000Z');
    assert.equal(w.start, '2025-11-19T00:00:00.000Z');
    assert.equal(w.end, '2025-12-18T00:00:00.000Z');
    const late = lastYearWindow(1, 28, new Date('2026-12-22T00:00:00Z'));
    assert.equal(late.end, '2025-02-12T00:00:00.000Z');
});
