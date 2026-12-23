const test = require('node:test');
const assert = require('node:assert/strict');
const { monthsLater, milestoneFor, nextAnniversary } = require('./anniversaryMath');

const d = s => new Date(`${s}T00:00:00Z`);

test('monthsLater clamps to the last day of a shorter month', () => {
    assert.equal(monthsLater(d('2026-01-31'), 1).toISOString().slice(0, 10), '2026-02-28');
    assert.equal(monthsLater(d('2026-08-31'), 6).toISOString().slice(0, 10), '2027-02-28');
    assert.equal(monthsLater(d('2026-11-15'), 3).toISOString().slice(0, 10), '2027-02-15');
});

test('milestoneFor finds month and year marks', () => {
    assert.equal(milestoneFor('2026-01-31', d('2026-02-28')), '1 month');
    assert.equal(milestoneFor('2026-06-10', d('2026-12-10')), '6 months');
    assert.equal(milestoneFor('2024-12-23', d('2026-12-23')), '2 years');
    assert.equal(milestoneFor('2025-12-23', d('2026-12-23')), '1 year');
    assert.equal(milestoneFor('2026-12-23', d('2026-12-23')), null);
    assert.equal(milestoneFor('not a date', d('2026-12-23')), null);
});

test('a Feb 29 join date still gets a yearly anniversary in a non-leap year', () => {
    assert.equal(milestoneFor('2024-02-29', d('2025-02-28')), '1 year');
    assert.equal(milestoneFor('2024-02-29', d('2025-03-01')), null);
    assert.equal(milestoneFor('2024-02-29', d('2028-02-29')), '4 years');
    const next = nextAnniversary('2024-02-29', d('2026-01-01'));
    assert.equal(next.date.toISOString().slice(0, 10), '2026-02-28');
    assert.equal(next.label, '2 years');
});

test('nextAnniversary picks the soonest upcoming mark', () => {
    const next = nextAnniversary('2026-11-20', d('2026-12-23'));
    assert.equal(next.label, '3 months');
    assert.equal(next.date.toISOString().slice(0, 10), '2027-02-20');
});
