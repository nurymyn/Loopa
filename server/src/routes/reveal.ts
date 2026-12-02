
import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../auth.js';
import { pool, withTransaction } from '../db.js';
import { badRequest, HttpError, notFound } from '../lib/errors.js';
import { offsetFrom, offsetPage, parseLimit } from '../lib/cursor.js';
import { findUserId } from '../lib/video-access.js';
import { parseId } from './videos.js';

interface PairRow {
  id: number;
  topic: string;
  creator_id: number;
  partner_id: number;
  creator_video_id: number | null;
  partner_video_id: number | null;
  creator_confirmed: boolean;
  partner_confirmed: boolean;
  revealed_at: Date | null;
  other_handle: string;
}

function toDto(row: PairRow, user: number) {
  const own = row.creator_id === user;
  return {
    id: row.id,
    topic: row.topic,
    otherHandle: row.other_handle,
    submitted: (own ? row.creator_video_id : row.partner_video_id) !== null,
    ownVideoId: own ? row.creator_video_id : row.partner_video_id,
    partnerSubmitted: (own ? row.partner_video_id : row.creator_video_id) !== null,
    confirmed: own ? row.creator_confirmed : row.partner_confirmed,
    revealedVideoId: row.revealed_at ? row.creator_video_id : null,
  };
}

const SELECT = `
  SELECT r.*, u.handle AS other_handle FROM reveal_pairs r
  JOIN users u ON u.id = CASE WHEN r.creator_id = $1 THEN r.partner_id ELSE r.creator_id END
  WHERE $1 IN (r.creator_id, r.partner_id)`;

export const revealRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Querystring: { cursor?: string; limit?: string } }>('/me/reveal-pairs', async (req) => {
    const user = requireUser(req);
    const limit = parseLimit(req.query.limit, 20, 50);
    const offset = offsetFrom(req.query.cursor);
    const { rows } = await pool.query<PairRow>(SELECT + ' ORDER BY r.id DESC LIMIT $2 OFFSET $3', [user, limit + 1, offset]);
    return offsetPage(rows.map((row) => toDto(row, user)), offset, limit);
  });

  app.post<{ Body: { handle?: string; topic?: string } }>('/me/reveal-pairs', async (req, reply) => {
    const creator = requireUser(req);
    const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim() : '';
    const handle = typeof req.body?.handle === 'string' ? req.body.handle : '';
    if (!topic || topic.length > 120) throw badRequest('Введите тему от 1 до 120 символов');
    const partner = await findUserId(pool, handle);
    if (partner === creator) throw badRequest('Пригласите другого автора');
    const { rows } = await pool.query<{ id: number }>(
      'INSERT INTO reveal_pairs (topic, creator_id, partner_id) VALUES ($1, $2, $3) RETURNING id',
      [topic, creator, partner],
    );
    const pair = await pool.query<PairRow>(SELECT + ' AND r.id = $2', [creator, rows[0].id]);
    return reply.status(201).send(toDto(pair.rows[0], creator));
  });

  app.put<{ Params: { id: string } }>('/me/reveal-pairs/:id/confirm', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    return withTransaction(async (db) => {
      const { rows } = await db.query<PairRow>(SELECT + ' AND r.id = $2 FOR UPDATE OF r', [user, id]);
      const pair = rows[0];
      if (!pair) throw notFound();
      if (pair.revealed_at) return toDto(pair, user);
      const creator = pair.creator_id === user;
      if (!(creator ? pair.creator_video_id : pair.partner_video_id)) throw new HttpError(409, 'Сначала отправьте свой ролик');
      pair.creator_confirmed ||= creator;
      pair.partner_confirmed ||= !creator;

      if (pair.creator_confirmed && pair.partner_confirmed && pair.creator_video_id && pair.partner_video_id) {
        await db.query(`
          UPDATE videos SET is_draft = false, created_at = now(), caption = CASE WHEN id = $1 AND caption = '' THEN $3 ELSE caption END
          WHERE id IN ($1, $2)`, [pair.creator_video_id, pair.partner_video_id, pair.topic]);
        await db.query('UPDATE videos SET paired_video_id = $2 WHERE id = $1', [pair.creator_video_id, pair.partner_video_id]);
        await db.query('INSERT INTO video_collaborators (video_id, user_id, accepted_at) VALUES ($1, $2, now())',
          [pair.creator_video_id, pair.partner_id]);
        pair.revealed_at = new Date();
      }
      await db.query('UPDATE reveal_pairs SET creator_confirmed = $2, partner_confirmed = $3, revealed_at = $4 WHERE id = $1',
        [id, pair.creator_confirmed, pair.partner_confirmed, pair.revealed_at]);
      return toDto(pair, user);
    });
  });
};
