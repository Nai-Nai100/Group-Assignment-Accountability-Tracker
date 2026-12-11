const express = require('express');

// The file storage from TMP-09 (Issue #17, OQ-05: GridFS, no storage keys), shared by course documents,
// evidence (#24) and shared files (#27). Bytes come in through Express's own raw parser (no upload library) and
// go out only through the API, as downloads.

// File name from the X-File-Name header (URI-encoded by the client), without any folder path or control
// characters, at most 200 characters; null if missing or invalid.
function fileName(req) {
  try {
    const name = decodeURIComponent(req.get('X-File-Name') || '')
      .split(/[\\/]/)
      .pop()
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim();
    return name && name.length <= 200 ? name : null;
  } catch {
    return null;
  }
}

// Reads any request body as raw bytes into req.body, up to `limit` bytes. Resolves 'too large' past the limit.
// Call it only after the access checks, so nobody else can make the server read a large body.
function readBody(req, res, limit) {
  const parse = express.raw({ type: () => true, limit });
  return new Promise((resolve, reject) => {
    parse(req, res, (err) => {
      if (err && err.type === 'entity.too.large') return resolve('too large');
      return err ? reject(err) : resolve();
    });
  });
}

// Writes the bytes to a GridFS bucket and resolves with the new file's id.
function store(bucket, buffer, name, metadata) {
  return new Promise((resolve, reject) => {
    const upload = bucket.openUploadStream(name, { metadata });
    upload.once('finish', () => resolve(upload.id));
    upload.once('error', reject);
    upload.end(buffer);
  });
}

// Streams a stored file as a download (never shown inline), private and uncached.
function sendFile(res, next, bucket, { fileId, name, size, contentType = 'application/octet-stream' }) {
  res.set({
    'Content-Type': contentType,
    'Content-Length': String(size),
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  bucket
    .openDownloadStream(fileId)
    .on('error', (err) => (res.headersSent ? res.destroy(err) : next(err))) // mid-stream: cut the download off
    .pipe(res);
}

module.exports = { fileName, readBody, store, sendFile };
