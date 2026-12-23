// Replaces a command/subcommand's permission rules in one transaction, so a
// failure partway can never leave the old rules deleted and the new ones
// missing (which would open the command to everyone).
function replacePermGroup(h, { deleteIds = [], command = null, subcommand = null, roleIds = [], channelIds = [] }) {
    const cmd = command?.trim() || null;
    const sub = subcommand?.trim() || null;
    const ids = deleteIds.map(id => parseInt(id, 10)).filter(Number.isInteger);
    const rules = [
        ...roleIds.map(v => ['role', String(v).trim()]),
        ...channelIds.map(v => ['channel', String(v).trim()]),
    ].filter(([, v]) => v);

    if (rules.length && !cmd) throw new PermRuleError('command is required');
    if (!rules.length && !ids.length) throw new PermRuleError('Select at least one role or channel');

    const del = h.prepare('DELETE FROM command_permissions WHERE id = ?');
    const exists = h.prepare('SELECT 1 FROM command_permissions WHERE command = ? AND subcommand IS ? AND type = ? AND value_id = ?');
    const ins = h.prepare('INSERT INTO command_permissions (command, subcommand, type, value_id) VALUES (?, ?, ?, ?)');

    return h.transaction(() => {
        for (const id of ids) del.run(id);
        let added = 0;
        for (const [type, value] of rules) {
            if (exists.get(cmd, sub, type, value)) continue;
            ins.run(cmd, sub, type, value);
            added++;
        }
        return { added };
    })();
}

class PermRuleError extends Error {
    constructor(message) {
        super(message);
        this.status = 400;
    }
}

module.exports = { replacePermGroup, PermRuleError };
