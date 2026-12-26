import '../../shared/theme.css';
import { THEMES, themeMode } from '../../shared/themes.js';
import './style.css';
import { Chart }          from 'chart.js';
import { initOverview }   from './charts/overview.js';
import { initPowerChart } from './charts/power.js';
import { initActivenessChart } from './charts/activeness.js';
import { initDreamRealm } from './charts/dreamrealm.js';
import { initArena }      from './charts/arena.js';
import { initSupArena }   from './charts/supremeArena.js';
import { initLab }        from './charts/lab.js';
import { initGuildDuel }  from './charts/guildDuel.js';
import { initMember, showMember, memberUrl, myName, whenReady } from './charts/member.js';
import { getCSSVar } from './utils.js';
import { presenceHtml } from '../../shared/dom.js';
import { parseUrl, buildUrl, pickOption, rememberUrl, takeRememberedUrl } from './urlState.mjs';

function updateChartTheme() {
    const gridColor = getCSSVar('--color-base-content');
    const tickColor = getCSSVar('--color-base-content');
    Object.values(Chart.instances).forEach(chart => {
        for (const scale of Object.values(chart.options.scales || {})) {
            if (scale.grid)  scale.grid.color  = gridColor;
            if (scale.ticks) scale.ticks.color = tickColor;
            if (scale.title) scale.title.color = tickColor;
        }
        const legend = chart.options.plugins?.legend?.labels;
        if (legend) legend.color = tickColor;
        if (chart._recolor) chart._recolor();
        chart.update('none');
    });
}

function applyTheme(theme) {
    const mode = themeMode(theme);
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-mode', mode);
    localStorage.setItem('meerbot-theme', theme);
    updateChartTheme();
}

function initTheme() {
    const t = localStorage.getItem('meerbot-theme') || 'caramellatte';
    applyTheme(t);
    const sel = document.getElementById('theme-select');
    if (sel) {
        sel.innerHTML = THEMES.map(th => `<option value="${th.value}">${th.label}</option>`).join('');
        sel.value = t;
        sel.addEventListener('change', () => applyTheme(sel.value));
    }
}

let me = null;
const initialized = {};

function writeUrl(state) {
    history.replaceState(null, '', buildUrl({ ...state, preview: parseUrl(location.search).preview }));
}

async function boot() {
    const res = await fetch('/auth/me');
    if (!res.ok) {
        rememberUrl(sessionStorage, location.search);
        document.getElementById('login-overlay').classList.remove('hidden');
        return;
    }
    me = await res.json();
    const remembered = takeRememberedUrl(sessionStorage);
    if (!parseUrl(location.search).tab && remembered) history.replaceState(null, '', remembered);

    const nameEl   = document.getElementById('user-name');
    const igEl     = document.getElementById('user-ingame');
    const avatarEl = document.getElementById('user-avatar');
    const logoutEl = document.getElementById('logout-btn');

    if (me.ingameName) {
        igEl.textContent = me.ingameName;
        if (me.user.name.toLowerCase() !== me.ingameName.toLowerCase()) {
            nameEl.textContent = `(${me.user.name})`;
        }
    } else {
        nameEl.textContent = me.user.name;
    }
    if (me.user.avatar) {
        avatarEl.src = me.user.avatar;
        avatarEl.classList.remove('hidden');
    }
    logoutEl.classList.remove('hidden');
    logoutEl.addEventListener('click', async () => {
        await fetch('/auth/logout', { method: 'POST' });
        location.reload();
    });

    if (!parseUrl(location.search).preview) {
        document.querySelector('.tab[data-tab="preview"]')?.remove();
        document.getElementById('tab-preview')?.remove();
    }

    document.querySelectorAll('.tab').forEach(btn => {
        btn.addEventListener('click', () => activateTab(btn.dataset.tab));
    });
    document.querySelectorAll('.tab-content').forEach(section => {
        section.addEventListener('change', e => {
            const el = e.target;
            if (el.tagName !== 'SELECT' || !el.id) return;
            const name = section.id.replace(/^tab-/, '');
            const u = parseUrl(location.search);
            const params = u.tab === name ? u.params : {};
            writeUrl({ tab: name, params: { ...params, [el.id]: el.value } });
        });
    });

    const myStats = document.getElementById('my-stats-btn');
    if (me.memberId) {
        myStats.classList.remove('hidden');
        myStats.addEventListener('click', async () => {
            if (initialized.member) {
                await activateTab('member');
                await whenReady();
                const name = myName();
                if (name) await showMember(name);
            } else {
                writeUrl({ tab: 'member' });
                await activateTab('member', { fromUrl: true });
            }
        });
    }

    loadPresence();
    setInterval(loadPresence, 45000);

    const start = parseUrl(location.search).tab;
    activateTab(document.querySelector(`.tab[data-tab="${CSS.escape(start || '')}"]`) ? start : 'overview', { fromUrl: true });
}

function selectParams(name) {
    return Object.fromEntries([...document.querySelectorAll(`#tab-${name} select[id]`)].map(sel => [sel.id, sel.value]));
}

function applyUrlToSelects(name) {
    const h = parseUrl(location.search);
    if (h.tab !== name) return;
    document.querySelectorAll(`#tab-${name} select[id]`).forEach(sel => {
        const value = pickOption([...sel.options].map(o => o.value), h.params[sel.id]);
        if (value === null || value === sel.value) return;
        sel.value = value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
}

async function loadPresence() {
    let data;
    try { data = await fetch('/api/presence').then(r => r.ok ? r.json() : null); } catch { return; }
    if (!data || data.error) return;
    const el = document.getElementById('presence');
    if (el) el.innerHTML = presenceHtml(data);
}

async function activateTab(name, { fromUrl = false } = {}) {
    const current = parseUrl(location.search);
    if (!fromUrl && current.tab !== name) {
        if (name === 'member' && initialized.member) history.replaceState(null, '', memberUrl());
        else writeUrl({ tab: name, params: initialized[name] ? selectParams(name) : {} });
    }
    else if (!current.tab) writeUrl({ tab: name });
    document.querySelectorAll('.tab').forEach(b =>
        b.classList.toggle('active', b.dataset.tab === name)
    );
    document.querySelectorAll('.tab-content').forEach(s =>
        s.classList.toggle('hidden', s.id !== `tab-${name}`)
    );

    if (initialized[name]) return;
    initialized[name] = true;

    try {
        if (name === 'overview')   await initOverview(me);
        if (name === 'power')      await initPowerChart(me);
        if (name === 'activeness') await initActivenessChart(me);
        if (name === 'dreamrealm') await initDreamRealm(me);
        if (name === 'arena')      await initArena(me);
        if (name === 'suparena')   await initSupArena(me);
        if (name === 'lab')        await initLab(me);
        if (name === 'guildduel')  await initGuildDuel(me);
        if (name === 'member')     await initMember(me, current.tab === 'member' ? { name: current.member, season: current.params.season ?? null } : {});
        // preview tab is static HTML · no async init needed
        if (fromUrl) applyUrlToSelects(name);
        updateChartTheme();
    } catch (err) {
        console.error('[stats] init error for tab:', name, err);
    }
}

let resizeTimer;
window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
        Object.values(Chart.instances).forEach(c => c.resize());
    }, 100);
});

initTheme();
boot();
