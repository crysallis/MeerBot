import { state } from './state.js';
import { escHtml, api, act } from './utils.js';

export async function loadAccess() {
  let data;
  try { data = await api('/api/access'); } catch { return; }

  const tierMap = Object.fromEntries((data.roles || []).map(r => [r.role_id, r.tier]));

  const opsBody = document.getElementById('accessOpsBody');
  opsBody.innerHTML = '';
  for (const op of data.operations) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${escHtml(op.group)}</td>` +
      `<td>${escHtml(op.label)}${op.overridden ? ' <span class="muted-note">(custom)</span>' : ''}</td>` +
      `<td></td>`;
    const sel = document.createElement('select');
    for (const t of ['read', 'manage', 'local']) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      if (op.tier === t) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => setOpTier(op.key, sel.value));
    tr.lastElementChild.appendChild(sel);
    opsBody.appendChild(tr);
  }

  const rolesBody = document.getElementById('accessRolesBody');
  rolesBody.innerHTML = '';
  const roles = (state.roleList || []).slice().sort((a, b) => (b.position || 0) - (a.position || 0));
  for (const role of roles) {
    const cur = tierMap[role.id] || 'none';
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${escHtml(role.name)}</td><td></td>`;
    const sel = document.createElement('select');
    for (const t of ['none', 'read', 'manage']) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      if (cur === t) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => setRoleTierUI(role.id, sel.value));
    tr.lastElementChild.appendChild(sel);
    rolesBody.appendChild(tr);
  }

  const auditBody = document.getElementById('accessAuditBody');
  auditBody.innerHTML = '';
  if (!data.audit || !data.audit.length) {
    auditBody.innerHTML = '<tr><td colspan="4" class="muted-note">No changes recorded yet.</td></tr>';
  } else {
    for (const a of data.audit) {
      const who = a.discord_id === 'local' ? 'Local PC' : escHtml(a.discord_id);
      const tr  = document.createElement('tr');
      tr.innerHTML = `<td>${escHtml((a.at || '').replace('T', ' ').slice(0, 19))}</td>` +
        `<td>${who}</td><td>${escHtml(a.action)}</td>` +
        `<td style="max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(a.target || '')}</td>`;
      auditBody.appendChild(tr);
    }
  }
}

async function setOpTier(key, tier) {
  await act('Failed', '/api/access/op', { method: 'PUT', body: { op_key: key, tier } });
  loadAccess();
}

async function setRoleTierUI(roleId, tier) {
  await act('Failed', '/api/access/role', { method: 'PUT', body: { role_id: roleId, tier } });
}
