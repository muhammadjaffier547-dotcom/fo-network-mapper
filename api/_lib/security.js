const https = require('https');
const crypto = require('crypto');

const GIST_ID = '80d7fe9d65a6e2b114c38475bd746b37';
const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString('hex');

const DEFAULT_USERS = [
    {
        id: 'usr_superadmin_01',
        username: 'jaffier',
        password: '177881096f5b61de4a1693796b79fc74223c22f3a1e5194af7383baeae25bd30',
        name: 'Jaffier (Super Admin)',
        role: 'SUPER_ADMIN',
        avatar: 'fa-user-shield',
        createdAt: '2026-01-01T00:00:00.000Z'
    },
    {
        id: 'usr_admin_01',
        username: 'admin',
        password: '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
        name: 'Admin Jaringan',
        role: 'ADMIN',
        avatar: 'fa-user-gear',
        createdAt: '2026-01-01T00:00:00.000Z'
    },
    {
        id: 'usr_teknisi_01',
        username: 'teknisi',
        password: '89f4c09f0710cd9ccbb2dbf74df4f22c931902a9127965b5b6afd74937bf957d',
        name: 'Teknisi Lapangan',
        role: 'USER',
        avatar: 'fa-hard-hat',
        createdAt: '2026-01-01T00:00:00.000Z'
    }
];

function getGistToken() {
    const token = process.env.GIST_TOKEN;
    if (!token) {
        throw new Error('GIST_TOKEN belum dikonfigurasi pada Environment Variables server.');
    }
    return token;
}

function getAuthSecret() {
    if (process.env.FO_AUTH_SECRET) return process.env.FO_AUTH_SECRET;
    if (process.env.VERCEL || process.env.NODE_ENV === 'production') {
        throw new Error('FO_AUTH_SECRET belum dikonfigurasi pada Environment Variables Vercel.');
    }
    return EPHEMERAL_DEV_SECRET;
}

function getAppSecret() {
    return process.env.FO_APP_SECRET || '';
}

function sha256Hex(value) {
    return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function timingSafeEqualStr(a, b) {
    const bufA = Buffer.from(String(a || ''), 'utf8');
    const bufB = Buffer.from(String(b || ''), 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function verifyPasswordHash(plainOrHashInput, storedPassword) {
    if (!plainOrHashInput || !storedPassword) return false;
    const stored = String(storedPassword);
    const input = String(plainOrHashInput);

    // Stored hash format: 64-char SHA-256 hex
    if (/^[a-f0-9]{64}$/i.test(stored)) {
        if (/^[a-f0-9]{64}$/i.test(input) && timingSafeEqualStr(input.toLowerCase(), stored.toLowerCase())) {
            return { matched: true, needsUpgrade: false };
        }
        const hashedInput = sha256Hex(input);
        if (timingSafeEqualStr(hashedInput, stored.toLowerCase())) {
            return { matched: true, needsUpgrade: false };
        }
        return false;
    }

    // Legacy plaintext stored user -> auto-upgrade flag
    if (timingSafeEqualStr(input, stored)) {
        return { matched: true, needsUpgrade: true };
    }
    return false;
}

function sanitizeUserPublic(u) {
    if (!u) return null;
    const role = u.role || 'USER';
    const defAvatar = role === 'SUPER_ADMIN' ? 'fa-user-shield' : (role === 'ADMIN' ? 'fa-user-gear' : 'fa-hard-hat');
    return {
        id: u.id,
        username: u.username,
        name: u.name || u.username,
        role,
        avatar: u.avatar || defAvatar,
        createdAt: u.createdAt || null
    };
}

function signSessionToken(user, ttlSeconds = 7 * 24 * 60 * 60) {
    const clean = sanitizeUserPublic(user);
    const nowSec = Math.floor(Date.now() / 1000);
    const payload = {
        ...clean,
        iat: nowSec,
        exp: nowSec + ttlSeconds
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', getAuthSecret()).update(payloadB64).digest('base64url');
    return `${payloadB64}.${sig}`;
}

function verifySessionToken(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return null;

    let expectedSig;
    try {
        expectedSig = crypto.createHmac('sha256', getAuthSecret()).update(payloadB64).digest('base64url');
    } catch (e) {
        return null;
    }

    if (!timingSafeEqualStr(sigB64, expectedSig)) return null;

    try {
        const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
        if (!decoded || !decoded.exp || Math.floor(Date.now() / 1000) > decoded.exp) {
            return null;
        }
        return decoded;
    } catch (e) {
        return null;
    }
}

function parseCookies(req) {
    const header = (req.headers && req.headers.cookie) || '';
    const out = {};
    header.split(';').forEach(pair => {
        const idx = pair.indexOf('=');
        if (idx > 0) {
            const k = pair.slice(0, idx).trim();
            const v = pair.slice(idx + 1).trim();
            try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
        }
    });
    return out;
}

function extractSessionToken(req) {
    const authHeader = (req.headers && req.headers.authorization) || '';
    if (authHeader.startsWith('Bearer ')) {
        return authHeader.slice(7).trim();
    }
    if (req.headers && req.headers['x-auth-token']) {
        return String(req.headers['x-auth-token']).trim();
    }
    const cookies = parseCookies(req);
    if (cookies.fo_session) {
        return cookies.fo_session;
    }
    return '';
}

function getAuthenticatedSessionUser(req) {
    const tok = extractSessionToken(req);
    if (!tok) return null;
    return verifySessionToken(tok);
}

function isServiceAppAuthorized(req) {
    const appSecret = getAppSecret();
    if (!appSecret) return false;
    const key = (req.headers && req.headers['x-fo-app-key']) || (req.query && req.query.key) || '';
    return timingSafeEqualStr(String(key), appSecret);
}

function setSessionCookie(res, req, token, maxAgeSeconds = 7 * 24 * 60 * 60) {
    const isHttps = (req.headers && req.headers['x-forwarded-proto'] === 'https') || !!process.env.VERCEL;
    const parts = [
        `fo_session=${encodeURIComponent(token || '')}`,
        'Path=/',
        'HttpOnly',
        'SameSite=Lax',
        `Max-Age=${maxAgeSeconds}`
    ];
    if (isHttps) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
}

function applyCors(req, res, methods = 'GET, POST, OPTIONS') {
    const origin = req.headers && req.headers.origin;
    if (origin && origin !== 'null') {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
    } else {
        res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-auth-token, X-Requested-With, Cache-Control, Pragma, x-fo-app-key');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
}

function parseRequestBody(req) {
    if (req.body === undefined || req.body === null) return {};
    if (typeof req.body === 'string') {
        if (!req.body.trim()) return {};
        return JSON.parse(req.body);
    }
    return req.body;
}

function fetchGist() {
    const token = getGistToken();
    return new Promise((resolve, reject) => {
        const req = https.request({
            hostname: 'api.github.com',
            path: `/gists/${GIST_ID}`,
            method: 'GET',
            headers: {
                'User-Agent': 'FO-Network-Mapper-Vercel',
                'Authorization': `token ${token}`,
                'Accept': 'application/vnd.github.v3+json'
            }
        }, (res) => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
                } else {
                    reject(new Error(`GitHub API error ${res.statusCode}: ${data}`));
                }
            });
        });
        req.on('error', reject);
        req.end();
    });
}

function fetchRawUrl(url) {
    const token = getGistToken();
    return new Promise((resolve, reject) => {
        https.get(url, {
            headers: {
                'User-Agent': 'FO-Network-Mapper-Vercel',
                'Authorization': `token ${token}`
            }
        }, (res) => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => resolve(data));
        }).on('error', reject);
    });
}

async function readGistJson(filename, fallbackValue) {
    const gist = await fetchGist();
    const file = gist.files && gist.files[filename];
    if (!file) return fallbackValue;

    let contentStr = file.content;
    if (file.truncated && file.raw_url) {
        contentStr = await fetchRawUrl(file.raw_url);
    }
    if (!contentStr || !contentStr.trim()) return fallbackValue;
    return JSON.parse(contentStr);
}

function writeGistFiles(filesObj) {
    const token = getGistToken();
    return new Promise((resolve, reject) => {
        const payload = JSON.stringify({
            description: 'FO Network Mapper - Cloud Database',
            files: filesObj
        });
        const req = https.request({
            hostname: 'api.github.com',
            path: `/gists/${GIST_ID}`,
            method: 'PATCH',
            headers: {
                'User-Agent': 'FO-Network-Mapper-Vercel',
                'Authorization': `token ${token}`,
                'Accept': 'application/vnd.github.v3+json',
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload)
            }
        }, (res) => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    try { resolve(JSON.parse(data)); } catch (e) { resolve({ raw: data }); }
                } else {
                    reject(new Error(`GitHub API PATCH error ${res.statusCode}: ${data}`));
                }
            });
        });
        req.on('error', reject);
        req.write(payload);
        req.end();
    });
}

module.exports = {
    GIST_ID,
    DEFAULT_USERS,
    getGistToken,
    getAuthSecret,
    sha256Hex,
    timingSafeEqualStr,
    verifyPasswordHash,
    sanitizeUserPublic,
    signSessionToken,
    verifySessionToken,
    getAuthenticatedSessionUser,
    isServiceAppAuthorized,
    setSessionCookie,
    applyCors,
    parseRequestBody,
    readGistJson,
    writeGistFiles
};
