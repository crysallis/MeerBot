const STORAGE_KEY = 'meerbot-stats-hash';

function safeDecode(s) {
    try { return decodeURIComponent(s); } catch { return s; }
}

export function parseHash(hash) {
    const raw = String(hash || '').replace(/^#/, '');
    if (!raw) return { tab: null, member: null, params: {} };
    const [path, query = ''] = raw.split('?');
    const slash = path.indexOf('/');
    const tab = slash === -1 ? path : path.slice(0, slash);
    const member = slash === -1 ? null : safeDecode(path.slice(slash + 1)) || null;
    const params = Object.fromEntries(new URLSearchParams(query));
    return { tab: tab || null, member, params };
}

export function buildHash({ tab, member = null, params = {} }) {
    if (!tab) return '';
    const path = member ? `${tab}/${encodeURIComponent(member)}` : tab;
    const kept = Object.entries(params).filter(([, v]) => v !== '' && v != null);
    const query = kept.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    return `#${path}${query ? `?${query}` : ''}`;
}

export function pickOption(values, wanted) {
    if (wanted == null) return null;
    return values.includes(wanted) ? wanted : null;
}

export function rememberHash(storage, hash) {
    if (hash && hash !== '#') storage.setItem(STORAGE_KEY, hash);
}

export function takeRememberedHash(storage) {
    const h = storage.getItem(STORAGE_KEY);
    storage.removeItem(STORAGE_KEY);
    return h || null;
}
