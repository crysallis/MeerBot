import { state } from './state.js';
import { escHtml, api, act } from './utils.js';
import { createChipPicker, makeChip } from './chipPicker.js';

let rolePicker          = null;
let channelPicker       = null;
let editingPermRuleIds  = [];

// The command and subcommand dropdowns on this tab and the Settings tab. Both
// keep their placeholder option from the HTML.
function fillCommandSelect(selectId) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  for (const cmd of Object.keys(state.COMMAND_SUBS).sort()) sel.add(new Option('/' + cmd, cmd));
}

function fillSubcommandSelect(commandId, subcommandId) {
  const subSel = document.getElementById(subcommandId);
  const subs = state.COMMAND_SUBS[document.getElementById(commandId).value] || [];
  subSel.replaceChildren(new Option('— whole command —', ''), ...subs.map(s => new Option(s, s)));
  subSel.disabled = subs.length === 0;
}

export const populatePermCommands       = () => fillCommandSelect('perm-command');
export const permCommandChanged         = () => fillSubcommandSelect('perm-command', 'perm-subcommand');
export const populateAutoDeleteCommands = () => fillCommandSelect('autodelete-command');
export const autoDeleteCommandChanged   = () => fillSubcommandSelect('autodelete-command', 'autodelete-subcommand');

const roleName    = id => state.roleList.find(r => r.id === id)?.name ?? id;
const channelName = id => '#' + (state.channelList.find(c => c.id === id)?.name ?? id);

export function populatePermCheckboxes(selectedRoleIds = [], selectedChannelIds = []) {
  const roleMount = document.getElementById('perm-role-picker');
  const chMount    = document.getElementById('perm-channel-picker');
  if (!roleMount || !chMount) return;

  rolePicker = createChipPicker({
    options: state.roleList.map(r => ({ value: r.id, label: r.name })),
    initial: selectedRoleIds.map(id => ({ value: id, label: roleName(id) })),
    placeholder: '-- add role --',
  });
  roleMount.replaceChildren(rolePicker.el);

  channelPicker = createChipPicker({
    options: state.channelList.map(c => ({ value: c.id, label: '#' + c.name })),
    initial: selectedChannelIds.map(id => ({ value: id, label: channelName(id) })),
    placeholder: '-- add channel --',
  });
  chMount.replaceChildren(channelPicker.el);
}

function chipCell(rules, label) {
  const td = document.createElement('td');
  td.style.whiteSpace = 'normal';
  if (!rules.length) {
    td.innerHTML = '<span class="muted-note">—</span>';
    return td;
  }
  const wrap = document.createElement('div');
  wrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px';
  for (const r of rules) wrap.appendChild(makeChip(label(r.value_id), () => deletePermRule(r.id)));
  td.appendChild(wrap);
  return td;
}

export async function loadPermissions() {
  const rows  = await api('/api/permissions');
  const tbody = document.getElementById('permTableBody');
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted-note">No rules configured.</td></tr>';
    return;
  }
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.command}|||${r.subcommand ?? ''}`;
    if (!groups.has(key)) groups.set(key, { command: r.command, subcommand: r.subcommand, roles: [], channels: [] });
    (r.type === 'role' ? groups.get(key).roles : groups.get(key).channels).push(r);
  }

  tbody.replaceChildren();
  for (const g of groups.values()) {
    const tr = document.createElement('tr');

    const tdCmd = document.createElement('td');
    tdCmd.innerHTML = `<code>${escHtml(g.command)}</code>`;

    const tdSub = document.createElement('td');
    tdSub.innerHTML = g.subcommand != null ? escHtml(g.subcommand) : '<span class="muted-note">— whole command —</span>';

    const tdAct = document.createElement('td');
    tdAct.style.whiteSpace = 'nowrap';
    const dbIds = [...g.roles, ...g.channels].map(r => r.id);
    const editBtn = document.createElement('button');
    editBtn.className = 'reset-btn';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () =>
      editPermGroup(g.command, g.subcommand, g.roles.map(r => r.value_id), g.channels.map(c => c.value_id), dbIds));
    const removeBtn = document.createElement('button');
    removeBtn.className = 'reset-btn';
    removeBtn.style.marginLeft = '4px';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => removePermGroup(dbIds));
    tdAct.append(editBtn, removeBtn);

    tr.append(tdCmd, tdSub, chipCell(g.roles, roleName), chipCell(g.channels, channelName), tdAct);
    tbody.appendChild(tr);
  }
}

function resetPermForm() {
  editingPermRuleIds = [];
  document.getElementById('perm-command').value = '';
  permCommandChanged();
  populatePermCheckboxes();
  document.getElementById('perm-add-btn').textContent      = '+ Add Rules';
  document.getElementById('perm-cancel-btn').style.display = 'none';
  document.getElementById('perm-error').textContent        = '';
}

export async function addPermRule() {
  const command    = document.getElementById('perm-command').value.trim();
  const subcommand = document.getElementById('perm-subcommand').value.trim() || null;
  const errEl      = document.getElementById('perm-error');
  errEl.textContent = '';
  if (!command) { errEl.textContent = 'Command is required'; return; }
  const roleIds    = rolePicker?.getSelected().map(e => e.value) ?? [];
  const channelIds = channelPicker?.getSelected().map(e => e.value) ?? [];
  if (!roleIds.length && !channelIds.length) {
    errEl.textContent = 'Select at least one role or channel'; return;
  }
  try {
    await api('/api/permissions/group', { method: 'PUT', body: { deleteIds: editingPermRuleIds, command, subcommand, roleIds, channelIds } });
  } catch (err) {
    errEl.textContent = err.message;
    return;
  }
  resetPermForm();
  await loadPermissions();
}

async function deletePermRule(id) {
  await act('Remove failed', '/api/permissions/' + id, { method: 'DELETE' });
  await loadPermissions();
}

async function removePermGroup(dbIds) {
  if (!confirm('Remove all rules for this command/subcommand?')) return;
  await act('Failed to remove rules', '/api/permissions/group', { method: 'PUT', body: { deleteIds: dbIds } });
  await loadPermissions();
}

function editPermGroup(command, subcommand, roleValueIds, channelValueIds, dbIds) {
  document.getElementById('perm-command').value = command;
  permCommandChanged();
  if (subcommand) document.getElementById('perm-subcommand').value = subcommand;
  populatePermCheckboxes(roleValueIds, channelValueIds);
  editingPermRuleIds = dbIds;
  document.getElementById('perm-add-btn').textContent      = 'Save Changes';
  document.getElementById('perm-cancel-btn').style.display = '';
  document.getElementById('perm-error').textContent        = '';
  document.getElementById('section-permissions').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export const cancelPermEdit = resetPermForm;

// ── Auto-Delete ──────────────────────────────────────────────────────────────

export async function loadAutoDeleteRules() {
  const rows  = await api('/api/auto-delete?scope=command');
  const tbody = document.getElementById('autoDeleteTableBody');
  if (!tbody) return;
  tbody.replaceChildren();
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="3" class="muted-note">No auto-delete rules configured.</td></tr>';
    return;
  }
  for (const r of rows) {
    const tr = document.createElement('tr');
    const tdCmd = document.createElement('td');
    tdCmd.innerHTML = `<code>/${escHtml(r.command)}${r.subcommand ? ' ' + escHtml(r.subcommand) : ''}</code>`;
    const tdStatus = document.createElement('td');
    tdStatus.textContent = r.enabled ? 'ON' : 'OFF';
    const tdAct = document.createElement('td');
    const removeBtn = document.createElement('button');
    removeBtn.className = 'reset-btn';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', async () => {
      await act('Remove failed', '/api/auto-delete/' + r.id, { method: 'DELETE' });
      await loadAutoDeleteRules();
    });
    tdAct.appendChild(removeBtn);
    tr.append(tdCmd, tdStatus, tdAct);
    tbody.appendChild(tr);
  }
}

export async function saveAutoDeleteRule() {
  const command    = document.getElementById('autodelete-command').value;
  const subcommand = document.getElementById('autodelete-subcommand').value || null;
  const enabled    = document.getElementById('autodelete-enabled').checked;
  if (!command) return;
  await act('Save failed', '/api/auto-delete', { method: 'POST', body: { scope: 'command', command, subcommand, enabled } });
  await loadAutoDeleteRules();
}
