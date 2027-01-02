const API = "/api/backup";
let registeredFilesCache = [];
let selectedUploadFile = null;
let selectedUploadHandle = null;
const linkedFileHandles = new Map();

// IndexedDB helper to persist FileSystemFileHandle across page reloads
function openHandleDB() {
    return new Promise((resolve, reject) => {
        if (!window.indexedDB) return resolve(null);
        const req = indexedDB.open('StudentVaultHandlesDB', 1);
        req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('handles')) {
                db.createObjectStore('handles');
            }
        };
        req.onsuccess = (e) => resolve(e.target.result);
        req.onerror = () => resolve(null);
    });
}

async function saveFileHandle(fileId, handle) {
    if (!handle || !fileId) return;
    linkedFileHandles.set(fileId, handle);
    try {
        const db = await openHandleDB();
        if (!db) return;
        const tx = db.transaction('handles', 'readwrite');
        tx.objectStore('handles').put(handle, fileId);
    } catch { /* ignore */ }
}

async function getFileHandle(fileId) {
    if (linkedFileHandles.has(fileId)) return linkedFileHandles.get(fileId);
    try {
        const db = await openHandleDB();
        if (!db) return null;
        return await new Promise((resolve) => {
            const tx = db.transaction('handles', 'readonly');
            const req = tx.objectStore('handles').get(fileId);
            req.onsuccess = () => {
                if (req.result) linkedFileHandles.set(fileId, req.result);
                resolve(req.result || null);
            };
            req.onerror = () => resolve(null);
        });
    } catch {
        return null;
    }
}

async function pickUploadFile() {
    if (window.showOpenFilePicker) {
        try {
            const [handle] = await window.showOpenFilePicker({ multiple: false });
            const file = await handle.getFile();
            selectedUploadHandle = handle;
            showSelectedFileBanner(file);
            return;
        } catch (err) {
            if (err.name === 'AbortError') return;
        }
    }
    selectedUploadHandle = null;
    document.getElementById('fileInput').click();
}

async function checkLinkedDiskFile(fileId) {
    const handle = await getFileHandle(fileId);
    if (!handle) return null;
    try {
        const perm = await handle.queryPermission({ mode: 'read' });
        if (perm !== 'granted') {
            const req = await handle.requestPermission({ mode: 'read' });
            if (req !== 'granted') return null;
        }
        const diskFile = await handle.getFile();
        const formData = new FormData();
        formData.append('file', diskFile, diskFile.name);
        const resp = await fetch(`/demo/compare/${encodeURIComponent(fileId)}`, {
            method: 'POST',
            body: formData
        });
        const res = await resp.json();
        return (resp.ok && res.ok) ? res.data : null;
    } catch {
        return null;
    }
}

// Tab Navigation
function switchTab(tabId, opts = {}) {
    document.querySelectorAll('.tab-pane').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.tab-btn').forEach(el => el.classList.remove('active'));
    
    const targetPane = document.getElementById(tabId);
    if (targetPane) targetPane.classList.add('active');

    const tabList = ['tabFiles', 'tabUpload', 'tabIntegrity', 'tabRecovery', 'tabAudit'];
    const btnIndex = tabList.indexOf(tabId);
    const buttons = document.querySelectorAll('.tab-btn');
    if (btnIndex >= 0 && buttons[btnIndex]) {
        buttons[btnIndex].classList.add('active');
    }

    if (tabId === 'tabFiles') loadFiles();
    if (tabId === 'tabIntegrity' && !opts.skipAutoVerify) verifyAllVaultFiles();
    if (tabId === 'tabRecovery') loadRestorationHistory();
    if (tabId === 'tabAudit') loadSecurityEvents();
}

// 3-second Continuous Cyber Tamper Alert Beep (Web Audio API)
function playTamperAlertBeep() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, now);
        gain.gain.setValueAtTime(0.18, now);
        gain.gain.setValueAtTime(0.18, now + 2.9);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 3.0);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 3.0);
        setTimeout(() => { try { ctx.close(); } catch {} }, 3150);
    } catch { /* ignore if browser blocks audio before first click */ }
}

// Toast Notifications
function toast(message, type = 'success') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    
    const el = document.createElement('div');
    el.className = `toast-msg ${type}`;
    
    let iconSvg = '';
    if (type === 'success') {
        iconSvg = `<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" color="var(--emerald)"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"></path></svg>`;
    } else if (type === 'error') {
        iconSvg = `<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" color="var(--rose)"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"></path></svg>`;
    } else {
        iconSvg = `<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" color="var(--amber)"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>`;
    }

    el.innerHTML = `${iconSvg}<div>${message}</div>`;
    container.appendChild(el);

    setTimeout(() => {
        el.style.opacity = '0';
        el.style.transform = 'translateX(100%)';
        el.style.transition = 'all 0.3s ease';
        setTimeout(() => el.remove(), 300);
    }, 4500);
}

// Clipboard Helpers
function copyText(str) {
    navigator.clipboard.writeText(str).then(() => {
        toast(`Copied: ${str.length > 20 ? str.substring(0, 18) + '...' : str}`, 'success');
    }).catch(() => {
        toast('Failed to copy to clipboard', 'warning');
    });
}

function copyTelemetryJson() {
    const raw = document.getElementById('rawJsonOutput').textContent;
    copyText(raw);
}

// API Communication Layer
async function api(endpoint, method = "GET", body = null, actionTitle = "Operation") {
    try {
        const options = { method };
        if (body !== null) {
            options.headers = { "Content-Type": "application/json" };
            options.body = JSON.stringify(body);
        }

        const response = await fetch(API + endpoint, options);
        const text = await response.text();
        let data;
        try {
            data = JSON.parse(text);
        } catch {
            throw new Error("Server returned an invalid non-JSON response.");
        }

        const result = { http_status: response.status, ...data };
        const outputEl = document.getElementById("rawJsonOutput");
        if (outputEl) outputEl.textContent = JSON.stringify(result, null, 2);

        if (!response.ok || data.ok === false) {
            const err = (data.error && data.error.message) ? data.error.message : `${actionTitle} failed (HTTP ${response.status})`;
            toast(err, 'error');
            return null;
        }

        return result;
    } catch (err) {
        toast(err.message, 'error');
        const outputEl = document.getElementById("rawJsonOutput");
        if (outputEl) outputEl.textContent = JSON.stringify({ error: err.message }, null, 2);
        return null;
    }
}

// System Health Status Check
async function checkStatus() {
    const res = await api('/status', 'GET', null, 'System Readiness Check');
    if (res && res.data) {
        const healthy = res.data.status === 'healthy';
        const beacon = document.getElementById('systemBeacon');
        const text = document.getElementById('systemStatusText');
        const storageBackend = res.data.storage?.backend || 'local_vault_adapter';
        const cloudLabel = storageBackend.includes('floci') ? 'FLOCI CLOUD S3' : 'AES-256-GCM';

        if (healthy) {
            if (beacon) {
                beacon.style.background = 'var(--emerald)';
                beacon.style.boxShadow = '0 0 10px var(--emerald)';
            }
            if (text) text.textContent = `ONLINE (${cloudLabel} ACTIVE)`;
        } else {
            if (beacon) {
                beacon.style.background = 'var(--rose)';
                beacon.style.boxShadow = '0 0 10px var(--rose)';
            }
            if (text) text.textContent = 'DEGRADED / CHECK REQUIRED';
        }
    }
}

// Dashboard Metrics
async function loadDashboardMetrics() {
    const res = await api('/dashboard', 'GET', null, 'Dashboard Metrics');
    if (!res || !res.data) return;

    const d = res.data;
    const fileCount = d.total_files ?? d.file_count ?? 0;
    const backupCount = fileCount;
    
    const statFiles = document.getElementById('statFiles');
    const statBackups = document.getElementById('statBackups');
    if (statFiles) statFiles.textContent = fileCount;
    if (statBackups) statBackups.textContent = backupCount;
    
    const threatLocked = d.threat_locked_files ?? d.threat_locked_count ?? d.threat_count ?? 0;
    const threatEl = document.getElementById('statThreat');
    if (threatEl) {
        if (threatLocked > 0) {
            threatEl.textContent = `${threatLocked} LOCKED`;
            threatEl.style.color = 'var(--rose)';
        } else {
            threatEl.textContent = 'SECURED';
            threatEl.style.color = 'var(--emerald)';
        }
    }
}

// Registered Files
async function loadFiles() {
    const res = await api('/files', 'GET', null, 'List Registered Files');
    const tbody = document.getElementById('filesTableBody');
    const fileSelect = document.getElementById('recoveryFileSelect');
    const threatSelect = document.getElementById('threatFileSelect');
    const localCompareSelect = document.getElementById('localCompareFileSelect');

    if (!res || !res.data || !res.data.files || res.data.files.length === 0) {
        if (tbody) {
            tbody.innerHTML = `<tr><td colspan="6" class="empty-state">
                <svg fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M9 13h6m-3-3v6m5 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path></svg>
                <p>No files registered in vault yet. Use "Upload & Ingest" to add your first document.</p>
            </td></tr>`;
        }
        if (fileSelect) fileSelect.innerHTML = `<option value="">-- No files available --</option>`;
        if (threatSelect) threatSelect.innerHTML = `<option value="">-- No files available --</option>`;
        if (localCompareSelect) localCompareSelect.innerHTML = `<option value="">-- No files available --</option>`;
        registeredFilesCache = [];
        return;
    }

    registeredFilesCache = res.data.files;
    if (tbody) tbody.innerHTML = '';
    if (fileSelect) fileSelect.innerHTML = `<option value="">-- Choose a tracked file --</option>`;
    if (threatSelect) threatSelect.innerHTML = `<option value="">-- Choose a tracked file --</option>`;
    if (localCompareSelect) localCompareSelect.innerHTML = `<option value="">-- Choose tracked vault file --</option>`;

    registeredFilesCache.forEach(f => {
        if (fileSelect) {
            const opt1 = document.createElement('option');
            opt1.value = f.file_id;
            opt1.textContent = `${f.filename} (${f.file_id})`;
            fileSelect.appendChild(opt1);
        }

        if (threatSelect) {
            const opt2 = document.createElement('option');
            opt2.value = f.file_id;
            opt2.textContent = `${f.filename} (${f.file_id})`;
            threatSelect.appendChild(opt2);
        }

        if (localCompareSelect) {
            const opt3 = document.createElement('option');
            opt3.value = f.file_id;
            opt3.textContent = `${f.filename} (${f.file_id})`;
            localCompareSelect.appendChild(opt3);
        }

        if (tbody) {
            const tr = document.createElement('tr');
            const truncatedHash = f.last_known_good_sha256 
                ? `${f.last_known_good_sha256.substring(0, 10)}...${f.last_known_good_sha256.substring(f.last_known_good_sha256.length - 8)}`
                : 'None';

            const threatBadge = f.threat_locked 
                ? `<span class="badge badge-threat">THREAT LOCKED</span>`
                : `<span class="badge badge-verified">PROTECTED</span>`;

            tr.innerHTML = `
                <td>
                    <strong style="color:var(--text-heading); font-size:13px;">${escapeHtml(f.filename)}</strong>
                    <div style="font-size:11px; color:var(--text-muted);">${escapeHtml(f.relative_path || '')}</div>
                </td>
                <td>
                    <span class="code-hash">${escapeHtml(f.file_id)} 
                        <span class="copy-pill" onclick="copyText('${f.file_id}')" title="Copy File ID">&#x2398;</span>
                    </span>
                </td>
                <td><span class="badge badge-active">v${f.latest_version_number || 1}</span></td>
                <td>
                    ${f.last_known_good_sha256 ? `
                    <span class="code-hash">${truncatedHash}
                        <span class="copy-pill" onclick="copyText('${f.last_known_good_sha256}')" title="Copy full SHA-256">&#x2398;</span>
                    </span>` : '<span style="color:var(--text-muted);">None</span>'}
                </td>
                <td>${threatBadge}</td>
                <td>
                    <div class="actions-row">
                        <button class="btn btn-emerald btn-sm" onclick="verifySingleFile('${escapeHtml(f.file_id)}')" title="Verify SHA-256">Verify</button>
                        <button class="btn btn-sm" onclick="jumpToRecovery('${escapeHtml(f.file_id)}')" style="background:#2563eb; color:#ffffff; border-color:rgba(147,197,253,0.45);">Restore</button>
                        <div class="more-menu-wrap">
                            <button type="button" class="btn btn-secondary btn-sm" onclick="toggleRowMenu(event, '${escapeHtml(f.file_id)}', '${escapeHtml(f.filename)}')" title="More actions">&#8943;</button>
                        </div>
                    </div>
                </td>
            `;
            tbody.appendChild(tr);
        }
    });
}

function filterFilesTable() {
    const input = document.getElementById('fileSearchInput');
    if (!input) return;
    const query = input.value.toLowerCase();
    const rows = document.querySelectorAll('#filesTableBody tr');
    rows.forEach(r => {
        const text = r.textContent.toLowerCase();
        r.style.display = text.includes(query) ? '' : 'none';
    });
}

// File Chosen in Upload Zone
function showSelectedFileBanner(f) {
    const banner = document.getElementById('fileChosenBanner');
    const nameEl = document.getElementById('chosenFileName');
    const sizeEl = document.getElementById('chosenFileSize');
    if (f) {
        selectedUploadFile = f;
        if (nameEl) nameEl.textContent = `Selected: ${f.name}`;
        if (sizeEl) sizeEl.textContent = `(${(f.size / 1024).toFixed(1)} KB)`;
        if (banner) banner.style.display = 'flex';
    } else {
        selectedUploadFile = null;
        if (banner) banner.style.display = 'none';
    }
}

function handleFileChosen(input) {
    if (input.files && input.files[0]) {
        showSelectedFileBanner(input.files[0]);
    } else {
        showSelectedFileBanner(null);
    }
}

// Create Manual Snapshot Backup
async function createManualBackup(fileId) {
    const res = await api('/create', 'POST', {
        file_id: fileId,
        trigger_reason: 'manual_dashboard_trigger'
    }, 'Create Snapshot');

    if (res && res.ok) {
        toast('Encrypted backup snapshot generated!', 'success');
        await loadDashboardMetrics();
        await loadFiles();
    }
}

// Verify Single File (1-Click checks both linked computer file & sandbox file!)
async function verifySingleFile(fileId) {
    const [diskCheck, res] = await Promise.all([
        checkLinkedDiskFile(fileId),
        api(`/verify/${encodeURIComponent(fileId)}`, 'POST', {}, 'File Integrity Check')
    ]);

    if (res && res.data) {
        const r = res.data;
        if (diskCheck && !diskCheck.match) {
            r.status = 'TAMPERED_LOCAL_FILE';
            r.live_sha256 = diskCheck.local_sha256;
            r.hash_match = false;
            r.details = `Your computer file '${diskCheck.uploaded_filename}' was modified! Hash does not match Vault baseline.`;
        }

        const statIntegrity = document.getElementById('statIntegrity');
        if (r.status === 'VERIFIED') {
            if (statIntegrity) {
                statIntegrity.textContent = '100%';
                statIntegrity.style.color = 'var(--emerald)';
            }
            toast(`File ${fileId} integrity verified untampered!`, 'success');
        } else {
            if (statIntegrity) {
                statIntegrity.textContent = 'TAMPERED!';
                statIntegrity.style.color = 'var(--rose)';
            }
            playTamperAlertBeep();
            toast(`ALERT: Tampering detected for ${fileId} (${r.status})!`, 'error');
        }
        switchTab('tabIntegrity', { skipAutoVerify: true });
        renderIntegrityRows([r]);
    }
}

// Compare Local Computer File SHA-256 Against Vault Known-Good Baseline
async function compareLocalFileHash() {
    const fileSelect = document.getElementById('localCompareFileSelect');
    const fileInput = document.getElementById('localCompareInput');
    const resultBox = document.getElementById('localCompareResult');

    const fileId = fileSelect ? fileSelect.value : '';
    const localFile = fileInput && fileInput.files && fileInput.files[0];

    if (!fileId) {
        toast('Please choose the original file in the Vault first.', 'warning');
        return;
    }
    if (!localFile) {
        toast('Please select a file from your computer to check.', 'warning');
        return;
    }

    try {
        const formData = new FormData();
        formData.append('file', localFile, localFile.name);

        const response = await fetch(`/demo/compare/${encodeURIComponent(fileId)}`, {
            method: 'POST',
            body: formData
        });
        const res = await response.json();
        const outputEl = document.getElementById('rawJsonOutput');
        if (outputEl) outputEl.textContent = JSON.stringify(res, null, 2);

        if (!response.ok || !res.ok) {
            toast(res.error?.message || 'Comparison failed.', 'error');
            return;
        }

        const d = res.data;
        const match = d.match;
        const localSha256 = d.local_sha256;
        const expectedSha256 = d.expected_sha256;

        const statIntegrity = document.getElementById('statIntegrity');

        if (resultBox) {
            resultBox.style.display = 'block';
            if (match) {
                if (statIntegrity) {
                    statIntegrity.textContent = '100%';
                    statIntegrity.style.color = 'var(--emerald)';
                }
                resultBox.style.background = 'rgba(16, 185, 129, 0.1)';
                resultBox.style.border = '1px solid rgba(16, 185, 129, 0.35)';
                resultBox.innerHTML = `
                    <div style="display:flex; align-items:center; gap:10px; color:var(--emerald); font-weight:700; font-size:15px; margin-bottom:8px;">
                        <span>&#10003; VERIFIED UNTAMPERED</span>
                    </div>
                    <p style="font-size:13px; color:var(--text-body); margin-bottom:10px;">
                        Your computer file <strong>${escapeHtml(localFile.name)}</strong> matches the encrypted Vault baseline 100%.
                    </p>
                    <div style="font-size:11px; font-family:'JetBrains Mono',monospace; color:#94a3b8; word-break:break-all;">
                        SHA-256: ${localSha256}
                    </div>
                `;
                toast('Local file verified untampered!', 'success');
            } else {
                if (statIntegrity) {
                    statIntegrity.textContent = 'TAMPERED!';
                    statIntegrity.style.color = 'var(--rose)';
                }
                resultBox.style.background = 'rgba(244, 63, 94, 0.12)';
                resultBox.style.border = '1px solid rgba(244, 63, 94, 0.45)';
                resultBox.innerHTML = `
                    <div style="display:flex; align-items:center; gap:10px; color:#fca5a5; font-weight:700; font-size:15px; margin-bottom:8px;">
                        <span>&#9888; TAMPERING / MODIFICATION DETECTED!</span>
                    </div>
                    <p style="font-size:13px; color:var(--text-body); margin-bottom:12px;">
                        Your computer file <strong>${escapeHtml(localFile.name)}</strong> does <strong>NOT</strong> match the Vault's clean backup hash!
                    </p>
                    <div style="font-size:11px; font-family:'JetBrains Mono',monospace; color:#fca5a5; margin-bottom:4px; word-break:break-all;">
                        <strong>Your File Hash:</strong> ${localSha256}
                    </div>
                    <div style="font-size:11px; font-family:'JetBrains Mono',monospace; color:#86efac; margin-bottom:14px; word-break:break-all;">
                        <strong>Vault Clean Hash:</strong> ${expectedSha256}
                    </div>
                    <div style="display:flex; gap:10px; flex-wrap:wrap;">
                        <button class="btn btn-emerald btn-sm" onclick="window.location.href='/demo/download/${escapeHtml(fileId)}'">
                            Download Clean Original File
                        </button>
                        <button class="btn btn-sm" onclick="approveLocalFileInput('${escapeHtml(fileId)}')" style="background:#0284c7;">
                            I Edited This Myself (Save New Version)
                        </button>
                        <button class="btn btn-secondary btn-sm" onclick="jumpToRecovery('${escapeHtml(fileId)}')">
                            Open Recovery Centre
                        </button>
                        <button class="btn btn-secondary btn-sm" onclick="previewLocalVsVault('${escapeHtml(fileId)}')">
                            Preview New vs Vault
                        </button>
                    </div>
                `;
                playTamperAlertBeep();
                toast('ALERT: Hash mismatch detected on your local file!', 'error');
            }
        }
    } catch (err) {
        if (String(err.message).includes('Failed to fetch')) {
            if (fileInput) fileInput.value = '';
            toast('File was modified on disk after you selected it—click "Choose file" again or click "Audit All Sandbox Files" below!', 'warning');
        } else {
            toast('Error comparing local file: ' + err.message, 'error');
        }
    }
}

// Verify All Vault Files (1-Click checks all linked computer files + sandbox files!)
async function verifyAllVaultFiles(opts = {}) {
    const res = await api('/verify-all', 'POST', {}, 'Audit All Vault Files');
    const tbody = document.getElementById('integrityTableBody');

    if (!res || !res.data || !res.data.reports || res.data.reports.length === 0) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="6" class="empty-state"><p>No tracked files found to audit.</p></td></tr>`;
        return;
    }

    const reports = res.data.reports;

    // Also check any linked computer files via FileSystemFileHandle
    await Promise.all(reports.map(async (r) => {
        const diskCheck = await checkLinkedDiskFile(r.file_id);
        if (diskCheck && !diskCheck.match) {
            r.status = 'TAMPERED_LOCAL_FILE';
            r.live_sha256 = diskCheck.local_sha256;
            r.hash_match = false;
            r.details = `Computer file '${diskCheck.uploaded_filename}' was modified!`;
        }
    }));

    renderIntegrityRows(reports);
    
    const tampered = reports.filter(r => r.status !== 'VERIFIED');
    const statIntegrity = document.getElementById('statIntegrity');
    if (tampered.length > 0) {
        if (statIntegrity) {
            statIntegrity.textContent = `${Math.round(((reports.length - tampered.length) / reports.length) * 100)}%`;
            statIntegrity.style.color = 'var(--rose)';
        }
        playTamperAlertBeep();
        toast(`ALERT: ${tampered.length} file(s) exhibited tampering or hash mismatches!`, 'error');
    } else {
        if (statIntegrity) {
            statIntegrity.textContent = '100%';
            statIntegrity.style.color = 'var(--emerald)';
        }
        if (!opts.silentIfClean) {
            toast('All registered vault files verified authentic & intact.', 'success');
        }
    }
}

function renderIntegrityRows(reports) {
    const tbody = document.getElementById('integrityTableBody');
    if (!tbody) return;
    tbody.innerHTML = '';

    reports.forEach(r => {
        const tr = document.createElement('tr');
        const isOk = r.status === 'VERIFIED';
        const statusBadge = isOk 
            ? `<span class="badge badge-verified">VERIFIED UNTAMPERED</span>` 
            : `<span class="badge badge-tampered">${escapeHtml(r.status)}</span>`;

        const liveHash = r.live_sha256 
            ? `<span class="code-hash">${r.live_sha256.substring(0, 10)}... <span class="copy-pill" onclick="copyText('${r.live_sha256}')">&#x2398;</span></span>` 
            : '<span style="color:var(--text-muted);">-</span>';

        const expHash = r.expected_plaintext_sha256 
            ? `<span class="code-hash">${r.expected_plaintext_sha256.substring(0, 10)}... <span class="copy-pill" onclick="copyText('${r.expected_plaintext_sha256}')">&#x2398;</span></span>` 
            : '<span style="color:var(--text-muted);">-</span>';

        tr.innerHTML = `
            <td><strong>${escapeHtml(r.file_id)}</strong></td>
            <td>${statusBadge}</td>
            <td>${liveHash}</td>
            <td>${expHash}</td>
            <td><span style="font-size:11px; color:var(--text-muted);">${escapeHtml(r.checked_at ? r.checked_at.substring(0, 19).replace('T', ' ') : 'Just now')}</span></td>
            <td>
                ${!isOk ? `
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                        <button class="btn btn-rose btn-sm" onclick="jumpToRecovery('${escapeHtml(r.file_id)}')">Rescue File</button>
                        ${r.status === 'TAMPERED_LOCAL_FILE' ? `<button class="btn btn-sm" onclick="approveLinkedLocalFile('${escapeHtml(r.file_id)}')" style="background:#0284c7;">Approve My Edit</button>` : ''}
                    </div>
                ` : `<button class="btn btn-secondary btn-sm" onclick="openVersionsModal('${escapeHtml(r.file_id)}', '')">History</button>`}
            </td>
        `;
        tbody.appendChild(tr);
    });
}

// Navigation to Recovery Tab
function jumpToRecovery(fileId) {
    switchTab('tabRecovery');
    const select = document.getElementById('recoveryFileSelect');
    if (select) select.value = fileId;
    const input = document.getElementById('recoveryFileIdInput');
    if (input) input.value = fileId;
    loadVersionsForRecovery();
}

function onRecoveryFileSelected(fileId) {
    const input = document.getElementById('recoveryFileIdInput');
    if (input) input.value = fileId;
    if (fileId) loadVersionsForRecovery();
}

// Load Versions for Recovery
async function loadVersionsForRecovery() {
    const input = document.getElementById('recoveryFileIdInput');
    const select = document.getElementById('recoveryFileSelect');
    const fileId = (input ? input.value.trim() : '') || (select ? select.value : '');
    
    if (!fileId) {
        toast('Please select or enter a File ID.', 'warning');
        return;
    }

    const res = await api(`/versions/${encodeURIComponent(fileId)}?include_pruned=true`, 'GET', null, 'Fetch File Versions');
    const section = document.getElementById('versionsSection');
    const tbody = document.getElementById('versionsTableBody');

    if (!res || !res.data || !res.data.versions || res.data.versions.length === 0) {
        if (section) section.style.display = 'block';
        if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="empty-state"><p>No backup versions recorded for file ${escapeHtml(fileId)}.</p></td></tr>`;
        return;
    }

    if (section) section.style.display = 'block';
    if (tbody) tbody.innerHTML = '';

    res.data.versions.forEach(v => {
        const tr = document.createElement('tr');
        const truncatedHash = v.plaintext_sha256 
            ? `${v.plaintext_sha256.substring(0, 8)}...${v.plaintext_sha256.substring(v.plaintext_sha256.length - 6)}`
            : 'N/A';

        tr.innerHTML = `
            <td><span class="badge badge-active">v${v.version_number}</span></td>
            <td><span class="code-hash">${escapeHtml(v.version_id)}</span></td>
            <td><span style="font-size:12px; color:var(--text-muted);">${escapeHtml(v.trigger_reason)}</span></td>
            <td><span class="code-hash">${truncatedHash} <span class="copy-pill" onclick="copyText('${v.plaintext_sha256}')">&#x2398;</span></span></td>
            <td>${(v.encrypted_size_bytes || 0)} B</td>
            <td><span style="font-size:11px; color:var(--text-muted);">${escapeHtml(v.created_at ? v.created_at.substring(0, 19).replace('T', ' ') : '')}</span></td>
            <td>
                <button class="btn btn-emerald btn-sm" onclick="executeRestore('${v.file_id}', '${v.version_id}', ${v.version_number})">
                    Restore v${v.version_number}
                </button>
            </td>
        `;
        if (tbody) tbody.appendChild(tr);
    });
}

// Execute Restore
async function executeRestore(fileId, versionId, versionNumber) {
    const confirmed = confirm(`Are you sure you want to restore snapshot v${versionNumber} (${versionId}) for ${fileId}?\n\nThe current corrupted or modified file will be quarantined for forensics.`);
    if (!confirmed) return;

    const res = await api('/recover', 'POST', {
        file_id: fileId,
        version_id: versionId,
        quarantine_corrupted: true,
        clear_threat_lock: true,
        trigger_source: 'student_vault_dashboard'
    }, 'Restore Backup Version');

    if (res && res.data) {
        let syncedPc = false;
        try {
            const dlResp = await fetch(`/demo/download/${encodeURIComponent(fileId)}`);
            if (dlResp.ok) {
                const bytes = new Uint8Array(await dlResp.arrayBuffer());
                syncedPc = await syncLinkedDiskFile(fileId, bytes);
            }
        } catch { /* ignore */ }

        const statIntegrity = document.getElementById('statIntegrity');
        if (statIntegrity) {
            statIntegrity.textContent = '100%';
            statIntegrity.style.color = 'var(--emerald)';
        }
        toast(
            syncedPc
                ? 'File restored in Vault & overwritten cleanly on your PC!'
                : 'File restored in Vault! (Download clean copy to replace your PC file.)',
            'success'
        );
        await loadDashboardMetrics();
        await loadFiles();
        await loadRestorationHistory();
    }
}

// Restoration History
async function loadRestorationHistory() {
    const res = await api('/restorations', 'GET', null, 'Restoration History');
    const tbody = document.getElementById('restorationsTableBody');

    if (!res || !res.data || !res.data.restorations || res.data.restorations.length === 0) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="empty-state"><p>No restoration events recorded yet.</p></td></tr>`;
        return;
    }

    if (tbody) tbody.innerHTML = '';
    res.data.restorations.forEach(r => {
        const tr = document.createElement('tr');
        const isSuccess = r.status === 'SUCCESS';
        const statusBadge = isSuccess 
            ? `<span class="badge badge-verified">SUCCESS</span>` 
            : `<span class="badge badge-tampered">${escapeHtml(r.status)}</span>`;

        tr.innerHTML = `
            <td><span class="code-hash">${escapeHtml(r.restoration_id)}</span></td>
            <td><strong>${escapeHtml(r.file_id)}</strong></td>
            <td><span class="badge badge-active">v${r.restored_version_number || '?'}</span></td>
            <td>${statusBadge}</td>
            <td><span class="code-hash">${r.restored_sha256 ? r.restored_sha256.substring(0, 10) + '...' : '-'}</span></td>
            <td><span style="font-size:11px; color:#94a3b8; font-family:'JetBrains Mono',monospace;">${escapeHtml(r.quarantine_evidence_path || 'None')}</span></td>
            <td><span style="font-size:11px; color:var(--text-muted);">${escapeHtml(r.restored_at ? r.restored_at.substring(0, 19).replace('T', ' ') : '')}</span></td>
        `;
        if (tbody) tbody.appendChild(tr);
    });
}

// Preview Live Sandbox File Content
async function previewSandboxFile(fileId) {
    const modalTitle = document.getElementById('modalTitle');
    const body = document.getElementById('modalBody');
    const modal = document.getElementById('quickModal');

    if (modalTitle) modalTitle.textContent = `Live Sandbox File Preview (${fileId})`;
    if (body) body.innerHTML = `<p style="color:var(--text-muted);">Reading live sandbox file...</p>`;
    if (modal) modal.style.display = 'flex';

    try {
        const response = await fetch(`/demo/preview/${encodeURIComponent(fileId)}`);
        const res = await response.json();
        if (!res.ok) {
            body.innerHTML = `<p style="color:var(--rose);">${escapeHtml(res.error?.message || 'Unable to preview file.')}</p>`;
            return;
        }
        const d = res.data;
        body.innerHTML = `
            <div style="margin-bottom:12px; font-size:12px; color:var(--text-muted);">
                <strong>Disk Path:</strong><br>
                <code style="color:var(--cyan); word-break:break-all;">${escapeHtml(d.path)}</code>
            </div>
            <div style="margin-bottom:10px; font-size:12px; color:var(--text-muted);">
                <strong>Live Content (${d.size_bytes || 0} bytes):</strong>
            </div>
            <pre style="background:#050912; border:1px solid var(--border-subtle); padding:14px; border-radius:8px; color:#e2e8f0; font-family:'JetBrains Mono',monospace; font-size:12px; max-height:260px; overflow-y:auto; white-space:pre-wrap; word-break:break-word;">${escapeHtml(d.content || '(Empty or binary file)')}</pre>
        `;
    } catch (err) {
        if (body) body.innerHTML = `<p style="color:var(--rose);">${escapeHtml(err.message)}</p>`;
    }
}

// Simulate Ransomware Corruption on Live Sandbox File
async function simulateLiveTampering() {
    const fileSelect = document.getElementById('threatFileSelect');
    const fileId = fileSelect ? fileSelect.value : '';

    if (!fileId) {
        toast('Please select a target file first.', 'warning');
        return;
    }

    try {
        const response = await fetch(`/demo/tamper/${encodeURIComponent(fileId)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });
        const res = await response.json();
        const outputEl = document.getElementById('rawJsonOutput');
        if (outputEl) outputEl.textContent = JSON.stringify(res, null, 2);

        if (response.ok && res.ok) {
            toast(`Ransomware simulation complete! Live sandbox file corrupted. Go to Integrity Studio to detect it!`, 'error');
            switchTab('tabIntegrity');
        } else {
            toast(res.error?.message || 'Tamper simulation failed.', 'error');
        }
    } catch (err) {
        toast(err.message, 'error');
    }
}

// Trigger Simulated Threat Alert
async function submitSimulatedThreatAlert() {
    const fileSelect = document.getElementById('threatFileSelect');
    const reasonInput = document.getElementById('threatReasonInput');
    const fileId = fileSelect ? fileSelect.value : '';
    const reason = reasonInput ? reasonInput.value.trim() : '';

    if (!fileId) {
        toast('Please select a target file to simulate the threat on.', 'warning');
        return;
    }

    const currentStudentId = document.getElementById('currentStudentIdHidden')?.value || 'student';

    const res = await api('/threat-alert', 'POST', {
        student_id: currentStudentId,
        affected_file_ids: [fileId],
        reason: reason || "Simulated ransomware attack alert"
    }, 'Submit Threat Alert');

    if (res && res.data) {
        toast(`Threat Lockdown engaged for ${fileId}!`, 'warning');
        await loadDashboardMetrics();
        await loadFiles();
    }
}

// Sweep Vault
async function runAutomatedSweep() {
    toast('Running automated backup sweep across vault files...', 'warning');
    const res = await api('/sweep', 'POST', {}, 'Run Automated Sweep');
    if (res && res.data) {
        toast(`Sweep complete: ${res.data.scanned_files} scanned, ${res.data.backups_created} updated snapshot(s) created.`, 'success');
        await loadDashboardMetrics();
        await loadFiles();
    }
}

function formatAuditEvent(ev) {
    const type = String(ev.event_type || '');
    const outcome = String(ev.outcome || 'OK');
    const d = ev.details || {};
    const cachedFile = ev.file_id ? registeredFilesCache.find(f => f.file_id === ev.file_id) : null;
    const resolvedName = d.filename || d.uploaded_filename || (cachedFile ? cachedFile.filename : '');
    const fileLabel = resolvedName ? `"${resolvedName}"` : (ev.file_id ? ev.file_id : 'file');
    const verTag = d.version_number ? `v${d.version_number}` : '';

    const labels = {
        USER_SIGNUP: 'Account Created',
        USER_LOGIN: 'Sign In',
        TWO_FACTOR_VERIFIED: '2FA Verification',
        USER_LOGOUT: 'Signed Out',
        BACKUP_CREATED: 'Backup Saved',
        INTEGRITY_VERIFIED: 'Integrity Check',
        INTEGRITY_ALERT: 'Ransomware / Tampering Alert',
        LOCAL_FILE_CHECK: 'PC File Check',
        FILE_RECOVERED: 'File Restored',
        FILE_DOWNLOADED: 'File Downloaded',
        THREAT_LOCK_ENABLED: 'File Locked',
        THREAT_ALERT: 'Threat Alert',
        ACCESS_DENIED: 'Access Blocked',
        DEMO_TAMPER_SIMULATED: 'Simulated Ransomware Attack',
        FILE_REMOVED_FROM_VAULT: 'Removed from Vault',
    };

    let title = labels[type] || type.replaceAll('_', ' ');
    let summary = '';

    if (type === 'USER_SIGNUP') {
        summary = d.email ? `Registered account (${d.email})` : 'New student account registered';
    } else if (type === 'USER_LOGIN') {
        summary = outcome === 'FAILED' ? 'Wrong USN/email or password' : 'Password accepted, waiting for 2FA code';
    } else if (type === 'TWO_FACTOR_VERIFIED') {
        summary = outcome === 'FAILED' ? 'Incorrect 2FA code entered' : '2FA passcode verified';
    } else if (type === 'USER_LOGOUT') {
        summary = 'Logged out of Student Vault';
    } else if (type === 'BACKUP_CREATED') {
        const reason = String(d.trigger_reason || '');
        if (reason === 'auto_post_modify') {
            title = 'Edited by You (New Version)';
            summary = `You edited ${fileLabel} — saved encrypted ${verTag || 'new version'}`;
        } else if (reason === 'auto_pre_modify') {
            title = 'Pre-Edit Safety Backup';
            summary = `Saved safety backup ${verTag} for ${fileLabel} before editing`.trim();
        } else if (reason === 'auto_upload') {
            title = 'File Uploaded & Backed Up';
            summary = `Uploaded ${fileLabel} and saved encrypted ${verTag || 'v1'}`;
        } else if (reason === 'auto_scheduled') {
            title = 'Auto-Sweep Backup';
            summary = `Scheduled sweep saved ${verTag || 'backup'} for ${fileLabel}`;
        } else if (reason.includes('manual')) {
            title = 'Manual Snapshot';
            summary = `Saved manual snapshot ${verTag} for ${fileLabel}`.trim();
        } else {
            summary = `Encrypted backup ${verTag} saved for ${fileLabel}`.trim();
        }
    } else if (type === 'INTEGRITY_VERIFIED') {
        summary = `${fileLabel} matches clean backup`;
    } else if (type === 'INTEGRITY_ALERT') {
        summary = `Ransomware / unauthorized change detected on ${fileLabel}!`;
    } else if (type === 'LOCAL_FILE_CHECK') {
        if (d.match) {
            summary = `PC file ${fileLabel} matches vault`;
        } else {
            title = 'Ransomware / PC Tampering Alert';
            summary = `PC file ${fileLabel} was modified outside the vault!`;
        }
    } else if (type === 'FILE_RECOVERED') {
        const rVer = d.restored_version_number ? `v${d.restored_version_number}` : 'clean version';
        summary = `Restored ${rVer} of ${fileLabel} (damaged copy quarantined)`;
    } else if (type === 'FILE_DOWNLOADED') {
        summary = `Downloaded clean copy of ${fileLabel}`;
    } else if (type === 'FILE_REMOVED_FROM_VAULT') {
        summary = `Removed ${fileLabel} from Vault (PC file untouched)`;
    } else if (type === 'THREAT_LOCK_ENABLED' || type === 'THREAT_ALERT') {
        summary = d.reason || `Locked ${fileLabel} to protect backups`;
    } else if (type === 'ACCESS_DENIED') {
        summary = d.reason ? `Blocked (${d.reason.replaceAll('_', ' ')})` : 'Unauthorized action blocked';
    } else {
        summary = d.reason || d.action || (ev.file_id ? `Action on ${fileLabel}` : 'Vault activity recorded');
    }

    const isBad = ['ERROR', 'DENIED', 'FAILED', 'TAMPERED_LIVE_FILE', 'TAMPERED_LOCAL_FILE', 'SIMULATED_ATTACK', 'THREAT_LOCKED', 'TAMPERED'].includes(outcome)
        || type === 'INTEGRITY_ALERT';
    const isPending = outcome === 'SUCCESS_2FA_PENDING';

    let statusText = 'Passed';
    if (isBad) statusText = (outcome.includes('TAMPER') || type === 'INTEGRITY_ALERT') ? 'Tampered' : (outcome === 'DENIED' ? 'Blocked' : 'Alert');
    else if (isPending) statusText = 'Pending 2FA';

    let timeText = '';
    if (ev.timestamp) {
        const dt = new Date(ev.timestamp);
        if (!Number.isNaN(dt.getTime())) {
            timeText = dt.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        } else {
            timeText = ev.timestamp.substring(0, 16).replace('T', ' ');
        }
    }

    return {
        timeText,
        title,
        statusText,
        isBad,
        isPending,
        summary,
    };
}

// Security Audit Events
async function loadSecurityEvents() {
    const res = await api('/events', 'GET', null, 'Security Audit Telemetry');
    const tbody = document.getElementById('auditTableBody');

    if (!res || !res.data || !res.data.events || res.data.events.length === 0) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="5" class="empty-state"><p>No activity recorded yet.</p></td></tr>`;
        return;
    }

    if (tbody) tbody.innerHTML = '';
    res.data.events.slice(0, 60).forEach(ev => {
        const tr = document.createElement('tr');
        const info = formatAuditEvent(ev);
        const outcomeBadge = info.isBad
            ? `<span class="badge badge-tampered">${escapeHtml(info.statusText)}</span>`
            : info.isPending
                ? `<span class="badge badge-active">${escapeHtml(info.statusText)}</span>`
                : `<span class="badge badge-verified">${escapeHtml(info.statusText)}</span>`;

        tr.innerHTML = `
            <td><span style="font-size:12px; color:var(--text-muted);">${escapeHtml(info.timeText)}</span></td>
            <td><strong style="color:var(--cyan); font-size:13px;">${escapeHtml(info.title)}</strong></td>
            <td>${outcomeBadge}</td>
            <td><span style="font-size:12px; color:#cbd5e1;">${escapeHtml(ev.actor_id || '')}</span></td>
            <td><span style="font-size:12px; color:var(--text-body);" title="${escapeHtml(ev.correlation_id || '')}">${escapeHtml(info.summary)}</span></td>
        `;
        if (tbody) tbody.appendChild(tr);
    });
}

// Versions Quick Modal
async function openVersionsModal(fileId, filename) {
    const modalTitle = document.getElementById('modalTitle');
    const body = document.getElementById('modalBody');
    const modal = document.getElementById('quickModal');
    
    if (modalTitle) modalTitle.textContent = `Snapshots: ${filename || fileId}`;
    if (body) body.innerHTML = `<p style="color:var(--text-muted);">Loading snapshots for ${fileId}...</p>`;
    if (modal) modal.style.display = 'flex';

    const res = await api(`/versions/${encodeURIComponent(fileId)}?include_pruned=true`, 'GET', null, 'Fetch Versions');
    if (!res || !res.data || !res.data.versions || res.data.versions.length === 0) {
        if (body) body.innerHTML = `<p class="empty-state">No snapshots found for this file.</p>`;
        return;
    }

    let html = `<div class="table-responsive"><table class="cyber-table">
        <thead><tr><th>Ver</th><th>Plaintext Hash</th><th>Date</th><th>Action</th></tr></thead><tbody>`;
    
    res.data.versions.forEach(v => {
        html += `<tr>
            <td><span class="badge badge-active">v${v.version_number}</span></td>
            <td><span class="code-hash">${v.plaintext_sha256 ? v.plaintext_sha256.substring(0, 10) + '...' : '-'}</span></td>
            <td><span style="font-size:11px; color:var(--text-muted);">${v.created_at ? v.created_at.substring(0, 19).replace('T', ' ') : ''}</span></td>
            <td>
                <button class="btn btn-emerald btn-sm" onclick="closeModal(); executeRestore('${v.file_id}', '${v.version_id}', ${v.version_number})">Restore</button>
            </td>
        </tr>`;
    });
    html += `</tbody></table></div>`;
    if (body) body.innerHTML = html;
}

// Authorized File Edit & New Version Modal
async function openEditModal(fileId, filename) {
    const modalTitle = document.getElementById('modalTitle');
    const body = document.getElementById('modalBody');
    const modal = document.getElementById('quickModal');

    if (modalTitle) modalTitle.textContent = `Authorized Edit: ${filename || fileId}`;
    if (body) body.innerHTML = `<p style="color:var(--text-muted);">Loading current file content...</p>`;
    if (modal) modal.style.display = 'flex';

    let currentText = '';
    try {
        const resp = await fetch(`/demo/preview/${encodeURIComponent(fileId)}`);
        const res = await resp.json();
        if (resp.ok && res.ok && res.data && res.data.exists) {
            currentText = res.data.content || '';
        }
    } catch { /* ignore */ }

    if (body) {
        body.innerHTML = `
            <p style="font-size:12px; color:var(--text-muted); margin-bottom:10px;">
                Saving an edit here creates a new encrypted snapshot (<strong>v+1</strong>) and updates the Vault's trusted hash so your file stays <strong>PROTECTED</strong>.
            </p>
            <label class="field-label">Edit Text Content</label>
            <textarea id="editFileTextarea" class="text-input" rows="7" style="font-family:'JetBrains Mono',monospace; font-size:12px; width:100%; margin-bottom:12px; resize:vertical;">${escapeHtml(currentText)}</textarea>
            <label class="field-label" for="editConfirmPassword">Confirm Your Vault Password</label>
            <input type="password" id="editConfirmPassword" class="text-input" placeholder="Enter your Vault password to authorize this edit" autocomplete="off" style="margin-bottom:12px;">
            <button class="btn btn-emerald" onclick="submitAuthorizedTextEdit('${escapeHtml(fileId)}')" style="width:100%; margin-bottom:18px;">
                Save Authorized Edit (New Snapshot)
            </button>
            <hr style="border:none; border-top:1px solid var(--border-subtle); margin-bottom:14px;">
            <label class="field-label">Or Upload Updated File From Computer (Any File Type)</label>
            <div style="display:flex; gap:10px; align-items:center;">
                <input type="file" id="editUploadFileInput" class="text-input" style="padding:7px 12px; flex:1;">
                <button class="btn" onclick="submitAuthorizedFileUpload('${escapeHtml(fileId)}')">Upload New Version</button>
            </div>
        `;
    }
}

function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin);
}

async function syncLinkedDiskFile(fileId, contentData) {
    const handle = await getFileHandle(fileId);
    if (!handle || !handle.createWritable) return false;
    try {
        let perm = await handle.queryPermission({ mode: 'readwrite' });
        if (perm !== 'granted') {
            perm = await handle.requestPermission({ mode: 'readwrite' });
        }
        if (perm !== 'granted') return false;
        const writable = await handle.createWritable();
        await writable.write(contentData);
        await writable.close();
        return true;
    } catch {
        return false;
    }
}

async function checkVaultPasswordForEdit(password, fileId) {
    if (!password) {
        toast('Please enter your Vault password to save this edit.', 'warning');
        return false;
    }
    try {
        const resp = await fetch('/demo/verify-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password, file_id: fileId })
        });
        const data = await resp.json();
        if (resp.ok && data.ok) return true;
        if (resp.status === 403) {
            playTamperAlertBeep();
            await loadSecurityEvents();
        }
        toast(data.error?.message || 'Incorrect Vault password. Edit blocked!', 'error');
        return false;
    } catch (err) {
        toast('Error verifying password: ' + err.message, 'error');
        return false;
    }
}

async function submitAuthorizedTextEdit(fileId) {
    const textarea = document.getElementById('editFileTextarea');
    const pwInput = document.getElementById('editConfirmPassword');
    if (!textarea) return;

    const okPw = await checkVaultPasswordForEdit(pwInput ? pwInput.value : '', fileId);
    if (!okPw) {
        if (pwInput) { pwInput.value = ''; pwInput.focus(); }
        return;
    }

    const textVal = textarea.value;
    const b64 = utf8ToBase64(textVal);

    const res = await api(`/files/${encodeURIComponent(fileId)}`, 'PUT', {
        content_b64: b64
    }, 'Authorized File Edit');

    if (res && res.ok) {
        const synced = await syncLinkedDiskFile(fileId, new TextEncoder().encode(textVal));
        closeModal();
        toast(
            synced
                ? 'Authorized edit saved to Vault & your PC file! Status stays VERIFIED.'
                : 'Authorized edit saved to Vault! (PC copy was not overwritten.)',
            'success'
        );
        await loadDashboardMetrics();
        await loadFiles();
    }
}

async function submitAuthorizedFileUpload(fileId) {
    const input = document.getElementById('editUploadFileInput');
    const pwInput = document.getElementById('editConfirmPassword');
    const file = input && input.files && input.files[0];
    if (!file) {
        toast('Please choose an updated file first.', 'warning');
        return;
    }
    const okPw = await checkVaultPasswordForEdit(pwInput ? pwInput.value : '', fileId);
    if (!okPw) {
        if (pwInput) { pwInput.value = ''; pwInput.focus(); }
        return;
    }
    await uploadUpdatedFileForId(fileId, file, () => closeModal());
}

async function previewLocalVsVault(fileId) {
    const fileInput = document.getElementById('localCompareInput');
    const localFile = fileInput && fileInput.files && fileInput.files[0];
    const modalTitle = document.getElementById('modalTitle');
    const body = document.getElementById('modalBody');
    const modal = document.getElementById('quickModal');

    if (modalTitle) modalTitle.textContent = 'Compare: Vault Clean vs Your PC File';
    if (body) body.innerHTML = `<p style="color:var(--text-muted);">Loading comparison...</p>`;
    if (modal) modal.style.display = 'flex';

    let vaultText = '(Unable to load Vault copy)';
    let vaultSize = 0;
    try {
        const resp = await fetch(`/demo/preview/${encodeURIComponent(fileId)}`);
        const res = await resp.json();
        if (resp.ok && res.ok && res.data) {
            vaultText = res.data.content || '(Empty or binary file)';
            vaultSize = res.data.size_bytes || 0;
        }
    } catch { /* ignore */ }

    let localText = '(No local file selected)';
    let localSize = 0;
    if (localFile) {
        localSize = localFile.size;
        try {
            const raw = await localFile.text();
            localText = raw.slice(0, 2048);
        } catch {
            localText = '(Could not read local file as text)';
        }
    }

    if (body) {
        body.innerHTML = `
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
                <div>
                    <div style="font-size:11px; font-weight:700; color:var(--emerald); margin-bottom:6px; text-transform:uppercase;">
                        Vault Clean Version (${vaultSize} B)
                    </div>
                    <pre style="background:rgba(22,16,14,0.85); border:1px solid rgba(117,218,192,0.35); padding:12px; border-radius:10px; color:#e2e8f0; font-family:'JetBrains Mono',monospace; font-size:11.5px; max-height:280px; overflow-y:auto; white-space:pre-wrap; word-break:break-word;">${escapeHtml(vaultText)}</pre>
                </div>
                <div>
                    <div style="font-size:11px; font-weight:700; color:var(--rose); margin-bottom:6px; text-transform:uppercase;">
                        Your New PC File (${localSize} B)
                    </div>
                    <pre style="background:rgba(22,16,14,0.85); border:1px solid rgba(255,145,119,0.4); padding:12px; border-radius:10px; color:#ffe4dc; font-family:'JetBrains Mono',monospace; font-size:11.5px; max-height:280px; overflow-y:auto; white-space:pre-wrap; word-break:break-word;">${escapeHtml(localText)}</pre>
                </div>
            </div>
        `;
    }
}

function promptPasswordToApproveEdit(fileId, mode) {
    const modalTitle = document.getElementById('modalTitle');
    const body = document.getElementById('modalBody');
    const modal = document.getElementById('quickModal');

    if (modalTitle) modalTitle.textContent = 'Authorize Your File Edit';
    if (body) {
        body.innerHTML = `
            <p style="font-size:13px; color:var(--text-body); line-height:1.6; margin-bottom:14px;">
                Enter your <strong>Vault Password</strong> to confirm you made this change and save it as a new protected version.
            </p>
            <label class="field-label" for="approveEditPassword">Vault Password</label>
            <input type="password" id="approveEditPassword" class="text-input" placeholder="Enter your Vault password" autocomplete="off" style="margin-bottom:14px;">
            <div style="display:flex; justify-content:flex-end; gap:10px;">
                <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
                <button type="button" class="btn btn-emerald" onclick="confirmApproveEditWithPassword('${escapeHtml(fileId)}', '${mode}')">Confirm & Save New Version</button>
            </div>
        `;
        setTimeout(() => document.getElementById('approveEditPassword')?.focus(), 50);
    }
    if (modal) modal.style.display = 'flex';
}

async function confirmApproveEditWithPassword(fileId, mode) {
    const pwInput = document.getElementById('approveEditPassword');
    const okPw = await checkVaultPasswordForEdit(pwInput ? pwInput.value : '', fileId);
    if (!okPw) {
        if (pwInput) { pwInput.value = ''; pwInput.focus(); }
        return;
    }
    closeModal();

    if (mode === 'input') {
        const input = document.getElementById('localCompareInput');
        const file = input && input.files && input.files[0];
        if (!file) return;
        await uploadUpdatedFileForId(fileId, file, () => {
            const box = document.getElementById('localCompareResult');
            if (box) box.style.display = 'none';
        });
    } else if (mode === 'linked') {
        const handle = await getFileHandle(fileId);
        if (!handle) {
            toast('Linked file handle not found. Use Edit -> Upload New Version instead.', 'warning');
            return;
        }
        try {
            const file = await handle.getFile();
            await uploadUpdatedFileForId(fileId, file, () => verifyAllVaultFiles());
        } catch (err) {
            toast('Could not read linked file: ' + err.message, 'error');
        }
    }
}

async function approveLocalFileInput(fileId) {
    const input = document.getElementById('localCompareInput');
    const file = input && input.files && input.files[0];
    if (!file) {
        toast('Please select your edited file first.', 'warning');
        return;
    }
    promptPasswordToApproveEdit(fileId, 'input');
}

async function approveLinkedLocalFile(fileId) {
    const handle = await getFileHandle(fileId);
    if (!handle) {
        toast('Linked file handle not found. Use Edit -> Upload New Version instead.', 'warning');
        return;
    }
    promptPasswordToApproveEdit(fileId, 'linked');
}

async function uploadUpdatedFileForId(fileId, file, onSuccess) {
    try {
        const formData = new FormData();
        formData.append('file', file, file.name);
        const resp = await fetch(`${API}/files/${encodeURIComponent(fileId)}`, {
            method: 'PUT',
            body: formData
        });
        const data = await resp.json();
        const outputEl = document.getElementById('rawJsonOutput');
        if (outputEl) outputEl.textContent = JSON.stringify({ http_status: resp.status, ...data }, null, 2);

        if (resp.ok && data.ok !== false) {
            toast('New authorized version saved! File is PROTECTED and VERIFIED.', 'success');
            await loadDashboardMetrics();
            await loadFiles();
            if (onSuccess) await onSuccess();
        } else {
            toast(data.error?.message || 'Failed to save updated version.', 'error');
        }
    } catch (err) {
        toast('Error saving updated version: ' + err.message, 'error');
    }
}

async function deleteFileHandle(fileId) {
    linkedFileHandles.delete(fileId);
    try {
        const db = await openHandleDB();
        if (!db) return;
        const tx = db.transaction('handles', 'readwrite');
        tx.objectStore('handles').delete(fileId);
    } catch { /* ignore */ }
}

let activeRowMenuFileId = null;

function getFloatingRowMenu() {
    let menu = document.getElementById('floatingRowMenu');
    if (!menu) {
        menu = document.createElement('div');
        menu.id = 'floatingRowMenu';
        menu.className = 'more-menu-dropdown';
        document.body.appendChild(menu);
    }
    return menu;
}

function closeAllRowMenus() {
    activeRowMenuFileId = null;
    const menu = document.getElementById('floatingRowMenu');
    if (menu) menu.classList.remove('open');
}

function toggleRowMenu(event, fileId, filename) {
    event.stopPropagation();
    const menu = getFloatingRowMenu();
    if (activeRowMenuFileId === fileId && menu.classList.contains('open')) {
        closeAllRowMenus();
        return;
    }

    activeRowMenuFileId = fileId;
    menu.innerHTML = '';

    const items = [
        { label: 'Preview', fn: () => previewSandboxFile(fileId) },
        { label: 'Edit', fn: () => openEditModal(fileId, filename) },
        { label: 'Snapshot', fn: () => createManualBackup(fileId) },
        { label: 'Versions', fn: () => openVersionsModal(fileId, filename) },
        { label: 'Remove', danger: true, fn: () => removeFileFromVault(fileId, filename) },
    ];

    items.forEach((item) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = item.danger ? 'more-menu-item danger' : 'more-menu-item';
        btn.textContent = item.label;
        btn.onclick = (e) => {
            e.stopPropagation();
            closeAllRowMenus();
            item.fn();
        };
        menu.appendChild(btn);
    });

    const rect = event.currentTarget.getBoundingClientRect();
    menu.classList.add('open');
    const menuWidth = 160;
    const menuHeight = 195;
    const left = Math.max(12, Math.min(window.innerWidth - menuWidth - 12, rect.right - menuWidth));
    const top = (rect.bottom + menuHeight > window.innerHeight)
        ? Math.max(12, rect.top - menuHeight - 6)
        : rect.bottom + 6;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
}

document.addEventListener('click', () => closeAllRowMenus());

function removeFileFromVault(fileId, filename) {
    const modalTitle = document.getElementById('modalTitle');
    const body = document.getElementById('modalBody');
    const modal = document.getElementById('quickModal');

    if (modalTitle) modalTitle.textContent = 'Remove File From Vault';
    if (body) {
        body.innerHTML = `
            <p style="font-size:13.5px; color:var(--text-body); line-height:1.6; margin-bottom:14px;">
                Are you sure you want to remove <strong>${escapeHtml(filename || fileId)}</strong> from your Student Vault account?<br>
                <span style="color:var(--text-muted); font-size:12px;">This removes it from the website and deletes its vault backups. <strong>Your original file on your computer will NOT be touched.</strong></span>
            </p>
            <label class="field-label" for="removeConfirmPassword">Confirm Your Vault Password</label>
            <input type="password" id="removeConfirmPassword" class="text-input" placeholder="Enter your Vault password" autocomplete="off" style="margin-bottom:14px;">
            <div style="display:flex; justify-content:flex-end; gap:10px;">
                <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
                <button type="button" class="btn btn-rose" onclick="confirmRemoveFileFromVault('${escapeHtml(fileId)}')">Yes, Remove from Vault</button>
            </div>
        `;
        setTimeout(() => document.getElementById('removeConfirmPassword')?.focus(), 50);
    }
    if (modal) modal.style.display = 'flex';
}

async function confirmRemoveFileFromVault(fileId) {
    const pwInput = document.getElementById('removeConfirmPassword');
    const password = pwInput ? pwInput.value : '';
    if (!password) {
        toast('Please enter your Vault password to remove this file.', 'warning');
        pwInput?.focus();
        return;
    }

    try {
        const resp = await fetch(`/demo/remove/${encodeURIComponent(fileId)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password })
        });
        const data = await resp.json();
        const outputEl = document.getElementById('rawJsonOutput');
        if (outputEl) outputEl.textContent = JSON.stringify({ http_status: resp.status, ...data }, null, 2);

        if (resp.ok && data.ok !== false) {
            closeModal();
            await deleteFileHandle(fileId);
            const integrityBody = document.getElementById('integrityTableBody');
            if (integrityBody) {
                integrityBody.innerHTML = `<tr><td colspan="6" class="empty-state"><p>Click "Audit All Sandbox Files" or verify individual files to view integrity telemetry.</p></td></tr>`;
            }
            const statIntegrity = document.getElementById('statIntegrity');
            if (statIntegrity) {
                statIntegrity.textContent = '100%';
                statIntegrity.style.color = 'var(--emerald)';
            }
            const localCompareBox = document.getElementById('localCompareResult');
            if (localCompareBox) localCompareBox.style.display = 'none';
            toast(data.data?.message || 'Removed from Vault (your PC file was not touched).', 'success');
            await loadDashboardMetrics();
            await loadFiles();
            await loadSecurityEvents();
        } else {
            if (resp.status === 403) {
                playTamperAlertBeep();
                await loadSecurityEvents();
            }
            toast(data.error?.message || 'Failed to remove file from Vault.', 'error');
            if (pwInput) {
                pwInput.value = '';
                pwInput.focus();
            }
        }
    } catch (err) {
        closeModal();
        toast('Error removing file: ' + err.message, 'error');
    }
}

function closeModal() {
    const modal = document.getElementById('quickModal');
    if (modal) modal.style.display = 'none';
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// DOM Setup
window.addEventListener('DOMContentLoaded', async () => {
    // Setup Drag & Drop on dropzone
    const dropzone = document.getElementById('dropzone');
    if (dropzone) {
        ['dragenter', 'dragover'].forEach(evtName => {
            dropzone.addEventListener(evtName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropzone.classList.add('dragover');
            });
        });

        ['dragleave', 'drop'].forEach(evtName => {
            dropzone.addEventListener(evtName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropzone.classList.remove('dragover');
            });
        });

        dropzone.addEventListener('drop', async (e) => {
            const dt = e.dataTransfer;
            selectedUploadHandle = null;
            if (dt && dt.items && dt.items[0] && dt.items[0].getAsFileSystemHandle) {
                try {
                    const h = await dt.items[0].getAsFileSystemHandle();
                    if (h && h.kind === 'file') {
                        selectedUploadHandle = h;
                        const file = await h.getFile();
                        showSelectedFileBanner(file);
                        return;
                    }
                } catch { /* fallback below */ }
            }
            if (dt && dt.files && dt.files[0]) {
                showSelectedFileBanner(dt.files[0]);
            }
        });
    }

    // Setup Upload Form
    const uploadForm = document.getElementById('uploadForm');
    if (uploadForm) {
        uploadForm.addEventListener('submit', async function(e) {
            e.preventDefault();
            const fileInput = document.getElementById('fileInput');
            const fileToUpload = selectedUploadFile || (fileInput && fileInput.files && fileInput.files[0]);

            if (!fileToUpload) {
                toast('Please choose or drop a file to upload.', 'warning');
                return;
            }

            const btn = document.getElementById('btnUploadSubmit');
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = `<span>Encrypting & Ingesting...</span>`;
            }

            try {
                const formData = new FormData();
                formData.append('file', fileToUpload, fileToUpload.name);
                const relPathInput = this.querySelector('input[name="relative_path"]');
                if (relPathInput && relPathInput.value.trim()) {
                    formData.append('relative_path', relPathInput.value.trim());
                }

                const response = await fetch(API + '/upload', {
                    method: 'POST',
                    body: formData
                });

                if (response.status === 401) {
                    toast('Session expired. Redirecting to login...', 'warning');
                    setTimeout(() => location.href = '/', 1500);
                    return;
                }

                const text = await response.text();
                let data;
                try {
                    data = JSON.parse(text);
                } catch {
                    throw new Error(`Upload error (HTTP ${response.status}).`);
                }

                const outputEl = document.getElementById('rawJsonOutput');
                if (outputEl) outputEl.textContent = JSON.stringify(data, null, 2);

                if (response.ok && data.ok !== false) {
                    const uploadedFileId = data.data?.tracked_file?.file_id;
                    if (uploadedFileId && selectedUploadHandle) {
                        await saveFileHandle(uploadedFileId, selectedUploadHandle);
                    }
                    selectedUploadHandle = null;
                    toast('File encrypted with AES-256-GCM and saved to vault!', 'success');
                    this.reset();
                    showSelectedFileBanner(null);
                    await loadDashboardMetrics();
                    await loadFiles();
                    switchTab('tabFiles');
                } else {
                    playTamperAlertBeep();
                    toast(data.error?.message || 'File upload failed', 'error');
                }
            } catch (err) {
                toast(err.message, 'error');
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = `<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"></path></svg><span>Encrypt & Ingest to Vault</span>`;
                }
            }
        });
    }

    await checkStatus();
    await loadDashboardMetrics();
    await loadFiles();
    await verifyAllVaultFiles({ silentIfClean: true });
});
