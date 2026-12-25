const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => HTML_ESCAPES[c]);
}

const PRESENCE_MAX = 5;

export function presenceHtml(data) {
    const others = (data?.users || []).filter(u => u.discord_id !== data.me);
    if (!others.length) return '';
    const avatars = others.slice(0, PRESENCE_MAX).map(u => {
        const inner = u.avatar
            ? `<img src="${escHtml(u.avatar)}" alt="">`
            : `<span class="presence-fallback">${escHtml((u.name || '?').slice(0, 1).toUpperCase())}</span>`;
        return `<span class="presence-av" title="${escHtml(u.name || '')}">${inner}</span>`;
    }).join('');
    const extra = others.length - PRESENCE_MAX;
    const more = extra > 0 ? `<span class="presence-av presence-more" title="${extra} more">+${extra}</span>` : '';
    return `<span class="presence-label">Viewing</span>${avatars}${more}`;
}
