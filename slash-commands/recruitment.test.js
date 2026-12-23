require('dotenv').config({ quiet: true });
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../utils/db');
const { removeProspect } = require('./recruitment');

test('removing a prospect also deletes its pending follow-up job', () => {
    const now = new Date().toISOString();
    const prospect = db.prepare("INSERT INTO recruitment (name, power, contacted_at, status, created_by, created_at) VALUES (?, 0, ?, 'scouting', 'test', ?)").run(`fixture-prospect-${Date.now()}`, now, now).lastInsertRowid;
    const job = db.prepare("INSERT INTO scheduled_jobs (type, fire_at, recurrence, created_at) VALUES ('recruitment_followup', ?, null, ?)").run(now, now).lastInsertRowid;
    db.prepare('INSERT INTO recruitment_followups (job_id, user_id, recruitment_id, channel_id) VALUES (?, ?, ?, ?)').run(job, 'test', prospect, 'chan');
    try {
        removeProspect(prospect);
        assert.equal(db.prepare('SELECT COUNT(*) n FROM recruitment WHERE id = ?').get(prospect).n, 0);
        assert.equal(db.prepare('SELECT COUNT(*) n FROM scheduled_jobs WHERE id = ?').get(job).n, 0);
        assert.equal(db.prepare('SELECT COUNT(*) n FROM recruitment_followups WHERE recruitment_id = ?').get(prospect).n, 0);
    } finally {
        db.prepare('DELETE FROM scheduled_jobs WHERE id = ?').run(job);
        db.prepare('DELETE FROM recruitment WHERE id = ?').run(prospect);
    }
});
