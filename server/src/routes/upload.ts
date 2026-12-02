
import type { FastifyPluginAsync } from 'fastify';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pool, withTransaction } from '../db.js';
import { config } from '../config.js';
import { requireUser } from '../auth.js';
import { badRequest, HttpError, notFound } from '../lib/errors.js';
import { baseUrl } from '../lib/urls.js';
import { ownedVideos } from '../lib/videos.js';
import { makeThumbnail, probe } from '../lib/media.js';
import { privateMediaDir } from '../lib/private-media.js';
import { editablePublication, parseJsonField, publishSettings, writePublication, type PublishSettings } from '../lib/publications.js';
import { offsetFrom, offsetPage, parseLimit } from '../lib/cursor.js';
import { parseId } from './videos.js';

const videos = new Set(['.mp4', '.mov', '.m4v', '.webm']);
const photos = new Set(['.jpg', '.jpeg', '.png', '.webp']);

async function cleanup(files: (string | null)[]): Promise<void> {
  for (const file of new Set(files)) {
    if (file?.startsWith('private/')) await fs.promises.rm(path.join(privateMediaDir, path.basename(file)), { force: true });
  }
}

async function ownVideo(user: number, id: number, base: string) {
  const [item] = await ownedVideos(pool, user, 'v.id = $2', [id], base);
  if (!item) throw notFound();
  return item;
}

export const uploadRoutes: FastifyPluginAsync = async (app) => {
  app.post('/videos', async (req, reply) => {
    const userId = requireUser(req);
    if (!req.isMultipart()) throw badRequest('Expected multipart/form-data');
    const fields: Record<string, string> = {};
    let mediaPath: string | null = null;
    let previewPath: string | null = null;
    let committed = false;
    let mediaType: 'video' | 'photo' = 'video';

    try {
      for await (const part of req.parts()) {
        if (part.type === 'field') {
          fields[part.fieldname] = String(part.value ?? '');
          continue;
        }
        if (part.fieldname !== 'video' || mediaPath) {
          part.file.resume();
          continue;
        }
        const ext = path.extname(part.filename || '').toLowerCase() || '.mp4';
        if (!videos.has(ext) && !photos.has(ext)) {
          part.file.resume();
          throw badRequest('Допустимые форматы: MP4, MOV, M4V, WEBM, JPEG, PNG, WEBP');
        }
        mediaType = photos.has(ext) ? 'photo' : 'video';
        mediaPath = 'private/' + randomUUID() + ext;
        await pipeline(part.file, fs.createWriteStream(path.join(config.uploadDir, mediaPath)));
        if (part.file.truncated) throw new HttpError(413, 'File is larger than ' + config.maxUploadMb + ' MB');
      }

      if (!mediaPath) throw badRequest('Field "video" with a file is required');
      const options = publishSettings(parseJsonField(fields.options));
      const saveAsDraft = fields.saveAsDraft === 'true';
      const draftId = fields.draftId ? parseId(fields.draftId) : null;
      const input = path.join(config.uploadDir, mediaPath);
      const meta = mediaType === 'photo' ? { durationMs: 0, width: null, height: null } : await probe(input);
      previewPath = mediaType === 'photo' ? mediaPath : mediaPath.replace(/\.[^.]+$/, '.jpg');
      const hasThumbnail = mediaType === 'photo' || await makeThumbnail(input, path.join(config.uploadDir, previewPath));
      if (!hasThumbnail) await cleanup([previewPath]);

      const upload = { mediaPath, mediaType, thumbnailPath: hasThumbnail ? previewPath : null, ...meta };
      const result = await withTransaction((db) => writePublication(db, userId, {
        draftId, settings: options, saveAsDraft, file: upload,
        caption: (fields.caption ?? '').trim().slice(0, 300),
        soundName: (fields.soundName ?? '').trim().slice(0, 100),
        requestedTags: (fields.tags ?? '').split(',').slice(0, 30).map((tag) => tag.trim().toLowerCase()),
      }));
      committed = true;
      await cleanup(result.replaced).catch((err) => req.log.warn(err));
      return reply.status(draftId ? 200 : 201).send(await ownVideo(userId, result.id, baseUrl(req)));
    } finally {
      if (!committed) await cleanup([mediaPath, previewPath]).catch((err) => req.log.warn(err));
    }
  });

  app.get<{ Querystring: { cursor?: string; limit?: string } }>('/me/drafts', async (req) => {
    const user = requireUser(req);
    const limit = parseLimit(req.query.limit, 20, 50);
    const offset = offsetFrom(req.query.cursor);
    const videos = await ownedVideos(pool, user, editablePublication + ' ORDER BY v.id DESC LIMIT $2 OFFSET $3',
      [limit + 1, offset], baseUrl(req));
    return offsetPage(videos, offset, limit);
  });

  app.get<{ Params: { id: string } }>('/me/drafts/:id', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    const { rows } = await pool.query<{ draft_settings: PublishSettings }>(
      'SELECT draft_settings FROM videos v WHERE author_id = $1 AND id = $2 AND ' + editablePublication,
      [user, id],
    );
    if (!rows[0]) throw notFound('Черновик или запланированная публикация не найдены');
    return { video: await ownVideo(user, id, baseUrl(req)), options: publishSettings(rows[0].draft_settings) };
  });

  app.patch<{ Params: { id: string }; Body: { caption?: string; options?: unknown; saveAsDraft?: boolean } }>(
    '/me/drafts/:id', async (req) => {
      const user = requireUser(req);
      const draftId = parseId(req.params.id);
      const caption = typeof req.body?.caption === 'string' ? req.body.caption.trim().slice(0, 300) : '';
      const settings = publishSettings(req.body?.options);
      const saveAsDraft = req.body?.saveAsDraft === true;
      const result = await withTransaction((db) => writePublication(db, user, {
        draftId, caption, settings, saveAsDraft, soundName: '', requestedTags: [],
      }));
      return ownVideo(user, result.id, baseUrl(req));
    },
  );

  app.delete<{ Params: { id: string } }>('/me/drafts/:id', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    const { rows } = await pool.query<{ media_path: string; thumbnail_path: string | null }>(
      'DELETE FROM videos v WHERE author_id = $1 AND id = $2 AND ' + editablePublication + ' RETURNING media_path, thumbnail_path',
      [user, id],
    );
    if (!rows[0]) throw notFound('Черновик или запланированная публикация не найдены');
    await cleanup([rows[0].media_path, rows[0].thumbnail_path]).catch((err) => req.log.warn(err));
    return { deleted: true };
  });
};
