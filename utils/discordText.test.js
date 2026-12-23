require('dotenv').config({ quiet: true });
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('./discordText');

test('plural and truncate', () => {
    assert.equal(T.plural(1, 'week'), '1 week');
    assert.equal(T.plural(3, 'week'), '3 weeks');
    assert.equal(T.plural(2, 'person', 'people'), '2 people');
    assert.equal(T.truncate('abcdefgh', 6), 'abc...');
    assert.equal(T.truncate('abc', 6), 'abc');
});

test('fitLines never cuts a line and says how many were left out', () => {
    const lines = Array.from({ length: 10 }, (_, i) => `line ${i}`);
    assert.equal(T.fitLines(lines, 1000), lines.join('\n'));
    const cut = T.fitLines(lines, 40);
    assert.ok(cut.length <= 40, cut);
    assert.match(cut, /\n\.\.\.and \d+ more$/);
    const kept = cut.split('\n').slice(0, -1);
    assert.deepEqual(kept, lines.slice(0, kept.length));
    assert.equal(Number(cut.match(/and (\d+) more/)[1]), 10 - kept.length);
});

test('chunkLines packs whole lines up to the limit', () => {
    assert.deepEqual(T.chunkLines(['aaaa', 'bbbb', 'cccc'], 9), ['aaaa\nbbbb', 'cccc']);
});

test('ts reads Dates, ms and zoneless SQLite timestamps as UTC', () => {
    assert.equal(T.ts(new Date('2026-12-23T00:00:00Z'), 'D'), '<t:1797984000:D>');
    assert.equal(T.ts(1797984000000, 'R'), '<t:1797984000:R>');
    assert.equal(T.ts('2026-12-23 00:00:00'), '<t:1797984000:f>');
    assert.equal(T.ts('2026-12-23T00:00:00.000Z'), '<t:1797984000:f>');
});

test('buildPagedEmbeds splits a long list and keeps one message under 6000 characters', () => {
    const lines = Array.from({ length: 200 }, (_, i) => `\`${String(i + 1).padStart(3)}.\` **Member_${i}** · 123.4M · 1 day ago · 1200 act`);
    const embeds = T.buildPagedEmbeds({ title: 'Inactivity', lines, footer: 'Snapshot 2026-12-23' }).map(e => e.toJSON());
    assert.ok(embeds.length >= 2 && embeds.length <= 10);
    const total = embeds.reduce((n, e) => n + (e.title?.length ?? 0) + e.description.length + (e.footer?.text.length ?? 0), 0);
    assert.ok(total <= 6000, String(total));
    assert.ok(embeds.every(e => e.description.length <= 4096));
    assert.equal(embeds[0].title, 'Inactivity');
    assert.equal(embeds.at(-1).footer.text, 'Snapshot 2026-12-23');
    assert.match(embeds.at(-1).description, /\.\.\.and \d+ more$/);
});

test('buildPagedEmbeds keeps a short list in one embed with its header', () => {
    const [e, extra] = T.buildPagedEmbeds({ title: 'T', header: 'H', lines: ['a', 'b'] }).map(x => x.toJSON());
    assert.equal(extra, undefined);
    assert.equal(e.description, 'H\n\na\nb');
    assert.equal(T.buildPagedEmbeds({ title: 'T', lines: [] })[0].toJSON().description, 'Nobody.');
});
