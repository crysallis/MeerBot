import { Chart, registerables } from 'chart.js';
import { getCSSVar, cssVarRgba, fetchSeasons } from '../utils.js';
import { buildUrl, parseUrl } from '../urlState.mjs';
import { resolveSeason, seasonOptions, findMember, findMe } from '../memberPick.mjs';
import { formatDamage } from './guildDuelDamage.mjs';
Chart.register(...registerables);

const section = () => document.getElementById('tab-member');
const q = sel => section().querySelector(sel);

let members = [];
let state = { name: null, season: '' };
let data = null;
const charts = {};
let requestSeq = 0;
let seasonList = [];
let viewer = null;
let ready = null;

function fmtPower(v) {
    if (v == null) return '·';
    if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    return v.toLocaleString();
}

function fmtSignedPower(v) {
    if (v == null) return '·';
    return (v >= 0 ? '+' : '−') + fmtPower(Math.abs(v));
}

const fmtRank = v => (v == null ? '·' : `#${Math.round(v)}`);
const fmtAvgRank = v => (v == null ? '·' : `#${v.toFixed(1)}`);
const fmtCount = v => (v == null ? '·' : Math.round(v).toLocaleString());

export function memberUrl() {
    return buildUrl({ tab: 'member', member: state.name, params: { season: state.season || 'all' }, preview: parseUrl(location.search).preview });
}

function writeUrl() {
    if (section().classList.contains('hidden')) return;
    history.replaceState(null, '', memberUrl());
}

function message(text) {
    q('.member-message').textContent = text;
    q('.member-message').classList.toggle('hidden', !text);
    q('.member-body').classList.toggle('hidden', !!text);
}

export function initMember(me, opts = {}) {
    ready = setup(me, opts);
    return ready;
}

export async function whenReady() {
    await ready;
}

async function setup(me, { name = null, season = null }) {
    viewer = me;
    const [mres, seasons] = await Promise.all([fetch('/api/members').then(r => r.json()), fetchSeasons()]);
    members = [...mres.members].sort((a, b) => a.ingame_name.localeCompare(b.ingame_name));
    seasonList = seasons;

    const pick = q('.member-pick');
    pick.innerHTML = '';
    pick.append(new Option('Pick a member', ''));
    for (const m of members) pick.append(new Option(m.ingame_name, m.ingame_name));

    const seasonSel = q('.member-season');
    seasonSel.innerHTML = '';
    seasonSel.append(new Option('All seasons', ''));
    for (const s of seasonOptions(seasons)) seasonSel.append(new Option(s.name, String(s.id)));
    const wanted = resolveSeason(season, seasons);
    seasonSel.value = wanted;
    state.season = wanted;

    pick.addEventListener('change', () => pick.value && showMember(pick.value, seasonSel.value));
    seasonSel.addEventListener('change', () => state.name && showMember(state.name, seasonSel.value));
    q('.member-boss').addEventListener('change', renderDreamRealm);

    const start = name ?? myName();
    if (start) await showMember(start, wanted);
    else message('Pick a member to see their stats.');
}

export function myName() {
    return findMe(members, viewer)?.ingame_name ?? null;
}

export async function showMember(name, season = state.season) {
    const m = findMember(members, name);
    const applied = season === '' ? '' : resolveSeason(season, seasonList);
    state = { name: m ? m.ingame_name : name, season: applied };
    q('.member-pick').value = m ? m.ingame_name : '';
    q('.member-season').value = state.season;
    writeUrl();
    const seq = ++requestSeq;
    if (!m) return message('No stats for that member.');

    const res = await fetch(`/api/member/${m.id}${state.season ? `?season=${encodeURIComponent(state.season)}` : ''}`);
    if (seq !== requestSeq) return;
    if (!res.ok) return message('No stats for that member.');
    data = await res.json();
    message('');
    render();
}

function render() {
    const { member, tiles } = data;
    q('.member-name').textContent = `👤 ${member.name}`;
    const bits = [member.warband, member.linked ? 'Discord linked' : 'not linked', member.firstSeen && `first seen ${member.firstSeen}`];
    q('.member-sub').textContent = bits.filter(Boolean).join(' · ');

    const afk = tiles.afk.now ? (tiles.afk.until ? `Until ${tiles.afk.until}` : 'Yes') : 'No';
    const growthLabel = data.season ? 'Growth this season' : 'Growth, all scans';
    const tileHtml = [
        [fmtPower(tiles.power), tiles.powerRank ? `Power · #${tiles.powerRank} in guild` : 'Power'],
        [fmtSignedPower(tiles.growth), growthLabel],
        [tiles.lastActive ?? '·', 'Last active'],
        [afk, 'AFK'],
    ];
    const tilesEl = q('.member-tiles');
    tilesEl.innerHTML = '';
    for (const [value, label] of tileHtml) {
        const card = document.createElement('div');
        card.className = 'stat-card';
        const v = document.createElement('div'); v.className = 'stat-value'; v.textContent = value;
        const l = document.createElement('div'); l.className = 'stat-label'; l.textContent = label;
        card.append(v, l);
        tilesEl.append(card);
    }

    lineCard('power', data.power, { fmt: fmtPower });
    lineCard('crests', data.crests, { fmt: fmtCount });
    lineCard('damage', data.damage, { fmt: v => (v == null ? '·' : formatDamage(v)) });
    lineCard('supremeArena', data.supremeArena, { fmt: fmtRank, reverse: true });
    renderHistory();

    const boss = q('.member-boss');
    const keep = boss.value;
    boss.innerHTML = '';
    for (const b of data.dreamRealm) boss.append(new Option(b.boss, b.boss));
    if (data.dreamRealm.some(b => b.boss === keep)) boss.value = keep;
    boss.classList.toggle('hidden', !data.dreamRealm.length);
    renderDreamRealm();
    renderRankings();
}

function renderHistory() {
    const rows = data.history ?? [];
    const box = q('.member-history');
    box.querySelector('.member-empty').classList.toggle('hidden', rows.length > 0);
    box.querySelector('.member-history-scroll').classList.toggle('hidden', rows.length === 0);
    const tbody = box.querySelector('tbody');
    tbody.innerHTML = '';
    for (const r of rows) {
        const tr = document.createElement('tr');
        const change = r.change == null ? '·' : r.change === 0 ? '0' : fmtSignedPower(r.change);
        const cells = [r.date, fmtPower(r.power), change, fmtRank(r.rank), r.lastActive ?? '·'];
        cells.forEach((text, i) => {
            const td = document.createElement('td');
            td.textContent = text;
            if (i === 2 && r.change) td.className = r.change > 0 ? 'up' : 'down';
            tr.append(td);
        });
        tbody.append(tr);
    }
}

function renderDreamRealm() {
    if (!data) return;
    const b = data.dreamRealm.find(x => x.boss === q('.member-boss').value) ?? data.dreamRealm[0];
    lineCard('dreamRealm', b ?? { labels: [], member: [], top10: [] }, { fmt: fmtRank, reverse: true });
}

function datasets(series) {
    const primary = getCSSVar('--color-primary');
    const muted = cssVarRgba('--color-base-content', 0.55);
    return [
        { label: state.name, data: series.member, borderColor: primary, backgroundColor: primary, borderWidth: 2.5, pointRadius: 3, spanGaps: true, tension: 0.2 },
        { label: 'Top 10 average', data: series.top10, borderColor: muted, backgroundColor: muted, borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0, spanGaps: true, tension: 0.2 },
    ];
}

function lineCard(key, series, { fmt, reverse = false }) {
    const box = q(`[data-card="${key}"]`);
    const canvas = box.querySelector('canvas');
    const empty = !series.labels.length || series.member.every(v => v == null);
    box.querySelector('.member-empty').classList.toggle('hidden', !empty);
    canvas.classList.toggle('hidden', empty);
    if (empty) return;

    if (charts[key]) {
        charts[key].data.labels = series.labels;
        charts[key].data.datasets = datasets(series);
        charts[key].options.scales.y.reverse = reverse;
        charts[key].update();
        return;
    }
    const tick = getCSSVar('--color-base-content');
    charts[key] = new Chart(canvas, {
        type: 'line',
        data: { labels: series.labels, datasets: datasets(series) },
        options: {
            responsive: true,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { labels: { color: tick } },
                tooltip: { callbacks: { label: ctx => ` ${ctx.dataset.label}: ${fmt(ctx.parsed.y)}` } },
            },
            scales: {
                x: { ticks: { color: tick }, grid: { color: tick } },
                y: { reverse, min: reverse ? 1 : undefined, ticks: { color: tick, callback: v => fmt(v) }, grid: { color: tick } },
            },
        },
    });
    charts[key]._recolor = () => {
        const [mine, top] = datasets({ member: [], top10: [] });
        const ds = charts[key].data.datasets;
        ds[0].borderColor = ds[0].backgroundColor = mine.borderColor;
        ds[1].borderColor = ds[1].backgroundColor = top.borderColor;
    };
}

function renderRankings() {
    const r = data.rankings;
    const tbody = q('.member-rankings tbody');
    tbody.innerHTML = '';
    const rows = [['🥊 Arena', r.arena], ['🎖️ Honor Duel', r.honor], ['🧪 Arcane Lab', r.lab]];
    for (const [label, v] of rows) {
        const tr = document.createElement('tr');
        for (const text of [label, v.rank == null ? 'not ranked' : fmtRank(v.rank), fmtAvgRank(v.top10)]) {
            const td = document.createElement('td'); td.textContent = text; tr.append(td);
        }
        tbody.append(tr);
    }
    const afk = q('.member-afkstages');
    afk.textContent = r.afkStages.length
        ? '🏔️ AFK Stages: ' + r.afkStages.map(s => `P${s.phase} ${s.progress || '·'}${s.rank != null ? ` (#${s.rank})` : ''}`).join(' · ')
        : '🏔️ AFK Stages: not ranked';
}
