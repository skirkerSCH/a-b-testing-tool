// Image upload parsing, storage (in Postgres), and serving.
import crypto from 'node:crypto';
import express from 'express';
import { q } from './db.js';
import { HttpError, getTeacher, getStudentToken } from './auth.js';

const MAX_BYTES = 12 * 1024 * 1024;

/** Accept a raw image body (the browser resizes and sends a JPEG blob). */
export const imageBody = express.raw({
  type: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
  limit: MAX_BYTES,
});

function sniffMime(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.slice(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  return null;
}

export function readImageUpload(req) {
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new HttpError(400, 'No image received. Try choosing the file again.');
  }
  const mime = sniffMime(buf);
  if (!mime) throw new HttpError(400, 'That file is not a supported image (use JPG, PNG, WebP, or GIF).');
  const width = Number(req.query.w);
  const height = Number(req.query.h);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 20000 || height > 20000) {
    throw new HttpError(400, 'Missing image dimensions.');
  }
  return { buf, mime, width, height };
}

export async function saveAd({ teamId, slot, img, uploadedBy = null }) {
  await q(
    `insert into ads (id, team_id, slot, mime, width, height, bytes, data, uploaded_by, uploaded_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     on conflict (team_id, slot) do update
        set id = excluded.id, mime = excluded.mime, width = excluded.width, height = excluded.height,
            bytes = excluded.bytes, data = excluded.data, uploaded_by = excluded.uploaded_by, uploaded_at = now()`,
    [crypto.randomUUID(), teamId, slot, img.mime, img.width, img.height, img.buf.length, img.buf, uploadedBy]
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const imageRouter = express.Router();

// Serve an ad image to the teacher or to a student in the same class.
imageRouter.get('/ads/:id/image', async (req, res) => {
  const id = String(req.params.id);
  if (!UUID_RE.test(id)) throw new HttpError(404, 'Not found.');
  const { rows } = await q(
    `select a.mime, a.data, t.class_id from ads a join teams t on t.id = a.team_id where a.id = $1`,
    [id]
  );
  const ad = rows[0];
  if (!ad) throw new HttpError(404, 'Not found.');
  const student = getStudentToken(req);
  if (!getTeacher(req) && !(student && student.cid === ad.class_id)) throw new HttpError(401, 'Not allowed.');
  // A replaced ad gets a brand-new id, so each URL's bytes never change.
  res.set('Content-Type', ad.mime);
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.end(Buffer.from(ad.data));
});
