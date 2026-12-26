const STORAGE_KEY = 'meerbot-stats-url';
const RESERVED = new Set(['tab', 'name', 'preview']);

function safeDecode(s) {
    try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; }
}

export function parseUrl(search) {
    const out = { tab: null, member: null, params: {}, preview: false };
    const raw = String(search || '').replace(/^\?/, '');
    if (!raw) return out;
    for (const part of raw.split('&')) {
        if (!part) continue;
        const eq = part.indexOf('=');
        const key = safeDecode(eq === -1 ? part : part.slice(0, eq));
        const value = eq === -1 ? '' : safeDecode(part.slice(eq + 1));
        if (key === 'preview') out.preview = true;
        else if (key === 'tab') out.tab = value || null;
        else if (key === 'name') out.member = value || null;
        else if (!RESERVED.has(key)) out.params[key] = value;
    }
    return out;
}

export function buildUrl({ tab = null, member = null, params = {}, preview = false }) {
    const enc = encodeURIComponent;
    const parts = [];
    if (tab) parts.push(`tab=${enc(tab)}`);
    if (tab && member) parts.push(`name=${enc(member)}`);
    if (tab) {
        for (const [k, v] of Object.entries(params)) {
            if (v !== '' && v != null && !RESERVED.has(k)) parts.push(`${enc(k)}=${enc(v)}`);
        }
    }
    if (preview) parts.push('preview');
    return parts.length ? `?${parts.join('&')}` : '/';
}

export function pickOption(values, wanted) {
    if (wanted == null) return null;
    return values.includes(wanted) ? wanted : null;
}

export function rememberUrl(storage, search) {
    if (search && search !== '?') storage.setItem(STORAGE_KEY, search);
}

export function takeRememberedUrl(storage) {
    const v = storage.getItem(STORAGE_KEY);
    storage.removeItem(STORAGE_KEY);
    return v || null;
}
