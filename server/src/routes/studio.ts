
import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../auth.js';
import { pool, withTransaction } from '../db.js';
import { decodeCursor, encodeCursor, offsetFrom, offsetPage, parseLimit } from '../lib/cursor.js';
import { badRequest, notFound } from '../lib/errors.js';
import { PERSON_SELECT, toPerson, type PersonRow } from '../lib/people.js';
import { baseUrl } from '../lib/urls.js';
import { findUserId, requireVisibleVideo } from '../lib/video-access.js';
import { queryVideos } from '../lib/videos.js';
import { parseId } from './videos.js';

type PageQuery = { Querystring: { cursor?: string; limit?: string; q?: string } };
type Id = { Params: { id: string } };

export const studioRoutes: FastifyPluginAsync = async (app) => {
  app.get<PageQuery>('/me/history', async (req) => {
    const user = requireUser(req);
    const limit = parseLimit(req.query.limit, 24, 60);
    const cursor = decodeCursor<{ id: number }>(req.query.cursor);
    const before = Number.isSafeInteger(cursor?.id) && cursor!.id > 0 ? cursor!.id : null;
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100).toLowerCase() : '';
    const result = await queryVideos(pool, user, `
      JOIN (SELECT DISTINCT ON (video_id) video_id, id FROM views
            WHERE user_id = $1 ORDER BY video_id, id DESC) h ON h.video_id = v.id
      WHERE ($2::bigint IS NULL OR h.id < $2)
        AND ($3 = '' OR strpos(lower(v.caption), $3) > 0 OR strpos(lower(u.handle), $3) > 0)
      ORDER BY h.id DESC LIMIT $4`, [before, q.replace(/^@/, ''), limit + 1], baseUrl(req));
    const items = result.slice(0, limit);
    if (result.length <= limit) return { items, nextCursor: null };
    const { rows } = await pool.query<{ id: number }>(
      'SELECT id FROM views WHERE user_id = $1 AND video_id = $2 ORDER BY id DESC LIMIT 1',
      [user, items[items.length - 1].id],
    );
    return { items, nextCursor: rows[0] ? encodeCursor({ id: rows[0].id }) : null };
  });

  app.get('/me/analytics', async (req) => {
    const user = requireUser(req);
    const { rows } = await pool.query<{ day: string; views: number; watched: number; completed: number }>(`
      WITH daily AS (
        SELECT (w.created_at AT TIME ZONE 'UTC')::date AS day, count(*) AS views,
               sum(w.watched_ms)::bigint AS watched, count(*) FILTER (WHERE w.completed) AS completed
        FROM views w JOIN videos v ON v.id = w.video_id
        WHERE v.author_id = $1 AND NOT v.is_draft
          AND w.created_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') - interval '29 days') AT TIME ZONE 'UTC'
        GROUP BY 1
      )
      SELECT to_char(days.day, 'YYYY-MM-DD') AS day, coalesce(d.views, 0) AS views,
             coalesce(d.watched, 0) AS watched, coalesce(d.completed, 0) AS completed
      FROM generate_series(date_trunc('day', now() AT TIME ZONE 'UTC') - interval '29 days',
                           date_trunc('day', now() AT TIME ZONE 'UTC'), interval '1 day') days(day)
      LEFT JOIN daily d ON d.day = days.day::date ORDER BY days.day
    `, [user]);
    const total = rows.reduce((a, d) => ({
      views: a.views + d.views, watched: a.watched + d.watched, completed: a.completed + d.completed,
    }), { views: 0, watched: 0, completed: 0 });
    return {
      views: total.views,
      averageWatchMs: total.views ? Math.round(total.watched / total.views) : 0,
      completionRate: total.views ? total.completed / total.views : 0,
      days: rows.map(({ day, views }) => ({ day, views })),
    };
  });

  app.get<PageQuery>('/stories', async (req) => {
    const limit = parseLimit(req.query.limit, 24, 60);
    const offset = offsetFrom(req.query.cursor);
    const rows = await queryVideos(pool, req.userId,
      "WHERE v.kind = 'story' ORDER BY v.created_at DESC, v.id DESC LIMIT $2 OFFSET $3",
      [limit + 1, offset], baseUrl(req));
    return offsetPage(rows, offset, limit);
  });

  app.get<PageQuery>('/me/close-friends', async (req) => {
    const user = requireUser(req);
    const limit = parseLimit(req.query.limit, 30, 60);
    const offset = offsetFrom(req.query.cursor);
    const { rows } = await pool.query<PersonRow>(
      PERSON_SELECT + ' JOIN close_friends cf ON cf.friend_id = u.id AND cf.owner_id = $1 ORDER BY u.handle LIMIT $2 OFFSET $3',
      [user, limit + 1, offset],
    );
    const page = offsetPage(rows, offset, limit);
    return { ...page, items: page.items.map((row) => toPerson(row, baseUrl(req))) };
  });

  for (const method of ['PUT', 'DELETE'] as const) {
    app.route<{ Params: { handle: string } }>({
      method, url: '/me/close-friends/:handle',
      async handler(req) {
        const user = requireUser(req);
        const friend = await findUserId(pool, req.params.handle);
        if (user === friend) throw badRequest('Нельзя добавить себя');
        if (method === 'PUT') {
          await pool.query('INSERT INTO close_friends (owner_id, friend_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [user, friend]);
        } else {
          await pool.query('DELETE FROM close_friends WHERE owner_id = $1 AND friend_id = $2', [user, friend]);
        }
        return { added: method === 'PUT' };
      },
    });
  }

  app.put<Id & { Body: { slot?: number } }>('/videos/:id/poll', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    const slot = req.body?.slot;
    if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > 4) throw badRequest('Выберите вариант ответа');
    await requireVisibleVideo(pool, id, user);
    const result = await pool.query(`
      INSERT INTO poll_votes (video_id, voter_id, slot)
      SELECT video_id, $2, slot FROM poll_options WHERE video_id = $1 AND slot = $3
      ON CONFLICT (video_id, voter_id) DO UPDATE SET slot = excluded.slot`, [id, user, slot]);
    if (!result.rowCount) throw notFound('Опрос или вариант не найден');
    const [video] = await queryVideos(pool, user, 'WHERE v.id = $2', [id], baseUrl(req));
    if (!video) throw notFound();
    return { poll: video.poll };
  });

  app.patch<Id & { Body: { allowDuets?: boolean; allowBranches?: boolean } }>('/videos/:id/options', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    const duets = req.body?.allowDuets;
    const branches = req.body?.allowBranches;
    if ((duets !== undefined && typeof duets !== 'boolean') ||
        (branches !== undefined && typeof branches !== 'boolean') || (duets === undefined && branches === undefined)) {
      throw badRequest('Укажите разрешения для видео');
    }
    const { rows } = await pool.query<{ allow_duets: boolean; allow_branches: boolean }>(`
      UPDATE videos SET allow_duets = coalesce($3, allow_duets), allow_branches = coalesce($4, allow_branches)
      WHERE id = $1 AND author_id = $2 AND video_visible(videos, NULL) AND kind = 'video' AND media_type = 'video'
      RETURNING allow_duets, allow_branches`, [id, user, duets ?? null, branches ?? null]);
    if (!rows[0]) throw notFound('Видео не найдено');
    return { allowDuets: rows[0].allow_duets, allowBranches: rows[0].allow_branches };
  });

  app.get<Id>('/videos/:id/loop', async (req) => {
    const id = parseId(req.params.id);
    await requireVisibleVideo(pool, id, req.userId);
    const { rows } = await pool.query<{
      id: number; parentId: number | null; label: string | null; depth: number; handle: string; caption: string;
    }>(`
      WITH RECURSIVE ancestors(id) AS (
        SELECT $2::bigint UNION ALL
        SELECT b.parent_id FROM ancestors a JOIN loop_branches b ON b.child_id = a.id
        JOIN visible_videos($1) p ON p.id = b.parent_id
      ), tree(id, parent_id, label, depth) AS (
        SELECT min(id), NULL::bigint, NULL::text, 0 FROM ancestors UNION ALL
        SELECT b.child_id, b.parent_id, b.label, t.depth + 1 FROM tree t
        JOIN loop_branches b ON b.parent_id = t.id JOIN visible_videos($1) v ON v.id = b.child_id
      )
      SELECT t.id, t.parent_id AS "parentId", t.label, t.depth, u.handle, v.caption
      FROM tree t JOIN videos v ON v.id = t.id JOIN users u ON u.id = v.author_id
      ORDER BY t.depth, t.id
    `, [req.userId, id]);
    return { rootId: rows[0]?.id ?? id, items: rows };
  });

  app.get<PageQuery>('/me/collaborations', async (req) => {
    const user = requireUser(req);
    const limit = parseLimit(req.query.limit, 20, 50);
    const offset = offsetFrom(req.query.cursor);
    const rows = await queryVideos(pool, user, `
      JOIN video_collaborators co ON co.video_id = v.id
      WHERE co.user_id = $1 AND co.accepted_at IS NULL ORDER BY v.id DESC LIMIT $2 OFFSET $3
    `, [limit + 1, offset], baseUrl(req));
    return offsetPage(rows, offset, limit);
  });

  for (const method of ['PUT', 'DELETE'] as const) {
    app.route<Id>({
      method, url: '/videos/:id/collaborator',
      async handler(req) {
        const user = requireUser(req);
        const id = parseId(req.params.id);
        await requireVisibleVideo(pool, id, user);
        const result = method === 'PUT'
          ? await pool.query('UPDATE video_collaborators SET accepted_at = coalesce(accepted_at, now()) WHERE video_id = $1 AND user_id = $2', [id, user])
          : await pool.query('DELETE FROM video_collaborators WHERE video_id = $1 AND user_id = $2', [id, user]);
        if (!result.rowCount) throw notFound('Приглашение не найдено');
        return { accepted: method === 'PUT' };
      },
    });
  }

  app.post<Id & { Body: { caption?: string } }>('/videos/:id/quote', async (req, reply) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    const caption = typeof req.body?.caption === 'string' ? req.body.caption.trim() : '';
    if (!caption || caption.length > 300) throw badRequest('Добавьте комментарий от 1 до 300 символов');
    const quoteId = await withTransaction(async (db) => {
      const original = await requireVisibleVideo(db, id, null);
      if (original.kind !== 'video') throw badRequest('Выберите открытую публикацию');
      if (original.author_id === user) throw badRequest('Выберите видео другого автора');
      const { rows } = await db.query<{ id: number }>(`
        INSERT INTO videos (author_id, caption, sound_name, media_path, thumbnail_path, duration_ms, width, height, media_type, duet_source_id, quoted_video_id)
        SELECT $1, $2, sound_name, media_path, thumbnail_path, duration_ms, width, height, media_type, duet_source_id, id
        FROM videos WHERE id = $3 RETURNING id`, [user, caption, id]);
      await db.query('INSERT INTO shares (user_id, video_id) VALUES ($1, $2)', [user, id]);
      return rows[0].id;
    });
    const [video] = await queryVideos(pool, user, 'WHERE v.id = $2', [quoteId], baseUrl(req));
    return reply.status(201).send(video);
  });
};
