const {
    DEFAULT_USERS,
    sha256Hex,
    verifyPasswordHash,
    sanitizeUserPublic,
    signSessionToken,
    getAuthenticatedSessionUser,
    setSessionCookie,
    applyCors,
    parseRequestBody,
    readGistJson,
    writeGistFiles
} = require('./_lib/security');

function resolveAction(req) {
    if (req.query && req.query.action) return String(req.query.action).toLowerCase();
    const urlPath = (req.url || '').split('?')[0].toLowerCase();
    if (urlPath.endsWith('/login')) return 'login';
    if (urlPath.endsWith('/logout')) return 'logout';
    if (urlPath.endsWith('/me')) return 'me';
    return '';
}

module.exports = async (req, res) => {
    applyCors(req, res, 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.status(200).end();

    const action = resolveAction(req);

    // GET /api/auth/me
    if (req.method === 'GET' && (action === 'me' || action === '')) {
        try {
            const authUser = getAuthenticatedSessionUser(req);
            if (!authUser) {
                return res.status(200).json({ authenticated: false, role: 'GUEST' });
            }
            return res.status(200).json({
                authenticated: true,
                user: sanitizeUserPublic(authUser)
            });
        } catch (err) {
            return res.status(500).json({ authenticated: false, error: err.message });
        }
    }

    // POST /api/auth/logout
    if (req.method === 'POST' && action === 'logout') {
        setSessionCookie(res, req, '', 0);
        return res.status(200).json({ success: true, message: 'Berhasil keluar.' });
    }

    // POST /api/auth/login
    if (req.method === 'POST' && action === 'login') {
        try {
            const { username, password } = parseRequestBody(req);
            const cleanUsername = String(username || '').trim().toLowerCase();
            const cleanPassword = String(password || '');

            if (!cleanUsername || !cleanPassword) {
                return res.status(400).json({ success: false, error: 'Username dan password wajib diisi.' });
            }

            let users = await readGistJson('fo_users_data.json', null);
            if (!Array.isArray(users) || users.length === 0) {
                users = DEFAULT_USERS.map(u => ({ ...u }));
            }

            const matchedUser = users.find(u => u.username && u.username.toLowerCase().trim() === cleanUsername);
            if (!matchedUser) {
                return res.status(401).json({ success: false, error: 'Username atau password tidak sesuai.' });
            }

            const verifyRes = verifyPasswordHash(cleanPassword, matchedUser.password);
            if (!verifyRes || !verifyRes.matched) {
                return res.status(401).json({ success: false, error: 'Username atau password tidak sesuai.' });
            }

            // Upgrade plaintext legacy password ke SHA-256 hash di Gist jika perlu
            if (verifyRes.needsUpgrade) {
                matchedUser.password = sha256Hex(cleanPassword);
                await writeGistFiles({
                    'fo_users_data.json': { content: JSON.stringify(users, null, 2) }
                }).catch(() => {});
            }

            const token = signSessionToken(matchedUser);
            setSessionCookie(res, req, token);

            return res.status(200).json({
                success: true,
                token,
                user: sanitizeUserPublic(matchedUser)
            });
        } catch (err) {
            console.error('[api/auth/login] Error:', err);
            return res.status(500).json({ success: false, error: 'Gagal memproses login server.', details: err.message });
        }
    }

    return res.status(405).json({ error: 'Method Not Allowed' });
};
