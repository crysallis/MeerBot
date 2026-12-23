const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { fmtPower, signedPower, formatDamage } = require('./format');

test('formatDamage matches the stats site copy for every size', async () => {
    const stats = await import(pathToFileURL(path.join(__dirname, '../stats/src/charts/guildDuelDamage.mjs')).href);
    const samples = [4.2e8, 999e6, 1e9, 5.18e9, 13.7e9, 99.96e9, 100e9, 567e9, 1234.5e9, 25e12];
    for (const d of samples) assert.equal(formatDamage(d), stats.formatDamage(d), String(d));
    assert.equal(formatDamage(1234.5e9), '1,235B');
    assert.equal(formatDamage(5.18e9), '5.2B');
});

test('fmtPower keeps millions for negative values and uses the empty marker', () => {
    assert.equal(fmtPower(-2_000_000), '-2.0M');
    assert.equal(fmtPower(-250_000), '-250K');
    assert.equal(fmtPower(3_400_000), '3.4M');
    assert.equal(fmtPower(999_499), '999K');
    assert.equal(fmtPower(0), '·');
    assert.equal(fmtPower(null, '0'), '0');
});

test('signedPower always carries a sign', () => {
    assert.equal(signedPower(1_500_000), '+1.5M');
    assert.equal(signedPower(-40_000), '-40K');
    assert.equal(signedPower(0), '+0');
});
