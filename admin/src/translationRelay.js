import { escHtml, api, act, fillChannelSelect } from './utils.js';
import { state } from './state.js';

let relayData = [];

export async function loadTranslationRelay() {
    try {
        relayData = await api('/api/translation-relay');
    } catch {
        relayData = [];
    }
    renderTranslationRelay();
    await loadBatchTimeout();
}

async function loadBatchTimeout() {
    try {
        const { seconds } = await api('/api/translation-relay/batch-timeout');
        const input = document.getElementById('relayBatchTimeout');
        if (input) input.value = seconds;
    } catch {
        // If load fails, input stays blank and save will be the next action
    }
}

function channelLabel(channelId) {
    const ch = state.channelList.find(c => c.id === channelId);
    return ch ? `${ch.name} (${channelId})` : channelId;
}

function renderTranslationRelay() {
    const tbody = document.getElementById('translationRelayBody');
    if (!tbody) return;
    if (!relayData.length) {
        tbody.innerHTML = '<tr><td colspan="4" class="muted-note">No relay channels configured.</td></tr>';
    } else {
        tbody.innerHTML = '';
        for (const r of relayData) {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td style="color:var(--color-base-content)">${escHtml(channelLabel(r.channel_id))}</td>
                <td>${escHtml(r.language)}</td>
                <td>${escHtml(r.flag_emoji)}</td>
                <td class="action-col"></td>`;
            const delBtn = document.createElement('button');
            delBtn.className = 'reset-btn';
            delBtn.textContent = 'Remove';
            delBtn.addEventListener('click', () => removeRelayChannel(r.id, channelLabel(r.channel_id)));
            tr.lastElementChild.append(delBtn);
            tbody.appendChild(tr);
        }
    }

    fillChannelSelect(document.getElementById('newRelayChannel'), { blank: '— choose a channel —' });
}

async function addRelayChannel() {
    const channelId = document.getElementById('newRelayChannel').value;
    const language = document.getElementById('newRelayLanguage').value.trim();
    const flagEmoji = document.getElementById('newRelayFlag').value.trim();
    if (!channelId || !language || !flagEmoji) {
        alert('Channel, language, and flag emoji are all required.');
        return;
    }
    if (!await act('Failed to add channel', '/api/translation-relay', { method: 'POST', body: { channelId, language, flagEmoji } })) return;
    document.getElementById('newRelayLanguage').value = '';
    document.getElementById('newRelayFlag').value = '';
    await loadTranslationRelay();
}

async function removeRelayChannel(id, label) {
    if (!confirm(`Remove ${label} from the translation relay?`)) return;
    if (!await act('Failed to remove channel', `/api/translation-relay/${id}`, { method: 'DELETE' })) return;
    await loadTranslationRelay();
}

async function saveBatchTimeout() {
    const input = document.getElementById('relayBatchTimeout');
    const status = document.getElementById('relayBatchTimeoutStatus');
    const seconds = Number(input.value);
    try {
        await api('/api/translation-relay/batch-timeout', { method: 'PUT', body: { seconds } });
    } catch (err) {
        status.textContent = err.message || 'Failed to save';
        return;
    }
    status.textContent = 'Saved.';
    setTimeout(() => { status.textContent = ''; }, 2000);
}

export function initTranslationRelay() {
    document.getElementById('addRelayChannelBtn')?.addEventListener('click', addRelayChannel);
    document.getElementById('saveRelayBatchTimeoutBtn')?.addEventListener('click', saveBatchTimeout);
}
