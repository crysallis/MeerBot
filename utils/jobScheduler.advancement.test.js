require('dotenv').config();

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { nextFire, nextDailyAt, nextWeeklyAt, DUE_JOBS_SQL, MONTHLY_LAST_DAY } = require('./jobScheduler');

test('tick query carries last_day_offset through to nextFire', () => {
  const h = new Database(':memory:');
  h.exec(`
    CREATE TABLE scheduled_jobs (id INTEGER PRIMARY KEY, type TEXT, fire_at TEXT, recurrence TEXT,
      day_of_month INTEGER, last_day_offset INTEGER, created_at TEXT, enabled INTEGER DEFAULT 1);
    CREATE TABLE remindme_jobs (job_id INTEGER, user_id TEXT, channel_id TEXT, guild_id TEXT, message TEXT);
    CREATE TABLE script_jobs (job_id INTEGER, handler_path TEXT, args TEXT);
    CREATE TABLE recruitment_followups (job_id INTEGER, user_id TEXT, channel_id TEXT, recruitment_id INTEGER);
    CREATE TABLE recruitment (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE text_jobs (job_id INTEGER, name TEXT, channel_id TEXT, title TEXT, body TEXT,
      mentions TEXT, days_of_week TEXT, log_name TEXT);
  `);
  h.prepare(`INSERT INTO scheduled_jobs (type, fire_at, recurrence, day_of_month, last_day_offset, created_at)
             VALUES ('text_job', '2020-01-29T00:00:00.000Z', 'monthly:1', ?, 2, '2020-01-01')`).run(MONTHLY_LAST_DAY);

  const [row] = h.prepare(DUE_JOBS_SQL).all();
  assert.equal(row.last_day_offset, 2);

  const next = new Date(nextFire(row));
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  assert.equal(next.getUTCDate(), lastDay - 2);
});

test('nextFire: daily:1 advances by exactly one day', () => {
  // Use a future fire_at to test pure advancement without triggering fast-forward logic.
  // The function should add exactly one day to the fire_at time.
  const now = Date.now();
  const futureTime = new Date(now + 25 * 60 * 60 * 1000); // 25 hours in the future
  const fireAt = futureTime.toISOString();
  const job = { fire_at: fireAt, recurrence: 'daily:1' };
  const result = new Date(nextFire(job));
  const expected = new Date(new Date(fireAt).getTime() + 24 * 60 * 60 * 1000);
  assert.equal(result.getTime(), expected.getTime());
});

test('nextFire: weekly:2 advances by 14 days', () => {
  // Use a future fire_at to test pure advancement without triggering fast-forward logic.
  const now = Date.now();
  const futureTime = new Date(now + 25 * 60 * 60 * 1000); // 25 hours in the future
  const fireAt = futureTime.toISOString();
  const job = { fire_at: fireAt, recurrence: 'weekly:2' };
  const result = new Date(nextFire(job));
  const expected = new Date(new Date(fireAt).getTime() + 14 * 24 * 60 * 60 * 1000);
  assert.equal(result.getTime(), expected.getTime());
});

test('nextFire: fast-forwards past multiple missed intervals', () => {
  // fire_at is 10 days in the past relative to "now" at test-run time --
  // daily:1 must skip forward to the next occurrence strictly after now,
  // not just add one day to the stale fire_at.
  const baseNow = Date.now();
  const staleFireAt = new Date(baseNow - 10 * 24 * 60 * 60 * 1000).toISOString();
  const job = { fire_at: staleFireAt, recurrence: 'daily:1' };
  const result = new Date(nextFire(job));
  assert.ok(result.getTime() > baseNow, 'next fire time must be in the future');
  assert.ok(result.getTime() - baseNow <= 24 * 60 * 60 * 1000, 'next fire time must be within one day from now');
});

test('nextFire: defaults to daily:1 when recurrence is missing', () => {
  // Use a future fire_at to test pure advancement without triggering fast-forward logic.
  const now = Date.now();
  const futureTime = new Date(now + 25 * 60 * 60 * 1000);
  const fireAt = futureTime.toISOString();
  const job = { fire_at: fireAt };
  const result = new Date(nextFire(job));
  const expected = new Date(new Date(fireAt).getTime() + 24 * 60 * 60 * 1000);
  assert.equal(result.getTime(), expected.getTime());
});

test('nextDailyAt: returns tomorrow if the target time today has already passed', () => {
  const now = new Date();
  const pastHour = (now.getUTCHours() - 1 + 24) % 24;
  const result = new Date(nextDailyAt(pastHour, 0));
  assert.ok(result.getTime() > now.getTime(), 'must be in the future');
});

test('nextDailyAt: lands on the requested UTC clock time within the next day', () => {
  const now = Date.now();
  const result = new Date(nextDailyAt(7, 5));
  assert.equal(result.getUTCHours(), 7);
  assert.equal(result.getUTCMinutes(), 5);
  assert.ok(result.getTime() > now && result.getTime() <= now + 24 * 60 * 60 * 1000);
});

test('nextWeeklyAt: returns a date on the requested day of week', () => {
  const result = new Date(nextWeeklyAt(3, 9, 0)); // Wednesday
  assert.equal(result.getUTCDay(), 3);
});
