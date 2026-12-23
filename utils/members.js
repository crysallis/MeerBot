function findMemberByName(h, name) {
    const wanted = String(name ?? '').trim();
    if (!wanted) return null;
    return h.prepare(
        `SELECT * FROM members WHERE ingame_name = ? COLLATE NOCASE
          ORDER BY ingame_name = ? DESC LIMIT 1`
    ).get(wanted, wanted) || null;
}

function findMemberByDiscordId(h, discordId) {
    if (!discordId) return null;
    return h.prepare(
        `SELECT m.*, w.name AS warband_name
           FROM members m
           LEFT JOIN warbands w ON w.id = m.warband_id
          WHERE m.discord_id = ?`
    ).get(String(discordId)) || null;
}

function memberNames(h, { active, pending } = {}) {
    const where = [];
    const args = [];
    if (active !== undefined) { where.push('active = ?'); args.push(active ? 1 : 0); }
    if (pending !== undefined) { where.push('pending = ?'); args.push(pending ? 1 : 0); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return h.prepare(`SELECT ingame_name FROM members ${clause} ORDER BY ingame_name COLLATE NOCASE`)
        .all(...args)
        .map(r => r.ingame_name);
}

function renameMember(h, mergeMembers, id, newName, source) {
    const name = String(newName ?? '').trim();
    if (!name) throw new Error('renameMember needs a new name');
    const member = h.prepare('SELECT id, ingame_name FROM members WHERE id = ?').get(id);
    if (!member) throw new Error('renameMember: member not found');
    const collision = h.prepare('SELECT id FROM members WHERE ingame_name = ? COLLATE NOCASE AND id != ?').get(name, id);
    if (collision) {
        mergeMembers(collision.id, id);
        return { merged: true, into: collision.id, oldName: member.ingame_name };
    }
    if (member.ingame_name === name) return { merged: false, oldName: member.ingame_name, unchanged: true };
    h.transaction(() => {
        h.prepare('UPDATE members SET ingame_name = ?, pending = 0 WHERE id = ?').run(name, id);
        h.prepare('INSERT INTO member_name_history (member_id, old_name, new_name, changed_at) VALUES (?, ?, ?, ?)')
            .run(id, member.ingame_name, name, new Date().toISOString());
        h.prepare('INSERT OR REPLACE INTO name_corrections (ocr_name, correct_name, source) VALUES (?, ?, ?)')
            .run(member.ingame_name.toLowerCase(), name, source);
    })();
    return { merged: false, oldName: member.ingame_name };
}

function linkDiscord(h, id, discordId, discordName) {
    const member = h.prepare('SELECT id, discord_id, discord_name FROM members WHERE id = ?').get(id);
    if (!member) throw new Error('linkDiscord: member not found');
    const newId = discordId ? String(discordId) : null;
    let unlinkedFrom = null;
    h.transaction(() => {
        if (newId) {
            const other = h.prepare('SELECT id, ingame_name FROM members WHERE discord_id = ? AND id != ?').get(newId, id);
            if (other) {
                h.prepare('UPDATE members SET discord_id = NULL, discord_name = NULL WHERE id = ?').run(other.id);
                unlinkedFrom = other.ingame_name;
            }
        }
        h.prepare('UPDATE members SET discord_id = ?, discord_name = ? WHERE id = ?').run(newId, discordName ?? null, id);
    })();
    const replaced = member.discord_id && member.discord_id !== newId ? member.discord_id : null;
    return { unlinkedFrom, replaced };
}

module.exports = { findMemberByName, findMemberByDiscordId, memberNames, renameMember, linkDiscord };
