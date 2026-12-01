const {
    DEFAULT_USERS,
    sha256Hex,
    sanitizeUserPublic,
    getAuthenticatedSessionUser,
    applyCors,
    parseRequestBody,
    readGistJson,
    writeGistFiles
} = require('./_lib/security');

function resolveUsersAction(req) {
    if (req.query && req.query.action) return String(req.query.action).toLowerCase();
    const urlPath = (req.url || '').split('?')[0].toLowerCase();
    if (urlPath.endsWith('/update')) return 'update';
    if (urlPath.endsWith('/delete')) return 'delete';
    return '';
}

async function loadUsersStore() {
    let users = await readGistJson('fo_users_data.json', null);
    if (!Array.isArray(users) || users.length === 0) {
        users = DEFAULT_USERS.map(u => ({ ...u }));
    }
    return users;
}

async function saveUsersStore(users) {
    await writeGistFiles({
        'fo_users_data.json': { content: JSON.stringify(users, null, 2) }
    });
}

module.exports = async (req, res) => {
    applyCors(req, res, 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.status(200).end();

    const authUser = getAuthenticatedSessionUser(req);
    if (!authUser || authUser.role !== 'SUPER_ADMIN') {
        return res.status(403).json({
            error: 'Akses Ditolak (403 Forbidden): Hanya SUPER ADMIN yang diizinkan mengelola akun.',
            requiredRole: 'SUPER_ADMIN',
            currentRole: authUser ? authUser.role : 'GUEST'
        });
    }

    const action = resolveUsersAction(req);

    try {
        // GET /api/users — List semua akun (tanpa password)
        if (req.method === 'GET') {
            const users = await loadUsersStore();
            return res.status(200).json({ users: users.map(sanitizeUserPublic) });
        }

        // POST /api/users/update or PUT /api/users
        if ((req.method === 'PUT') || (req.method === 'POST' && action === 'update')) {
            const { id, role, name, password } = parseRequestBody(req);
            const targetId = id || (req.query && req.query.id);
            const users = await loadUsersStore();
            const targetUser = users.find(u => u.id === targetId);
            if (!targetUser) {
                return res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
            }

            if (role && ['SUPER_ADMIN', 'ADMIN', 'USER'].includes(String(role).toUpperCase())) {
                const nextRole = String(role).toUpperCase();
                if (targetUser.role === 'SUPER_ADMIN' && nextRole !== 'SUPER_ADMIN') {
                    const superCount = users.filter(u => u.role === 'SUPER_ADMIN').length;
                    if (superCount <= 1) {
                        return res.status(400).json({ error: 'Sistem wajib memiliki minimal satu akun SUPER ADMIN aktif.' });
                    }
                }
                targetUser.role = nextRole;
                targetUser.avatar = nextRole === 'SUPER_ADMIN' ? 'fa-user-shield' : (nextRole === 'ADMIN' ? 'fa-user-gear' : 'fa-hard-hat');
            }

            if (name) targetUser.name = String(name).trim();
            if (password && String(password).trim().length >= 4) {
                targetUser.password = sha256Hex(String(password).trim());
            }

            await saveUsersStore(users);
            return res.status(200).json({ success: true, user: sanitizeUserPublic(targetUser) });
        }

        // POST /api/users/delete or DELETE /api/users
        if ((req.method === 'DELETE') || (req.method === 'POST' && action === 'delete')) {
            const body = parseRequestBody(req);
            const targetId = body.id || (req.query && req.query.id);
            const users = await loadUsersStore();
            const targetUser = users.find(u => u.id === targetId);

            if (!targetUser) {
                return res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
            }
            if (targetUser.id === authUser.id) {
                return res.status(400).json({ error: 'Tidak dapat menghapus akun yang sedang aktif Anda gunakan.' });
            }
            if (targetUser.role === 'SUPER_ADMIN' && users.filter(u => u.role === 'SUPER_ADMIN').length <= 1) {
                return res.status(400).json({ error: 'Tidak dapat menghapus satu-satunya akun SUPER ADMIN.' });
            }

            const updated = users.filter(u => u.id !== targetId);
            await saveUsersStore(updated);
            return res.status(200).json({ success: true });
        }

        // POST /api/users — Buat akun baru
        if (req.method === 'POST') {
            const { username, password, name, role } = parseRequestBody(req);
            const cleanUser = String(username || '').trim().toLowerCase();
            const cleanPass = String(password || '').trim();
            const cleanName = String(name || '').trim() || cleanUser;
            const cleanRole = String(role || 'USER').toUpperCase();

            if (!cleanUser || cleanUser.length < 3) {
                return res.status(400).json({ error: 'Username minimal 3 karakter.' });
            }
            if (!cleanPass || cleanPass.length < 4) {
                return res.status(400).json({ error: 'Password minimal 4 karakter.' });
            }
            if (!['SUPER_ADMIN', 'ADMIN', 'USER'].includes(cleanRole)) {
                return res.status(400).json({ error: 'Role harus SUPER_ADMIN, ADMIN, atau USER.' });
            }

            const users = await loadUsersStore();
            if (users.some(u => (u.username || '').toLowerCase() === cleanUser)) {
                return res.status(400).json({ error: `Username "${cleanUser}" sudah digunakan.` });
            }

            const newUser = {
                id: 'usr_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                username: cleanUser,
                password: sha256Hex(cleanPass),
                name: cleanName,
                role: cleanRole,
                avatar: cleanRole === 'SUPER_ADMIN' ? 'fa-user-shield' : (cleanRole === 'ADMIN' ? 'fa-user-gear' : 'fa-hard-hat'),
                createdAt: new Date().toISOString()
            };

            users.push(newUser);
            await saveUsersStore(users);
            return res.status(201).json({ success: true, user: sanitizeUserPublic(newUser) });
        }

        return res.status(405).json({ error: 'Method Not Allowed' });
    } catch (err) {
        console.error('[api/users] Error:', err);
        return res.status(500).json({ error: 'Gagal memproses data pengguna.', details: err.message });
    }
};
