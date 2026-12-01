const {
    sanitizeUserPublic,
    getAuthenticatedSessionUser,
    isServiceAppAuthorized,
    applyCors,
    parseRequestBody,
    readGistJson,
    writeGistFiles
} = require('./_lib/security');

function canWriteNetwork(authUser) {
    if (!authUser) return false;
    const role = String(authUser.role || '').toUpperCase();
    return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

module.exports = async (req, res) => {
    applyCors(req, res, 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    let parsedBody = null;
    if (req.method === 'POST') {
        try {
            parsedBody = parseRequestBody(req);
        } catch (err) {
            return res.status(400).json({ error: 'Format JSON tidak valid.' });
        }
    }

    const type = (req.query && req.query.type) || (parsedBody && parsedBody.type) || 'network';
    const filename = (type === 'users') ? 'fo_users_data.json' : 'fo_network_data.json';

    const authUser = getAuthenticatedSessionUser(req);
    const serviceAuthorized = isServiceAppAuthorized(req);

    if (req.method === 'GET') {
        try {
            if (type === 'users') {
                const isSuper = authUser && authUser.role === 'SUPER_ADMIN';
                if (!isSuper && !serviceAuthorized) {
                    return res.status(403).json({
                        error: 'Akses Ditolak: Hanya SUPER ADMIN yang dapat mengakses daftar pengguna.'
                    });
                }
                const users = await readGistJson('fo_users_data.json', []);
                const safeList = Array.isArray(users) ? users.map(sanitizeUserPublic) : [];
                return res.status(200).json(safeList);
            }

            const networkData = await readGistJson(filename, { nodes: [], cables: [], activityLogs: [], rev: 0 });
            if (networkData && typeof networkData === 'object' && networkData.rev === undefined) {
                networkData.rev = 0;
            }
            if (req.query && req.query.meta === '1') {
                return res.status(200).json({
                    rev: Number((networkData && networkData.rev) || 0),
                    updatedAt: (networkData && networkData.updatedAt) || '',
                    updatedBy: (networkData && networkData.updatedBy) || '',
                    nodesCount: Array.isArray(networkData && networkData.nodes) ? networkData.nodes.length : 0,
                    cablesCount: Array.isArray(networkData && networkData.cables) ? networkData.cables.length : 0,
                    logsCount: Array.isArray(networkData && networkData.activityLogs) ? networkData.activityLogs.length : 0
                });
            }
            return res.status(200).json(networkData);
        } catch (err) {
            console.error('[api/sync GET] Error:', err);
            return res.status(500).json({ error: 'Gagal membaca data dari cloud', details: err.message });
        }
    }

    if (req.method === 'POST') {
        // Proteksi penulisan: Wajib sesi login Admin/Super Admin (atau kunci server-to-server)
        if (!canWriteNetwork(authUser) && !serviceAuthorized) {
            const status = authUser ? 403 : 401;
            return res.status(status).json({
                error: status === 401
                    ? 'Autentikasi Diperlukan: Silakan login sebagai Admin atau Super Admin.'
                    : 'Akses Ditolak: Role Anda tidak memiliki izin menyimpan perubahan ke Cloud.'
            });
        }

        try {
            const body = parsedBody || {};

            // Proteksi khusus penulisan user list
            const isUsersPayload = (type === 'users') || Array.isArray(body) || (body && body.users && Array.isArray(body.users) && !body.nodes && !body.cables);
            if (isUsersPayload) {
                if (!(authUser && authUser.role === 'SUPER_ADMIN') && !serviceAuthorized) {
                    return res.status(403).json({ error: 'Akses Ditolak: Hanya SUPER ADMIN yang dapat memperbarui daftar akun.' });
                }
                const usersList = Array.isArray(body) ? body : (body.users || []);
                await writeGistFiles({
                    'fo_users_data.json': { content: JSON.stringify(usersList, null, 2) }
                });
                return res.status(200).json({
                    success: true,
                    target: 'fo_users_data.json',
                    updatedAt: new Date().toISOString()
                });
            }

            // Baca versi terbaru di Gist terlebih dahulu untuk cek konflik antar-admin
            const currentData = await readGistJson('fo_network_data.json', {
                nodes: [],
                cables: [],
                activityLogs: [],
                rev: 0,
                updatedAt: ''
            });
            const currentRev = Number((currentData && currentData.rev) || 0);
            const currentUpdatedAt = String((currentData && currentData.updatedAt) || '');

            const forceOverwrite = !!body.forceOverwrite;
            if (!forceOverwrite) {
                const hasRevConflict = (body.expectedRev !== undefined && body.expectedRev !== null && currentRev > 0 && Number(body.expectedRev) !== currentRev);
                const hasTsConflict = (body.expectedUpdatedAt && currentUpdatedAt && String(body.expectedUpdatedAt) !== currentUpdatedAt);

                if (hasRevConflict || hasTsConflict) {
                    return res.status(409).json({
                        error: 'conflict',
                        message: `Konflik Simpan: Data Cloud baru saja diperbarui oleh ${(currentData && currentData.updatedBy) || 'Admin lain'}.`,
                        serverRev: currentRev,
                        serverUpdatedAt: currentUpdatedAt,
                        serverUpdatedBy: (currentData && currentData.updatedBy) || 'Admin lain',
                        serverData: currentData
                    });
                }
            }

            const nextRev = currentRev + 1;
            const nowIso = new Date().toISOString();
            const verifiedUpdater = authUser
                ? (authUser.name || authUser.username || 'Admin')
                : (body.updatedBy || 'System');

            const sanitizedPayload = {
                nodes: Array.isArray(body.nodes) ? body.nodes : [],
                cables: Array.isArray(body.cables) ? body.cables : [],
                activityLogs: Array.isArray(body.activityLogs) ? body.activityLogs.slice(0, 150) : [],
                rev: nextRev,
                updatedAt: nowIso,
                updatedBy: verifiedUpdater
            };

            await writeGistFiles({
                'fo_network_data.json': { content: JSON.stringify(sanitizedPayload, null, 2) }
            });

            return res.status(200).json({
                success: true,
                target: 'fo_network_data.json',
                updatedAt: nowIso,
                rev: nextRev
            });
        } catch (err) {
            console.error('[api/sync POST] Error:', err);
            return res.status(500).json({ error: 'Gagal menyimpan data ke cloud', details: err.message });
        }
    }

    return res.status(405).json({ error: 'Method Not Allowed' });
};
