const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const titles = require('../titlePosts');
const {
    EASTER_EGGS_FORUM_ID,
    handleTitlePost,
    handleTitlePostEdit,
    handleTitlePostDelete,
} = require('./titlePostHandler');

const THREAD_ID = 'thread-1';

function freshDb() {
    const h = new Database(':memory:');
    titles.ensureTitlePostSchema(h);
    return h;
}

function makeMessage({ id, content, parentId = EASTER_EGGS_FORUM_ID, authorId = 'user1', reacts, createdAt = '2026-09-17T12:00:00.000Z' }) {
    return {
        id,
        content,
        channelId: THREAD_ID,
        channel: { id: THREAD_ID, parentId, isThread: () => true },
        author: { id: authorId },
        url: `https://discord.com/channels/g/${THREAD_ID}/${id}`,
        createdAt: new Date(createdAt),
        react: async emoji => { if (reacts) reacts.push(emoji); },
    };
}

test('extractTitle pulls the bracket at the start of a message', () => {
    assert.strictEqual(
        titles.extractTitle('[Exemplar]\nAfter finding 3 pigeons, switch to night and go to the location on the map'),
        'Exemplar'
    );
});

test('extractTitle returns null for chatter with no leading bracket', () => {
    assert.strictEqual(titles.extractTitle('the last pigeon'), null);
    assert.strictEqual(titles.extractTitle('I really love discovering these and posting them.'), null);
    assert.strictEqual(titles.extractTitle(''), null);
});

test('extractTitle ignores a bracket that is not at the start of the message', () => {
    assert.strictEqual(titles.extractTitle('go talk to Marshell to get the [Stuck] title'), null);
});

test('handleTitlePost saves a new title post and reacts', async () => {
    const h = freshDb();
    const reacts = [];
    handleTitlePost(makeMessage({ id: 'm1', content: '[Stuck]\nFind Marshell, talk to him, and get the title', reacts }), h);
    await new Promise(r => setTimeout(r, 0));

    const rows = titles.getTitlePosts(h, 'Stuck');
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].message_id, 'm1');
    assert.strictEqual(rows[0].thread_id, THREAD_ID);
    assert.strictEqual(rows[0].posted_by, 'user1');
    assert.deepStrictEqual(reacts, ['💾']);
});

test('handleTitlePost ignores messages outside the easter-eggs forum', () => {
    const h = freshDb();
    handleTitlePost(makeMessage({ id: 'm2', content: '[Stuck]\nsome text', parentId: '999' }), h);
    assert.strictEqual(titles.getTitlePosts(h, 'Stuck').length, 0);
});

test('handleTitlePost ignores messages with no bracket (plain chatter)', () => {
    const h = freshDb();
    const reacts = [];
    handleTitlePost(makeMessage({ id: 'm3', content: 'the last pigeon', reacts }), h);
    assert.strictEqual(h.prepare('SELECT COUNT(*) AS n FROM title_posts').get().n, 0);
    assert.deepStrictEqual(reacts, []);
});

test('two different messages referencing the same title both get stored', () => {
    const h = freshDb();
    handleTitlePost(makeMessage({ id: 'm4', content: '[Fledgling]\nGo talk to Aurora', authorId: 'a' }), h);
    handleTitlePost(makeMessage({ id: 'm5', content: '[Fledgling]\nBetter writeup with screenshots', authorId: 'b' }), h);
    assert.deepStrictEqual(titles.getTitlePosts(h, 'Fledgling').map(r => r.message_id).sort(), ['m4', 'm5']);
});

test('getTitlePosts is case-insensitive', () => {
    const h = freshDb();
    handleTitlePost(makeMessage({ id: 'm6', content: '[Exemplar]\ntext' }), h);
    assert.strictEqual(titles.getTitlePosts(h, 'exemplar').length, 1);
    assert.strictEqual(titles.getTitlePosts(h, 'EXEMPLAR').length, 1);
});

test('an edit changes the title in place and keeps the original author and date', () => {
    const h = freshDb();
    handleTitlePost(makeMessage({ id: 'm7', content: "[Sutck]\ntypo'd title", authorId: 'orig' }), h);
    handleTitlePostEdit(makeMessage({ id: 'm7', content: '[Stuck]\nfixed the typo', authorId: 'other', createdAt: '2026-12-01T00:00:00.000Z' }), h);

    assert.strictEqual(titles.getTitlePosts(h, 'Sutck').length, 0);
    const [row] = titles.getTitlePosts(h, 'Stuck');
    assert.strictEqual(row.posted_by, 'orig');
    assert.strictEqual(row.posted_at, '2026-09-17T12:00:00.000Z');
});

test('an edit that removes the bracket removes the row', () => {
    const h = freshDb();
    handleTitlePost(makeMessage({ id: 'm8', content: '[Stuck]\noriginal' }), h);
    handleTitlePostEdit(makeMessage({ id: 'm8', content: 'never mind, deleting the bracket' }), h);
    assert.strictEqual(titles.getTitlePosts(h, 'Stuck').length, 0);
});

test('deleting a title post removes it', () => {
    const h = freshDb();
    handleTitlePost(makeMessage({ id: 'm9', content: '[Stuck]\ntext' }), h);
    handleTitlePostDelete(makeMessage({ id: 'm9', content: '' }), h);
    assert.strictEqual(titles.getTitlePosts(h, 'Stuck').length, 0);
});

test('a partial delete whose thread is not cached still removes the row', () => {
    const h = freshDb();
    handleTitlePost(makeMessage({ id: 'm10', content: '[Stuck]\ntext' }), h);
    handleTitlePostDelete({ id: 'm10', channelId: THREAD_ID, channel: null, partial: true }, h);
    assert.strictEqual(titles.getTitlePosts(h, 'Stuck').length, 0);
});

test('a delete in a known other channel leaves title rows alone', () => {
    const h = freshDb();
    handleTitlePost(makeMessage({ id: 'm11', content: '[Stuck]\ntext' }), h);
    handleTitlePostDelete({ id: 'm11', channelId: '999', channel: { id: '999', isThread: () => false } }, h);
    assert.strictEqual(titles.getTitlePosts(h, 'Stuck').length, 1);
});

test('getKnownTitles returns distinct titles for autocomplete', () => {
    const h = freshDb();
    handleTitlePost(makeMessage({ id: 'm12', content: '[Alpha]\ntext', authorId: 'a' }), h);
    handleTitlePost(makeMessage({ id: 'm13', content: '[Alpha]\ntext2', authorId: 'b' }), h);
    handleTitlePost(makeMessage({ id: 'm14', content: '[Beta]\ntext', authorId: 'c' }), h);
    assert.deepStrictEqual(titles.getKnownTitles(h), ['Alpha', 'Beta']);
});
