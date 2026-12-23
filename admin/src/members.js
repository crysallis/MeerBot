import { state } from './state.js';
import { escHtml, api, act } from './utils.js';
import { createChipPicker } from './chipPicker.js';

let memberList   = [];
let warbandsList = [];
let guildsList   = [];

export async function loadMembers() {
  try {
    [memberList, warbandsList, guildsList] = await Promise.all([
      api('/api/members'),
      api('/api/warbands'),
      api('/api/guilds'),
    ]);
  } catch {
    memberList = []; warbandsList = []; guildsList = [];
  }
  renderMembers();
  renderWarbands();
  renderGuilds();
}

export function renderMembers() {
  const body = document.getElementById('membersBody');
  const q = (document.getElementById('memberFilter').value || '').toLowerCase();
  const rows = memberList.filter(m =>
    m.ingame_name.toLowerCase().includes(q) || (m.warband || '').toLowerCase().includes(q));

  const pendingCount = memberList.filter(m => m.pending).length;
  document.getElementById('membersSummary').textContent =
    `${memberList.length} members · ${pendingCount} pending review`;

  if (rows.length === 0) {
    body.innerHTML = '<tr><td colspan="6" class="muted-note">No members.</td></tr>';
    return;
  }

  body.replaceChildren();
  for (const m of rows) {
    const tr = document.createElement('tr');

    // Name + ingame ID
    const tdName = document.createElement('td');
    tdName.dataset.label = 'Name';
    const nameB = document.createElement('b');
    nameB.textContent = m.ingame_name;
    const idInput = document.createElement('input');
    idInput.type = 'number';
    idInput.value = m.ingame_id || '';
    idInput.placeholder = 'no ID';
    idInput.min = '1';
    idInput.title = 'In-game User ID · type and press Enter or Tab to save';
    idInput.style.cssText = 'width:90px;font-size:11px;margin-top:3px;background:var(--color-base-200);color:var(--color-base-content);border:1px solid var(--color-base-300);border-radius:4px;padding:2px 4px';
    idInput.addEventListener('change', () => setIngameId(m.id, idInput.value));
    tdName.append(nameB, document.createElement('br'), idInput);

    // Warband select
    const tdWb = document.createElement('td');
    tdWb.dataset.label = 'Warband';
    const wbSel = document.createElement('select');
    wbSel.style.cssText = 'background:var(--color-base-200);color:var(--color-base-content);border:1px solid var(--color-base-300);border-radius:4px;padding:2px 4px';
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = '— none —';
    if (!m.warband_id) noneOpt.selected = true;
    wbSel.appendChild(noneOpt);
    for (const w of warbandsList.filter(w => !w.archived)) {
      const opt = document.createElement('option');
      opt.value = w.id;
      opt.textContent = w.name;
      if (m.warband_id === w.id) opt.selected = true;
      wbSel.appendChild(opt);
    }
    wbSel.addEventListener('change', () => setWarband(m.id, wbSel.value));
    tdWb.appendChild(wbSel);

    // Power
    const tdPow = document.createElement('td');
    tdPow.dataset.label = 'Power';
    tdPow.textContent = m.combat_power || '';

    // Discord
    const tdDis = document.createElement('td');
    tdDis.dataset.label = 'Discord';
    if (m.discord_id) {
      const sp = document.createElement('span');
      sp.title = m.discord_id;
      sp.textContent = m.discord_name || m.discord_id;
      tdDis.appendChild(sp);
    } else {
      tdDis.innerHTML = '<span class="muted-note">—</span>';
    }

    // Status
    const tdStat = document.createElement('td');
    tdStat.dataset.label = 'Status';
    tdStat.innerHTML = m.pending
      ? '<span style="color:var(--color-warning);font-weight:600">PENDING</span>'
      : (m.active ? '<span style="color:var(--color-success)">active</span>' : '<span class="muted-note">inactive</span>');

    // Actions
    const tdAct = document.createElement('td');
    tdAct.dataset.label = 'Actions';
    tdAct.style.whiteSpace = 'nowrap';
    if (m.pending) {
      const approveBtn = document.createElement('button');
      approveBtn.className = 'save-btn';
      approveBtn.style.cssText = 'background:var(--color-success);padding:3px 8px';
      approveBtn.textContent = 'Approve';
      approveBtn.addEventListener('click', () => approveMember(m.id));
      tdAct.appendChild(approveBtn);
    }
    for (const [label, fn] of [['Rename', () => renameMember(m.id)], ['Link', () => linkMember(m.id)], ['Merge', () => mergeMemberPrompt(m.id)]]) {
      const btn = document.createElement('button');
      btn.className = 'save-btn';
      btn.style.padding = '3px 8px';
      btn.textContent = label;
      btn.addEventListener('click', fn);
      tdAct.appendChild(btn);
    }

    tr.append(tdName, tdWb, tdPow, tdDis, tdStat, tdAct);
    body.appendChild(tr);
  }
}

function roleSelect(selectedId, onChange) {
  const sel = document.createElement('select');
  sel.appendChild(new Option('-- none --', ''));
  for (const r of state.roleList) {
    sel.appendChild(new Option(r.name, r.id));
  }
  sel.value = selectedId || '';
  sel.addEventListener('change', () => onChange(sel.value || null));
  return sel;
}

function guildSelect(selectedId, onChange) {
  const sel = document.createElement('select');
  sel.appendChild(new Option('-- none --', ''));
  for (const g of guildsList) {
    sel.appendChild(new Option(g.name, g.id));
  }
  sel.value = selectedId || '';
  sel.addEventListener('change', () => onChange(sel.value || null));
  return sel;
}

function renderWarbands() {
  const body = document.getElementById('warbandsBody');
  if (!body) return;
  if (!warbandsList.length) {
    body.innerHTML = '<tr><td colspan="7" class="muted-note">No warbands.</td></tr>';
    return;
  }
  body.replaceChildren();
  for (const w of warbandsList) {
    const tr = document.createElement('tr');
    const tdName = document.createElement('td');
    tdName.innerHTML = `<b>${escHtml(w.name)}</b>`;
    const tdGuild = document.createElement('td');
    tdGuild.appendChild(guildSelect(w.guild_id, v => setWarbandGuild(w.id, v)));
    const tdLeader = document.createElement('td');
    tdLeader.appendChild(roleSelect(w.leader_role_id, v => setWarbandRoles(w.id, { leader_role_id: v })));
    const tdMember = document.createElement('td');
    tdMember.appendChild(roleSelect(w.member_role_id, v => setWarbandRoles(w.id, { member_role_id: v })));
    const tdCount = document.createElement('td');
    tdCount.textContent = w.members;
    const tdStat = document.createElement('td');
    tdStat.innerHTML = w.archived ? '<span class="muted-note">archived</span>' : '<span style="color:var(--color-success)">active</span>';
    const tdAct = document.createElement('td');
    tdAct.style.whiteSpace = 'nowrap';
    const renBtn = document.createElement('button');
    renBtn.className = 'save-btn';
    renBtn.style.padding = '3px 8px';
    renBtn.textContent = 'Rename';
    renBtn.addEventListener('click', () => renameWarbandUI(w.id));
    const archBtn = document.createElement('button');
    archBtn.className = 'save-btn';
    archBtn.style.padding = '3px 8px';
    archBtn.textContent = w.archived ? 'Unarchive' : 'Archive';
    archBtn.addEventListener('click', () => archiveWarband(w.id, w.archived ? 0 : 1));
    tdAct.append(renBtn, archBtn);
    tr.append(tdName, tdGuild, tdLeader, tdMember, tdCount, tdStat, tdAct);
    body.appendChild(tr);
  }
}

function renderGuilds() {
  const body = document.getElementById('guildsBody');
  if (!body) return;
  if (!guildsList.length) {
    body.innerHTML = '<tr><td colspan="2" class="muted-note">No guilds.</td></tr>';
    return;
  }
  body.replaceChildren();
  for (const g of guildsList) {
    const tr = document.createElement('tr');
    const tdName = document.createElement('td');
    tdName.innerHTML = `<b>${escHtml(g.name)}</b>`;
    const tdRoles = document.createElement('td');

    const roleName = id => state.roleList.find(r => r.id === id)?.name ?? id;
    const picker = createChipPicker({
      options: state.roleList.map(r => ({ value: r.id, label: r.name })),
      initial: g.override_role_ids.map(id => ({ value: id, label: roleName(id) })),
      placeholder: '-- add override role --',
      onChange: selected => setGuildOverrideRoles(g.id, selected.map(e => e.value)),
    });
    tdRoles.appendChild(picker.el);
    tr.append(tdName, tdRoles);
    body.appendChild(tr);
  }
}

async function setWarbandGuild(id, guild_id) {
  await act('Failed', `/api/warbands/${id}/guild`, { method: 'PUT', body: { guild_id } });
  await loadMembers();
}

async function setWarbandRoles(id, patch) {
  await act('Failed', `/api/warbands/${id}/roles`, { method: 'PUT', body: patch });
  await loadMembers();
}

async function setGuildOverrideRoles(id, roleIds) {
  await act('Failed', `/api/guilds/${id}/override-roles`, { method: 'PUT', body: { role_ids: roleIds } });
  await loadMembers();
}

async function approveMember(id) {
  if (await act('Approve failed', `/api/members/${id}/approve`, { method: 'POST' })) await loadMembers();
}

const findMember = id => memberList.find(m => m.id === id);

async function renameMember(id) {
  const m = findMember(id); if (!m) return;
  const current = m.ingame_name;
  const newName = prompt(`Rename "${current}" to (if the new name already exists, they will be merged):`, current);
  if (!newName || newName.trim() === current) return;
  if (await act('Rename failed', `/api/members/${id}`, { method: 'PUT', body: { ingame_name: newName.trim() } })) await loadMembers();
}

async function linkMember(id) {
  const m = findMember(id); if (!m) return;
  const discordId = prompt(`Discord user ID to link to "${m.ingame_name}" (blank to unlink):`, m.discord_id || '');
  if (discordId === null) return;
  const data = await act('Link failed', `/api/members/${id}/link`, { method: 'POST', body: { discord_id: discordId.trim() } });
  if (!data) return;
  if (data.unlinked_from) alert(`That Discord account was unlinked from ${data.unlinked_from}.`);
  await loadMembers();
}

async function mergeMemberPrompt(dropId) {
  const m = findMember(dropId); if (!m) return;
  const dropName = m.ingame_name;
  const keepName = prompt(`Merge "${dropName}" INTO which existing member? (this removes "${dropName}")`);
  if (!keepName) return;
  const keep = memberList.find(x => x.ingame_name.toLowerCase() === keepName.trim().toLowerCase());
  if (!keep) { alert(`No member named "${keepName}".`); return; }
  if (keep.id === dropId) { alert('Cannot merge a member into itself.'); return; }
  if (await act('Merge failed', '/api/members/merge', { method: 'POST', body: { keepId: keep.id, dropId } })) await loadMembers();
}

async function setWarband(id, value) {
  await act('Failed', `/api/members/${id}/warband`, { method: 'POST', body: { warband_id: value ? Number(value) : null } });
  await loadMembers();
}

async function setIngameId(id, value) {
  await act('Failed', `/api/members/${id}/ingame-id`, { method: 'POST', body: { ingame_id: value || null } });
}

export async function addWarband() {
  const input = document.getElementById('newWarbandName');
  const name = input.value.trim();
  if (!name) return;
  if (!await act('Add failed', '/api/warbands', { method: 'POST', body: { name } })) return;
  input.value = '';
  await loadMembers();
}

async function renameWarbandUI(id) {
  const wb = warbandsList.find(w => w.id === id); if (!wb) return;
  const current = wb.name;
  const name = prompt(`Rename warband "${current}" to (updates everywhere):`, current);
  if (!name || name.trim() === current) return;
  if (await act('Rename failed', `/api/warbands/${id}`, { method: 'PUT', body: { name: name.trim() } })) await loadMembers();
}

async function archiveWarband(id, archived) {
  if (await act('Failed', `/api/warbands/${id}/archive`, { method: 'POST', body: { archived } })) await loadMembers();
}
