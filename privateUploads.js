const path = require('node:path');
const { realpath, stat } = require('node:fs/promises');

const uploadDirectory = path.resolve(process.env.UPLOADS_DIR || path.join(__dirname, 'uploads'));

async function findUpload(storedPath) {
    if (typeof storedPath !== 'string') return null;
    const match = storedPath.match(/^uploads\/([a-z0-9_-]+\.(?:jpe?g|png))$/i);
    if (!match) return null;
    try {
        const root = await realpath(uploadDirectory);
        const file = await realpath(path.join(root, match[1]));
        if (path.dirname(file) !== root || !(await stat(file)).isFile()) return null;
        return file;
    } catch (error) {
        if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) return null;
        throw error;
    }
}

async function sendUpload(res, storedPath) {
    const file = await findUpload(storedPath);
    if (!file) return res.status(404).json({ message: 'Photo not found.' });
    res.sendFile(file, {
        headers: { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' }
    });
}

module.exports = { uploadDirectory, findUpload, sendUpload };
