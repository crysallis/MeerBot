// Title marker must lead the message, e.g. "[Exemplar]\nAfter finding 3 pigeons..."
const TITLE_RE = /^\[([^\]]{2,40})\]/;

function extractTitle(text) {
    const m = TITLE_RE.exec((text || '').trim());
    return m ? m[1].trim() : null;
}

function ensureTitlePostSchema(h) {
    h.exec(`
        CREATE TABLE IF NOT EXISTS title_posts (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            title       TEXT NOT NULL,
            message_id  TEXT NOT NULL UNIQUE,
            thread_id   TEXT NOT NULL,
            message_url TEXT NOT NULL,
            posted_by   TEXT,
            posted_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_title_posts_title ON title_posts(title);
    `);
}

function removePost(h, messageId) {
    return h.prepare('DELETE FROM title_posts WHERE message_id = ?').run(messageId).changes;
}

// An edit keeps the row's thread, author and date; a null title removes the row.
function savePost(h, post, title) {
    if (!title) return removePost(h, post.message_id);
    return h.prepare(`
        INSERT INTO title_posts (title, message_id, thread_id, message_url, posted_by, posted_at)
        VALUES (@title, @message_id, @thread_id, @message_url, @posted_by, @posted_at)
        ON CONFLICT(message_id) DO UPDATE SET
            title = excluded.title,
            message_url = excluded.message_url
    `).run({ ...post, title }).changes;
}

function getTitlePosts(h, title) {
    return h.prepare('SELECT * FROM title_posts WHERE title = ? COLLATE NOCASE ORDER BY posted_at ASC, id ASC').all(title);
}

function getKnownTitles(h) {
    return h.prepare('SELECT DISTINCT title FROM title_posts ORDER BY title ASC').all().map(r => r.title);
}

module.exports = { extractTitle, ensureTitlePostSchema, savePost, removePost, getTitlePosts, getKnownTitles };
