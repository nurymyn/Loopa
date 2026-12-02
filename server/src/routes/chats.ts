
import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../auth.js';
import { pool, withTransaction } from '../db.js';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors.js';
import { decodeCursor, encodeCursor, offsetFrom, offsetPage, parseLimit } from '../lib/cursor.js';
import { baseUrl, mediaUrl } from '../lib/urls.js';
import { mediaViewer, privateMediaDir, resourceMediaUrl } from '../lib/private-media.js';
import { readVoice, transcribe, validVoiceName } from '../lib/voice.js';
import { findUserId, requirePublicVideo } from '../lib/video-access.js';
import { videosByIds } from '../lib/videos.js';
import { parseId } from './videos.js';

type RoomParams = { Params: { id: string } };
type Page = { Querystring: { cursor?: string; limit?: string; q?: string } };

interface Message {
  id: number;
  sender_id: number;
  body: string | null;
  audio_path: string | null;
  transcript: string | null;
  created_at: Date;
}

interface WatchRoom {
  host_id: number;
  video_id: number;
  position_ms: number;
  playing: boolean;
  updated_at: Date;
}

async function conversation(id: number, user: number) {
  const { rows } = await pool.query<{ peer: number }>(`
    SELECT CASE WHEN first_user_id = $2 THEN second_user_id ELSE first_user_id END AS peer
    FROM conversations WHERE id = $1 AND $2 IN (first_user_id, second_user_id)`, [id, user]);
  if (!rows[0]) throw notFound('Чат не найден');
  return rows[0];
}

function messageDto(row: Message, base: string, viewer: number) {
  return {
    id: row.id, senderId: row.sender_id, body: row.body,
    transcript: row.transcript, createdAt: row.created_at.toISOString(),
    audioUrl: resourceMediaUrl(base, row.audio_path, row.id, viewer, 'messages'),
  };
}

async function watchState(id: number, user: number, base: string) {
  const { rows } = await pool.query<WatchRoom>('SELECT * FROM watch_rooms WHERE conversation_id = $1', [id]);
  const state = rows[0];
  if (!state) return { room: null };
  const [video] = await videosByIds(pool, user, [state.video_id], base);
  if (!video) return { room: null };
  return { room: {
    video, hostId: state.host_id, positionMs: state.position_ms, playing: state.playing,
    updatedAt: state.updated_at.toISOString(), serverNow: new Date().toISOString(),
  } };
}

export const chatRoutes: FastifyPluginAsync = async (app) => {
  app.get<Page>('/chats', async (req) => {
    const user = requireUser(req);
    const limit = parseLimit(req.query.limit, 24, 50);
    const offset = offsetFrom(req.query.cursor);
    const { rows } = await pool.query<{
      id: number; peer_id: number; handle: string; display_name: string; avatar_color: string;
      avatar_path: string | null; updated_at: Date; preview: string | null;
    }>(`
      SELECT c.id, p.id AS peer_id, p.handle, p.display_name, p.avatar_color, p.avatar_path, c.updated_at,
             last_message.preview
      FROM conversations c JOIN users p ON p.id = CASE WHEN c.first_user_id = $1 THEN c.second_user_id ELSE c.first_user_id END
      LEFT JOIN LATERAL (
        SELECT coalesce(body, 'Голосовое сообщение') AS preview FROM chat_messages m
        WHERE m.conversation_id = c.id ORDER BY id DESC LIMIT 1
      ) last_message ON true
      WHERE $1 IN (c.first_user_id, c.second_user_id) ORDER BY c.updated_at DESC, c.id DESC LIMIT $2 OFFSET $3
    `, [user, limit + 1, offset]);
    const base = baseUrl(req);
    return offsetPage(rows.map((r) => ({
      id: r.id, updatedAt: r.updated_at.toISOString(), preview: r.preview,
      peer: { id: r.peer_id, handle: r.handle, displayName: r.display_name, avatarColor: r.avatar_color, avatarUrl: mediaUrl(base, r.avatar_path) },
    })), offset, limit);
  });

  app.post<{ Body: { handle?: string } }>('/chats', async (req, reply) => {
    const user = requireUser(req);
    const peer = await findUserId(pool, typeof req.body?.handle === 'string' ? req.body.handle : '');
    if (user === peer) throw badRequest('Укажите другого пользователя');
    const { rows } = await pool.query<{ id: number }>(`
      INSERT INTO conversations (first_user_id, second_user_id) VALUES (least($1::bigint,$2::bigint), greatest($1::bigint,$2::bigint))
      ON CONFLICT (first_user_id, second_user_id) DO UPDATE SET first_user_id = excluded.first_user_id RETURNING id
    `, [user, peer]);
    return reply.status(201).send(rows[0]);
  });

  app.get<RoomParams & Page>('/chats/:id/messages', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    const { peer } = await conversation(id, user);
    const limit = parseLimit(req.query.limit, 30, 80);
    const cursorId = decodeCursor<{ id: number }>(req.query.cursor)?.id;
    const before = typeof cursorId === 'number' && Number.isSafeInteger(cursorId) && cursorId > 0 ? cursorId : null;
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120).toLowerCase() : '';
    const { rows } = await pool.query<Message>(`
      SELECT id, sender_id, body, transcript, audio_path, created_at FROM chat_messages
      WHERE conversation_id = $1 AND ($2::bigint IS NULL OR id < $2)
        AND ($3 = '' OR strpos(lower(coalesce(body, transcript, '')), $3) > 0)
      ORDER BY id DESC LIMIT $4`, [id, before, q, limit + 1]);
    const profile = await pool.query<{ handle: string; display_name: string }>('SELECT handle, display_name FROM users WHERE id = $1', [peer]);
    const page = rows.slice(0, limit);
    return {
      peer: { handle: profile.rows[0].handle, displayName: profile.rows[0].display_name },
      items: page.map((row) => messageDto(row, baseUrl(req), user)),
      nextCursor: rows.length > limit ? encodeCursor({ id: page[page.length - 1].id }) : null,
    };
  });

  app.post<RoomParams & { Body: { body?: string } }>('/chats/:id/messages', async (req, reply) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    await conversation(id, user);
    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    if (!req.isMultipart() && (!body || body.length > 2000)) throw badRequest('Введите от 1 до 2000 символов');
    const voice = req.isMultipart() ? await readVoice(req) : null;
    let committed = false;
    try {
      const row = await withTransaction(async (db) => {
        const { rows } = await db.query<Message>(`
          INSERT INTO chat_messages (conversation_id, sender_id, body, audio_path) VALUES ($1,$2,$3,$4) RETURNING *
        `, [id, user, voice ? null : body, voice?.rel ?? null]);
        await db.query('UPDATE conversations SET updated_at = now() WHERE id = $1', [id]);
        return rows[0];
      });
      committed = true;
      return reply.status(201).send(messageDto(row, baseUrl(req), user));
    } finally {
      if (!committed && voice) await voice.remove();
    }
  });

  app.post<{ Params: { id: string; message: string } }>('/chats/:id/messages/:message/transcript', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    const messageId = parseId(req.params.message);
    await conversation(id, user);
    const { rows } = await pool.query<Message>('SELECT * FROM chat_messages WHERE id = $1 AND conversation_id = $2 AND audio_path IS NOT NULL', [messageId, id]);
    if (!rows[0]?.audio_path) throw notFound('Голосовое сообщение не найдено');
    if (rows[0].transcript !== null) return messageDto(rows[0], baseUrl(req), user);
    const lock = await pool.query(`
      UPDATE chat_messages SET transcript_started_at = clock_timestamp()
      WHERE id = $1 AND transcript IS NULL
        AND (transcript_started_at IS NULL OR transcript_started_at < now() - interval '1 minute')`, [messageId]);
    if (!lock.rowCount) throw new HttpError(409, 'Сообщение уже обрабатывается. Обновите чат');
    try {
      const transcript = await transcribe(rows[0].audio_path);
      const saved = await pool.query<Message>('UPDATE chat_messages SET transcript = $2 WHERE id = $1 RETURNING *', [messageId, transcript]);
      return messageDto(saved.rows[0], baseUrl(req), user);
    } finally {
      await pool.query('UPDATE chat_messages SET transcript_started_at = NULL WHERE id = $1', [messageId]);
    }
  });

  app.get<RoomParams>('/chats/:id/watch', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    await conversation(id, user);
    return watchState(id, user, baseUrl(req));
  });

  app.put<RoomParams & { Body: { videoId?: number } }>('/chats/:id/watch', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    await conversation(id, user);
    const video = await requirePublicVideo(pool, parseId(String(req.body?.videoId ?? '')));
    const { rowCount } = await pool.query(`
      INSERT INTO watch_rooms (conversation_id, video_id, host_id) VALUES ($1,$2,$3)
      ON CONFLICT (conversation_id) DO UPDATE SET video_id = excluded.video_id, playing = false, position_ms = 0, updated_at = clock_timestamp()
      WHERE watch_rooms.host_id = excluded.host_id`, [id, video.id, user]);
    if (!rowCount) throw forbidden('Текущим просмотром управляет собеседник');
    return watchState(id, user, baseUrl(req));
  });

  app.patch<RoomParams & { Body: { positionMs?: number; playing?: boolean } }>('/chats/:id/watch', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    await conversation(id, user);
    const position = req.body?.positionMs;
    const playing = req.body?.playing;
    if (typeof position !== 'number' || !Number.isFinite(position) || position < 0 || typeof playing !== 'boolean') {
      throw badRequest('Неверное состояние просмотра');
    }
    const { rowCount } = await pool.query(`
      UPDATE watch_rooms SET position_ms = $3, playing = $4, updated_at = clock_timestamp()
      WHERE conversation_id = $1 AND host_id = $2`, [id, user, Math.min(3_600_000, Math.round(position)), playing]);
    if (!rowCount) throw forbidden('Просмотр может менять только ведущий');
    return watchState(id, user, baseUrl(req));
  });

  app.delete<RoomParams>('/chats/:id/watch', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    await conversation(id, user);
    await pool.query('DELETE FROM watch_rooms WHERE conversation_id = $1', [id]);
    return { room: null };
  });
};

export const chatAudioRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { id: string; name: string }; Querystring: { uid?: string; exp?: string; sig?: string } }>(
    '/media/messages/:id/:name', async (req, reply) => {
      const id = parseId(req.params.id);
      const name = req.params.name;
      if (!validVoiceName(name)) throw notFound();
      const user = req.userId ?? mediaViewer('messages', id, name, req.query);
      const { rowCount } = await pool.query(`
        SELECT 1 FROM chat_messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE m.id = $1 AND m.audio_path = $2 AND $3 IN (c.first_user_id, c.second_user_id)
      `, [id, 'private/' + name, user]);
      if (!rowCount) throw notFound();
      return reply.header('Cache-Control', 'private, no-store').sendFile(name, privateMediaDir, { cacheControl: false });
    },
  );
};
