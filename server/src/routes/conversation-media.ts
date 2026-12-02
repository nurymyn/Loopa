
import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../auth.js';
import { pool, withTransaction } from '../db.js';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors.js';
import { baseUrl } from '../lib/urls.js';
import { mediaViewer, privateMediaDir } from '../lib/private-media.js';
import { readVoice, transcribe, validVoiceName } from '../lib/voice.js';
import { requirePublicVideo } from '../lib/video-access.js';
import { videosByIds } from '../lib/videos.js';
import { parseId } from './videos.js';
import { requireAcceptedConversation, toDirectMessage, type MessageRow } from './direct-messages.js';

type Params = { Params: { id: string } };
const chat = '/conversations/:id';
const messageColumns = 'id, sender_id, body, created_at, audio_path, transcript';

interface WatchRoom {
  host_id: number;
  video_id: number;
  position_ms: number;
  playing: boolean;
  updated_at: Date;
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

export const conversationMediaRoutes: FastifyPluginAsync = async (app) => {
  app.post<Params>(chat + '/voice', async (req, reply) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    await requireAcceptedConversation(pool, user, id);
    const voice = await readVoice(req);
    let committed = false;
    try {
      const clientId = voice.fields.clientId;
      if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(clientId)) {
        throw badRequest('Некорректный номер сообщения');
      }
      const result = await withTransaction(async (db) => {
        await requireAcceptedConversation(db, user, id, true);
        const inserted = await db.query<MessageRow>(`
          INSERT INTO direct_messages (conversation_id, sender_id, client_id, audio_path) VALUES ($1,$2,$3,$4)
          ON CONFLICT (conversation_id, sender_id, client_id) DO NOTHING RETURNING ${messageColumns}
        `, [id, user, clientId, voice.rel]);
        if (inserted.rows[0]) {
          await db.query('UPDATE direct_conversations SET updated_at = clock_timestamp() WHERE id = $1', [id]);
          return { row: inserted.rows[0], created: true };
        }
        const previous = await db.query<MessageRow>(`
          SELECT ${messageColumns} FROM direct_messages WHERE conversation_id = $1 AND sender_id = $2 AND client_id = $3
        `, [id, user, clientId]);
        if (!previous.rows[0]?.audio_path) throw new HttpError(409, 'Это сообщение уже было отправлено');
        return { row: previous.rows[0], created: false };
      });
      committed = result.created;
      return reply.status(result.created ? 201 : 200).send(toDirectMessage(result.row, baseUrl(req), user));
    } finally {
      if (!committed) await voice.remove().catch((error) => req.log.warn(error));
    }
  });

  app.post<{ Params: { id: string; message: string } }>(chat + '/messages/:message/transcript', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    const messageId = parseId(req.params.message);
    await requireAcceptedConversation(pool, user, id);
    const { rows } = await pool.query<MessageRow>(
      'SELECT ' + messageColumns + ' FROM direct_messages WHERE id = $1 AND conversation_id = $2 AND audio_path IS NOT NULL',
      [messageId, id],
    );
    if (!rows[0]?.audio_path) throw notFound('Голосовое сообщение не найдено');
    if (rows[0].transcript !== null) return toDirectMessage(rows[0], baseUrl(req), user);

    const lock = await pool.query(`
      UPDATE direct_messages SET transcript_started_at = clock_timestamp()
      WHERE id = $1 AND transcript IS NULL
        AND (transcript_started_at IS NULL OR transcript_started_at < now() - interval '1 minute')`, [messageId]);
    if (!lock.rowCount) throw new HttpError(409, 'Сообщение уже обрабатывается. Обновите чат');
    try {
      const transcript = await transcribe(rows[0].audio_path);
      const saved = await pool.query<MessageRow>(
        'UPDATE direct_messages SET transcript = $2 WHERE id = $1 RETURNING ' + messageColumns,
        [messageId, transcript],
      );
      if (!saved.rows[0]) throw notFound('Сообщение не найдено');
      return toDirectMessage(saved.rows[0], baseUrl(req), user);
    } finally {
      await pool.query('UPDATE direct_messages SET transcript_started_at = NULL WHERE id = $1', [messageId]);
    }
  });

  app.get<Params>(chat + '/watch', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    await requireAcceptedConversation(pool, user, id);
    return watchState(id, user, baseUrl(req));
  });

  app.put<Params & { Body: { videoId?: number } }>(chat + '/watch', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    await requireAcceptedConversation(pool, user, id);
    const video = await requirePublicVideo(pool, parseId(String(req.body?.videoId ?? '')));
    const { rowCount } = await pool.query(`
      INSERT INTO watch_rooms (conversation_id, video_id, host_id) VALUES ($1,$2,$3)
      ON CONFLICT (conversation_id) DO UPDATE SET video_id = excluded.video_id, playing = false, position_ms = 0, updated_at = clock_timestamp()
      WHERE watch_rooms.host_id = excluded.host_id`, [id, video.id, user]);
    if (!rowCount) throw forbidden('Текущим просмотром управляет собеседник');
    return watchState(id, user, baseUrl(req));
  });

  app.patch<Params & { Body: { positionMs?: number; playing?: boolean } }>(chat + '/watch', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    await requireAcceptedConversation(pool, user, id);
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

  app.delete<Params>(chat + '/watch', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    await requireAcceptedConversation(pool, user, id);
    await pool.query('DELETE FROM watch_rooms WHERE conversation_id = $1', [id]);
    return { room: null };
  });
};

export const conversationAudioRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { id: string; name: string }; Querystring: { uid?: string; exp?: string; sig?: string } }>(
    '/media/messages/:id/:name', async (req, reply) => {
      const id = parseId(req.params.id);
      const name = req.params.name;
      if (!validVoiceName(name)) throw notFound();
      const user = req.userId ?? mediaViewer('messages', id, name, req.query);
      const { rowCount } = await pool.query(`
        SELECT 1 FROM direct_messages m JOIN direct_conversations c ON c.id = m.conversation_id
        WHERE m.id = $1 AND m.audio_path = $2 AND $3 IN (c.user_low_id, c.user_high_id) AND c.status = 'accepted'
      `, [id, 'private/' + name, user]);
      if (!rowCount) throw notFound();
      return reply.header('Cache-Control', 'private, no-store').sendFile(name, privateMediaDir, { cacheControl: false });
    },
  );
};
