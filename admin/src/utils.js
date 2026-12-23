import { state } from './state.js';

export function escHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

export function utcToLocal(isoStr) {
  const d = new Date(isoStr);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// One JSON call for every tab. Uses the global fetch at call time, so main.js's
// override still adds the CSRF header and shows the login on a 401.
// Resolves to the parsed body; throws an Error carrying the server's message on any non-2xx.
export async function api(url, { method = 'GET', body } = {}) {
  const init = { method };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  let data = null;
  try { data = await res.json(); } catch { /* empty or non-JSON body */ }
  if (!res.ok) {
    const err = new Error(data?.error || `${res.status} ${res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// api() for a button press: alerts "<label>: <reason>" on failure and resolves to null.
export async function act(label, url, opts) {
  try {
    return await api(url, opts);
  } catch (err) {
    alert(`${label}: ${err.message}`);
    return null;
  }
}

// Fills a <select> with the guild's text channels. blank adds a first "nothing" option,
// keepFirst keeps an option written in the HTML, selected is one id or a list.
export function fillChannelSelect(sel, { selected = [], blank = null, keepFirst = false, label = ch => `${ch.name} (${ch.id})` } = {}) {
  if (!sel) return;
  const ids = new Set([].concat(selected ?? []).filter(Boolean));
  sel.replaceChildren(...(keepFirst ? [...sel.options].slice(0, 1) : []));
  if (blank !== null) sel.add(new Option(blank, ''));
  for (const ch of state.channelList) {
    const opt = new Option(label(ch), ch.id);
    opt.selected = ids.has(ch.id);
    sel.add(opt);
  }
}

// Hides options whose text does not contain filter; the blank option always stays.
export function filterSelect(sel, filter) {
  if (!sel) return;
  const lc = filter.toLowerCase();
  for (const opt of sel.options) {
    if (!opt.value) continue;
    opt.hidden = Boolean(lc) && !opt.text.toLowerCase().includes(lc);
  }
}
