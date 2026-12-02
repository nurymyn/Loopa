
import type { FastifyPluginAsync } from 'fastify';
import { pool } from '../db.js';
import { mediaViewer, privateMediaDir } from '../lib/private-media.js';
import { notFound } from '../lib/errors.js';
import { parseId } from './videos.js';

export const videoMediaRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { id: string; name: string }; Querystring: { uid?: string; exp?: string; sig?: string } }>(
    '/media/videos/:id/:name',
    async (req, reply) => {
      const id = parseId(req.params.id);
      const { name } = req.params;
      if (!/^[0-9a-f-]{36}\.(mp4|mov|m4v|webm|jpg|jpeg|png|webp)$/.test(name)) throw notFound();
      const viewer = req.userId ?? mediaViewer('videos', id, name, req.query);
      const { rowCount } = await pool.query(
        'SELECT 1 FROM videos v WHERE id = $1 AND $2 IN (media_path, thumbnail_path) AND (author_id = $3 OR video_visible(v, $3))',
        [id, 'private/' + name, viewer],
      );
      if (!rowCount) throw notFound();
      return reply.header('Cache-Control', 'private, no-store').sendFile(name, privateMediaDir, { cacheControl: false });
    },
  );
};
