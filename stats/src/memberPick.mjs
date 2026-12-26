export function seasonOptions(seasons) {
    return seasons.filter(s => s.hasData);
}

export function resolveSeason(wanted, seasons) {
    if (wanted === 'all') return '';
    const offered = seasonOptions(seasons);
    if (wanted != null && offered.some(s => String(s.id) === String(wanted))) return String(wanted);
    const active = offered.find(s => s.active);
    return active ? String(active.id) : '';
}

export function findMember(members, name) {
    if (name == null) return undefined;
    const wanted = String(name).toLowerCase();
    return members.find(m => m.ingame_name.toLowerCase() === wanted);
}

export function findMe(members, me) {
    if (!me?.memberId) return undefined;
    return members.find(m => m.id === me.memberId);
}
