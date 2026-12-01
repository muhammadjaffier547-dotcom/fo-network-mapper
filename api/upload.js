/**
 * Vercel Serverless Function - Photo Upload to GitHub Repo
 * Menyimpan foto dokumentasi langsung ke folder /uploads/photos/ di GitHub Repo
 * Token & otentikasi murni dari server Environment Variables & sesi login terverifikasi.
 */

const https = require('https');
const {
    getGistToken,
    getAuthenticatedSessionUser,
    isServiceAppAuthorized,
    applyCors,
    parseRequestBody
} = require('./_lib/security');

const REPO_OWNER = 'muhammadjaffier547-dotcom';
const REPO_NAME = 'fo-network-mapper';
const UPLOAD_PATH = 'uploads/photos';
const RAW_BASE_URL = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/main/${UPLOAD_PATH}`;

function uploadToGitHub(filename, base64Content, commitMessage) {
    const githubToken = getGistToken();
    return new Promise((resolve, reject) => {
        const body = JSON.stringify({
            message: commitMessage || `foto: Upload dokumentasi ${filename}`,
            content: base64Content
        });

        const req = https.request({
            hostname: 'api.github.com',
            path: `/repos/${REPO_OWNER}/${REPO_NAME}/contents/${UPLOAD_PATH}/${filename}`,
            method: 'PUT',
            headers: {
                'User-Agent': 'FO-Network-Mapper-Upload',
                'Authorization': `token ${githubToken}`,
                'Accept': 'application/vnd.github.v3+json',
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body)
            }
        }, (res) => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => {
                if (res.statusCode === 201) {
                    try {
                        const json = JSON.parse(data);
                        resolve({
                            success: true,
                            url: `${RAW_BASE_URL}/${filename}`,
                            htmlUrl: json.content.html_url,
                            sha: json.content.sha
                        });
                    } catch (e) {
                        reject(new Error('Failed to parse GitHub response'));
                    }
                } else if (res.statusCode === 422) {
                    resolve({
                        success: true,
                        url: `${RAW_BASE_URL}/${filename}`,
                        alreadyExists: true
                    });
                } else {
                    reject(new Error(`GitHub API error ${res.statusCode}: ${data}`));
                }
            });
        });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

function deleteFromGitHub(filename, sha) {
    const githubToken = getGistToken();
    return new Promise((resolve, reject) => {
        const body = JSON.stringify({
            message: `foto: Hapus foto dokumentasi ${filename}`,
            sha: sha
        });

        const req = https.request({
            hostname: 'api.github.com',
            path: `/repos/${REPO_OWNER}/${REPO_NAME}/contents/${UPLOAD_PATH}/${filename}`,
            method: 'DELETE',
            headers: {
                'User-Agent': 'FO-Network-Mapper-Upload',
                'Authorization': `token ${githubToken}`,
                'Accept': 'application/vnd.github.v3+json',
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body)
            }
        }, (res) => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => {
                if (res.statusCode === 200) {
                    resolve({ success: true });
                } else {
                    reject(new Error(`GitHub DELETE error ${res.statusCode}: ${data}`));
                }
            });
        });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

module.exports = async (req, res) => {
    applyCors(req, res, 'GET, POST, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    const authUser = getAuthenticatedSessionUser(req);
    const serviceAuthorized = isServiceAppAuthorized(req);
    const canWrite = authUser && (authUser.role === 'SUPER_ADMIN' || authUser.role === 'ADMIN');

    // POST /api/upload — Upload satu foto baru (Admin / Super Admin)
    if (req.method === 'POST') {
        if (!canWrite && !serviceAuthorized) {
            const status = authUser ? 403 : 401;
            return res.status(status).json({ error: 'Akses Ditolak: Login sebagai Admin/Super Admin diperlukan untuk upload foto.' });
        }

        try {
            const body = parseRequestBody(req);
            const { image, filename, nodeId } = body;

            if (!image) {
                return res.status(400).json({ error: 'Field "image" (base64) wajib diisi.' });
            }

            let base64Data = image;
            if (image.includes(',')) {
                base64Data = image.split(',')[1];
            }

            if (base64Data.length > 7 * 1024 * 1024) {
                return res.status(413).json({ error: 'Ukuran foto melebihi batas maksimal 5 MB.' });
            }

            let ext = 'jpg';
            if (image.startsWith('data:image/png')) ext = 'png';
            else if (image.startsWith('data:image/webp')) ext = 'webp';
            else if (image.startsWith('data:image/jpeg') || image.startsWith('data:image/jpg')) ext = 'jpg';
            else {
                return res.status(400).json({ error: 'Format file tidak didukung. Hanya gambar (JPG, PNG, WebP) yang diizinkan.' });
            }

            const ts = Date.now();
            const rnd = Math.random().toString(36).slice(2, 8);
            const safeNodeId = String(nodeId || 'foto').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 20);
            const safeCustomName = filename ? String(filename).replace(/[^a-zA-Z0-9._-]/g, '_') : '';
            const fname = safeCustomName || `foto_${safeNodeId}_${ts}_${rnd}.${ext}`;

            const result = await uploadToGitHub(fname, base64Data, `foto: Upload ${fname}`);

            return res.status(200).json({
                success: true,
                url: result.url,
                filename: fname,
                alreadyExists: result.alreadyExists || false
            });
        } catch (err) {
            console.error('Upload error:', err);
            return res.status(500).json({ error: 'Gagal upload foto ke GitHub', details: err.message });
        }
    }

    // DELETE /api/upload — Hapus satu foto (hanya Super Admin)
    if (req.method === 'DELETE') {
        if (!(authUser && authUser.role === 'SUPER_ADMIN') && !serviceAuthorized) {
            return res.status(403).json({ error: 'Akses Ditolak: Hanya Super Admin yang berwenang menghapus file.' });
        }
        try {
            const body = parseRequestBody(req);
            const { filename, sha } = body;
            if (!filename || !sha) {
                return res.status(400).json({ error: 'Field "filename" dan "sha" wajib diisi.' });
            }

            const safeFilename = String(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
            await deleteFromGitHub(safeFilename, sha);
            return res.status(200).json({ success: true, deleted: safeFilename });
        } catch (err) {
            return res.status(500).json({ error: 'Gagal hapus foto', details: err.message });
        }
    }

    // GET /api/upload — Cek status endpoint
    if (req.method === 'GET') {
        return res.status(200).json({
            status: 'ok',
            storage: 'GitHub Repo (1–5 GB)',
            uploadPath: `/${UPLOAD_PATH}`,
            rawBaseUrl: RAW_BASE_URL
        });
    }

    return res.status(405).json({ error: 'Method Not Allowed' });
};
