/**
 * FO Network Mapper - Cloud Synchronization Module
 * Sinkronisasi Real-Time Otomatis Antar-Device dengan Session Auth & Anti-Konflik (Optimistic Concurrency Control).
 */

const PRIMARY_SYNC_API = (typeof window !== 'undefined' && window.location && window.location.origin && window.location.origin.startsWith('http') && !window.location.origin.includes('localhost') && !window.location.origin.includes('127.0.0.1'))
    ? `${window.location.origin}/api/sync`
    : 'https://fo-network-jaffier-mapper.vercel.app/api/sync';

let isCloudSyncInProgress = false;
let cloudSyncTimer = null;
let lastSyncCheckTimestamp = 0;
let lastKnownCloudUpdatedAt = (typeof localStorage !== 'undefined') ? (localStorage.getItem('fo_mapper_updated_at') || null) : null;
let lastKnownCloudRevision = (typeof localStorage !== 'undefined') ? (parseInt(localStorage.getItem('fo_mapper_cloud_rev') || '0', 10) || 0) : 0;

function isSyncSameOrigin() {
    if (typeof window === 'undefined' || !window.location || !window.location.origin) return false;
    return PRIMARY_SYNC_API.startsWith(window.location.origin);
}

function buildSyncHeaders(includeJson = false) {
    const headers = {};
    if (includeJson) headers['Content-Type'] = 'application/json';
    const token = (typeof window !== 'undefined' && typeof window.getAuthToken === 'function')
        ? window.getAuthToken()
        : sessionStorage.getItem('fo_auth_token');
    if (token && !String(token).startsWith('local_tok_')) {
        headers['Authorization'] = `Bearer ${token}`;
        headers['x-auth-token'] = token;
    }
    return headers;
}

/**
 * Render Pill Indikator Cloud Sync di Header
 */
function renderCloudSyncPill(status = 'synced', text = 'Cloud: Otomatis') {
    const container = document.getElementById('cloud-sync-pill-container');
    if (!container) return;

    let badgeHtml = '';
    if (status === 'syncing') {
        badgeHtml = `
            <button onclick="triggerManualCloudSync()" title="Sedang menyinkronkan data dengan Cloud Server..." class="px-2 sm:px-2.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-semibold bg-indigo-900/80 hover:bg-indigo-800 text-indigo-200 border border-indigo-500/50 shadow-lg backdrop-blur flex items-center gap-1.5 transition">
                <i class="fa-solid fa-arrows-rotate fa-spin text-indigo-300"></i>
                <span class="hidden sm:inline">${text}</span>
            </button>
        `;
    } else if (status === 'synced') {
        badgeHtml = `
            <button onclick="triggerManualCloudSync()" title="Data tersinkron otomatis ke Cloud (Rev #${lastKnownCloudRevision || 0}). Klik untuk refresh." class="px-2 sm:px-2.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-semibold bg-slate-800/90 hover:bg-slate-750 text-slate-200 border border-emerald-500/50 shadow-lg backdrop-blur flex items-center gap-1.5 transition">
                <span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                <i class="fa-solid fa-cloud text-emerald-400 text-xs"></i>
                <span class="hidden sm:inline text-emerald-300 font-medium">Cloud Sinkron</span>
            </button>
        `;
    } else {
        badgeHtml = `
            <button onclick="triggerManualCloudSync()" title="Koneksi Cloud terputus atau perlu login ulang. Klik untuk coba lagi." class="px-2 sm:px-2.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-semibold bg-slate-800/90 hover:bg-slate-750 text-amber-300 border border-amber-500/50 shadow-lg backdrop-blur flex items-center gap-1.5 transition">
                <span class="w-2 h-2 rounded-full bg-amber-400"></span>
                <i class="fa-solid fa-cloud-arrow-down text-amber-400 text-xs"></i>
                <span class="hidden sm:inline">Offline (Lokal)</span>
            </button>
        `;
    }

    container.innerHTML = badgeHtml;
}

/**
 * Kirim data perubahan lokal ke Cloud (dilengkapi token sesi + anti-konflik)
 */
async function pushDataToCloud(payload, options = {}) {
    if (typeof hasWritePermission === 'function' && !hasWritePermission()) {
        console.warn('[CloudSync] Upload dilewati: Hak akses Read-Only / Guest.');
        return;
    }

    const currentLogs = (typeof getActivityLogs === 'function')
        ? getActivityLogs()
        : ((typeof window.activityLogs !== 'undefined' && Array.isArray(window.activityLogs)) ? window.activityLogs : []);

    if (!payload || !payload.nodes || !payload.cables) {
        payload = {
            nodes: (typeof nodes !== 'undefined') ? nodes : (window.nodes || []),
            cables: (typeof cables !== 'undefined') ? cables : (window.cables || []),
            activityLogs: currentLogs,
            updatedAt: new Date().toISOString(),
            updatedBy: (typeof getCurrentUser === 'function' && getCurrentUser()) ? (getCurrentUser().name || getCurrentUser().username) : 'Admin'
        };
    } else if (!payload.activityLogs || payload.activityLogs.length === 0) {
        payload.activityLogs = currentLogs;
    }

    const requestBody = {
        ...payload,
        expectedUpdatedAt: lastKnownCloudUpdatedAt,
        expectedRev: lastKnownCloudRevision,
        forceOverwrite: !!options.forceOverwrite
    };

    renderCloudSyncPill('syncing', 'Menyimpan ke Cloud...');

    try {
        const res = await fetch(`${PRIMARY_SYNC_API}?type=network`, {
            method: 'POST',
            credentials: isSyncSameOrigin() ? 'same-origin' : 'omit',
            headers: buildSyncHeaders(true),
            body: JSON.stringify(requestBody)
        });

        const resData = await res.json().catch(() => ({}));

        if (res.ok) {
            lastKnownCloudUpdatedAt = resData.updatedAt || payload.updatedAt || new Date().toISOString();
            lastKnownCloudRevision = resData.rev || (lastKnownCloudRevision + 1);
            localStorage.setItem('fo_mapper_updated_at', lastKnownCloudUpdatedAt);
            localStorage.setItem('fo_mapper_cloud_rev', String(lastKnownCloudRevision));
            renderCloudSyncPill('synced', 'Cloud: Tersinkron');
            console.log(`[CloudSync] Upload sukses rev #${lastKnownCloudRevision}: ${payload.nodes.length} titik, ${payload.cables.length} kabel.`);
            return;
        }

        if (res.status === 409 && resData.error === 'conflict') {
            renderCloudSyncPill('offline', 'Konflik Data');
            const updaterName = resData.serverUpdatedBy || 'Admin lain';
            const useLatest = confirm(
                `⚠️ Konflik Simpan Cloud!\n\n` +
                `Data peta di server baru saja diperbarui oleh "${updaterName}" sebelum perubahan Anda tersimpan.\n\n` +
                `• Klik [OK] untuk MUAT DATA TERBARU dari Cloud agar perubahan admin lain tidak hilang.\n` +
                `• Klik [Batal] jika ingin MENIMPA data Cloud dengan versi Anda sekarang.`
            );

            if (useLatest && resData.serverData) {
                if (typeof window.setNetworkData === 'function') {
                    window.setNetworkData(
                        resData.serverData.nodes || [],
                        resData.serverData.cables || [],
                        resData.serverData.activityLogs || null,
                        false
                    );
                }
                lastKnownCloudUpdatedAt = resData.serverUpdatedAt || resData.serverData.updatedAt || new Date().toISOString();
                lastKnownCloudRevision = resData.serverRev || resData.serverData.rev || 0;
                localStorage.setItem('fo_mapper_updated_at', lastKnownCloudUpdatedAt);
                localStorage.setItem('fo_mapper_cloud_rev', String(lastKnownCloudRevision));
                renderCloudSyncPill('synced', 'Cloud: Tersinkron');
                if (typeof showToast === 'function') {
                    showToast(`☁️ Data terbaru dari "${updaterName}" telah dimuat.`);
                }
            } else if (!useLatest) {
                await pushDataToCloud(payload, { forceOverwrite: true });
            }
            return;
        }

        if (res.status === 401 || res.status === 403) {
            renderCloudSyncPill('offline', 'Perlu Login');
            if (typeof showToast === 'function') {
                showToast('⚠️ Sesi login berakhir atau ditolak server. Silakan login ulang untuk menyimpan ke Cloud.');
            }
            return;
        }

        console.warn('[CloudSync] Server Cloud merespon status:', res.status, resData.error || '');
        renderCloudSyncPill('offline', 'Offline');
    } catch (err) {
        console.warn('[CloudSync] Primary API POST gagal:', err.message);
        renderCloudSyncPill('offline', 'Offline');
    }
}

/**
 * Tarik data terbaru dari Cloud (Auto-Download / Sync hemat bandwidth dengan ?meta=1)
 */
async function pullDataFromCloud(isManual = false) {
    if (isCloudSyncInProgress) return;
    if (!isManual && (Date.now() - lastSyncCheckTimestamp < 2000)) return;

    if (typeof currentMode !== 'undefined' && currentMode === 'cable' && typeof activeCablePoints !== 'undefined' && activeCablePoints.length > 0) return;
    if (typeof editingCableId !== 'undefined' && editingCableId) return;

    isCloudSyncInProgress = true;
    lastSyncCheckTimestamp = Date.now();
    if (isManual) renderCloudSyncPill('syncing', 'Memeriksa Cloud...');

    const localUpdatedAt = localStorage.getItem('fo_mapper_updated_at') || '';
    const currentNodes = (typeof window.nodes !== 'undefined' && Array.isArray(window.nodes)) ? window.nodes : [];
    const currentCables = (typeof window.cables !== 'undefined' && Array.isArray(window.cables)) ? window.cables : [];
    const currentLogs = (typeof getActivityLogs === 'function')
        ? getActivityLogs()
        : ((typeof window.activityLogs !== 'undefined' && Array.isArray(window.activityLogs)) ? window.activityLogs : []);
    const localHasData = (currentNodes.length > 0 || currentCables.length > 0);

    let cloudData = null;

    try {
        // Optimasi: cek metadata (~120 byte) terlebih dahulu jika data lokal sudah ada, agar tidak mengunduh ratusan KB tiap polling
        if (!isManual && localHasData) {
            const metaRes = await fetch(`${PRIMARY_SYNC_API}?type=network&meta=1&_cb=${Date.now()}`, {
                method: 'GET',
                cache: 'no-store',
                credentials: isSyncSameOrigin() ? 'same-origin' : 'omit',
                headers: { 'Accept': 'application/json' }
            });
            if (metaRes.ok) {
                const meta = await metaRes.json();
                const metaRev = Number(meta.rev || 0);
                const isUpToDate = (meta.updatedAt && meta.updatedAt === localUpdatedAt) &&
                    (metaRev === 0 || metaRev === lastKnownCloudRevision) &&
                    (meta.nodesCount === currentNodes.length) &&
                    (meta.cablesCount === currentCables.length) &&
                    (meta.logsCount === currentLogs.length);
                if (isUpToDate) {
                    renderCloudSyncPill('synced', 'Cloud: Tersinkron');
                    isCloudSyncInProgress = false;
                    return;
                }
            }
        }

        const fetchUrl = `${PRIMARY_SYNC_API}?type=network&_cb=${Date.now()}`;
        const res = await fetch(fetchUrl, {
            method: 'GET',
            cache: 'no-store',
            credentials: isSyncSameOrigin() ? 'same-origin' : 'omit',
            headers: {
                'Accept': 'application/json',
                'Cache-Control': 'no-cache, no-store, must-revalidate',
                'Pragma': 'no-cache'
            }
        });
        if (res.ok) {
            cloudData = await res.json();
        }
    } catch (err) {
        console.warn('[CloudSync] Primary API GET gagal:', err.message);
    }

    if (!cloudData) {
        renderCloudSyncPill('offline', 'Offline');
        isCloudSyncInProgress = false;
        if (isManual && typeof showToast === 'function') {
            showToast('⚠️ Gagal terhubung ke Cloud. Pastikan koneksi internet aktif.');
        }
        return;
    }

    try {
        const cloudHasData = cloudData && ((cloudData.nodes && cloudData.nodes.length > 0) || (cloudData.cables && cloudData.cables.length > 0));

        if (!cloudHasData && localHasData) {
            await pushDataToCloud({
                nodes: currentNodes,
                cables: currentCables,
                activityLogs: currentLogs,
                updatedAt: new Date().toISOString(),
                updatedBy: (typeof getCurrentUser === 'function' && getCurrentUser()) ? getCurrentUser().name : 'Admin'
            });
            isCloudSyncInProgress = false;
            return;
        }

        if (cloudHasData) {
            const cloudLogsCount = (cloudData.activityLogs && Array.isArray(cloudData.activityLogs)) ? cloudData.activityLogs.length : 0;
            const cloudRev = Number(cloudData.rev || 0);
            const isDifferent = (cloudData.updatedAt && cloudData.updatedAt !== localUpdatedAt) ||
                                (cloudRev > 0 && cloudRev !== lastKnownCloudRevision) ||
                                (currentNodes.length !== cloudData.nodes.length) ||
                                (currentCables.length !== cloudData.cables.length) ||
                                (cloudLogsCount !== currentLogs.length) ||
                                isManual;

            if (isDifferent) {
                if (typeof window.setNetworkData === 'function') {
                    const shouldFit = isManual || (currentNodes.length === 0) || (currentNodes.length < cloudData.nodes.length);
                    window.setNetworkData(cloudData.nodes, cloudData.cables, cloudData.activityLogs, shouldFit);
                }

                lastKnownCloudUpdatedAt = cloudData.updatedAt || new Date().toISOString();
                lastKnownCloudRevision = cloudRev;
                localStorage.setItem('fo_mapper_updated_at', lastKnownCloudUpdatedAt);
                localStorage.setItem('fo_mapper_cloud_rev', String(lastKnownCloudRevision));

                if (isManual && typeof showToast === 'function') {
                    showToast(`☁️ Sinkronisasi berhasil! ${cloudData.nodes.length} Titik, ${cloudData.cables.length} Jalur & ${cloudLogsCount} Log aktif.`);
                } else if (typeof showToast === 'function' && (currentNodes.length !== cloudData.nodes.length || currentCables.length !== cloudData.cables.length)) {
                    showToast(`☁️ Update Cloud diterima: ${cloudData.nodes.length} Titik & ${cloudData.cables.length} Jalur Kabel.`);
                }
            }
        }

        renderCloudSyncPill('synced', 'Cloud: Tersinkron');
    } catch (err) {
        console.warn('[CloudSync] Error memproses data Cloud:', err.message);
        renderCloudSyncPill('offline', 'Offline');
    } finally {
        isCloudSyncInProgress = false;
    }
}

function triggerManualCloudSync() {
    pullDataFromCloud(true);
}

/**
 * Inisialisasi Cloud Sync saat peta selesai dimuat
 */
function initCloudSync() {
    renderCloudSyncPill('syncing', 'Menghubungkan ke Cloud...');

    setTimeout(() => {
        pullDataFromCloud(false);
    }, 100);

    if (cloudSyncTimer) clearInterval(cloudSyncTimer);
    cloudSyncTimer = setInterval(() => {
        if (!document.hidden && navigator.onLine) {
            pullDataFromCloud(false);
        }
    }, 15000);

    window.addEventListener('focus', () => {
        pullDataFromCloud(false);
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            document.body.classList.remove('tab-hidden');
            pullDataFromCloud(false);
        } else {
            document.body.classList.add('tab-hidden');
        }
    });
    window.addEventListener('online', () => {
        pullDataFromCloud(false);
    });
}

if (typeof window !== 'undefined') {
    window.initCloudSync = initCloudSync;
    window.pushDataToCloud = pushDataToCloud;
    window.pullDataFromCloud = pullDataFromCloud;
    window.triggerManualCloudSync = triggerManualCloudSync;
    window.renderCloudSyncPill = renderCloudSyncPill;
}
