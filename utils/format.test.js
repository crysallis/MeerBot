const test = require('node:test');
const assert = require('node:assert/strict');
const { fmtPower, signedPower } = require('./format');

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
