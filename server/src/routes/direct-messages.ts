import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../auth.js';
import { pool, withTransaction, type Db } from '../db.js';
import { decodeCursor, encodeCursor, parseLimit, type TimeCursor } from '../lib/cursor.js';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors.js';
import { resourceMediaUrl } from '../lib/private-media.js';
import { baseUrl } from '../lib/urls.js';
import { toUserSummary, USER_COLUMNS, type UserRow } from '../lib/users.js';

type Status = 'pending' | 'accepted' | 'declined';
type ListQuery = { box?: string; limit?: string; cursor?: string };
type ThreadQuery = { limit?: string; cursor?: string; after?: string; q?: string };
type ConversationParams = { Params: { id: string } };

const ROOT = '/conversations';
const MAX_MESSAGE_LENGTH = 2000;
const MEMBER_ONLY = '(c.user_low_id = $1 OR c.user_high_id = $1)';
const NOT_FOUND = 'Чат не найден';

export interface MessageRow {
  id: number;
  sender_id: number;
  body: string | null;
  created_at: Date;
  audio_path?: string | null;
  transcript?: string | null;
}

interface Message {
  id: number;
  senderId: number;
  body: string;
  createdAt: string;
  audioUrl?: string | null;
  transcript?: string | null;
}

interface ConversationRow extends UserRow {
  conversation_id: number;
  status: Status;
  requested_by: number;
  updated_at: Date;
  last_message: Message | null;
  unread_count: number;
}

interface ConversationAccess {
  status: Status;
  requested_by: number;
}

const CONVERSATION_SELECT = `
  SELECT ${USER_COLUMNS}, c.id AS conversation_id, c.status, c.requested_by, c.updated_at,
         CASE WHEN latest.id IS NOT NULL THEN json_build_object(
           'id', latest.id, 'senderId', latest.sender_id, 'body', coalesce(latest.body, 'Голосовое сообщение'), 'createdAt', latest.created_at
         ) END AS last_message,
         (SELECT count(*)::int FROM direct_messages m
          WHERE m.conversation_id = c.id AND m.sender_id <> $1 AND m.read_at IS NULL) AS unread_count
  FROM direct_conversations c
  JOIN users u ON u.id = CASE WHEN c.user_low_id = $1 THEN c.user_high_id ELSE c.user_low_id END
  LEFT JOIN LATERAL (
    SELECT id, sender_id, body, created_at FROM direct_messages
    WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1
  ) latest ON true
`;

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function routeId(value: string): number {
  const id = /^\d+$/.test(value) ? Number(value) : 0;
  if (!validId(id)) throw badRequest('Некорректный номер чата');
  return id;
}

function conversationCursor(raw: string | undefined): TimeCursor | null {
  if (raw === undefined) return null;
  const cursor = decodeCursor<TimeCursor>(raw);
  if (!cursor || !validId(cursor.id) || typeof cursor.t !== 'string') throw badRequest('Некорректный курсор');
  const date = new Date(cursor.t);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== cursor.t) throw badRequest('Некорректный курсор');
  return cursor;
}

function messageCursor(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const cursor = decodeCursor<{ id: number }>(raw);
  if (!cursor || !validId(cursor.id)) throw badRequest('Некорректный курсор');
  return cursor.id;
}

export function toDirectMessage(row: MessageRow, base: string, viewer: number): Message {
  return {
    id: row.id, senderId: row.sender_id, body: row.body ?? 'Голосовое сообщение', createdAt: row.created_at.toISOString(),
    ...(row.audio_path ? { audioUrl: resourceMediaUrl(base, row.audio_path, row.id, viewer, 'messages'), transcript: row.transcript ?? null } : {}),
  };
}

function toConversation(row: ConversationRow, viewer: number, base: string) {
  return {
    id: row.conversation_id,
    person: toUserSummary(row, base),
    status: row.status,
    requestedByMe: row.requested_by === viewer,
    updatedAt: row.updated_at.toISOString(),
    lastMessage: row.last_message,
    unreadCount: row.unread_count,
  };
}

async function conversationById(db: Db, viewer: number, id: number) {
  const { rows } = await db.query<ConversationRow>(
    `${CONVERSATION_SELECT} WHERE ${MEMBER_ONLY} AND c.id = $2`, [viewer, id],
  );
  if (!rows[0]) throw notFound(NOT_FOUND);
  return rows[0];
}

async function conversationAccess(db: Db, viewer: number, id: number, lock = false) {
  const { rows } = await db.query<ConversationAccess>(
    `SELECT c.status, c.requested_by FROM direct_conversations c
     WHERE ${MEMBER_ONLY} AND c.id = $2 ${lock ? 'FOR UPDATE' : ''}`,
    [viewer, id],
  );
  if (!rows[0]) throw notFound(NOT_FOUND);
  return rows[0];
}

export async function requireAcceptedConversation(db: Db, viewer: number, id: number, lock = false): Promise<void> {
  const current = await conversationAccess(db, viewer, id, lock);
  if (current.status !== 'accepted') throw forbidden('Сначала получатель должен принять запрос');
}

export const directMessageRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Querystring: ListQuery }>(ROOT, async (req) => {
    const viewer = requireUser(req);
    const box = req.query.box ?? 'chats';
    if (box !== 'chats' && box !== 'requests') throw badRequest('Неизвестная папка чатов');
    const status: Status = box === 'requests' ? 'pending' : 'accepted';
    const cursor = conversationCursor(req.query.cursor);
    const limit = Math.max(1, parseLimit(req.query.limit, 25, 50));
    const { rows } = await pool.query<ConversationRow>(
      `${CONVERSATION_SELECT}
       WHERE ${MEMBER_ONLY} AND c.status = $2
         AND ($3::timestamptz IS NULL OR (c.updated_at, c.id) < ($3::timestamptz, $4::bigint))
       ORDER BY c.updated_at DESC, c.id DESC LIMIT $5`,
      [viewer, status, cursor?.t ?? null, cursor?.id ?? null, limit + 1],
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const base = baseUrl(req);
    return {
      items: page.map((row) => toConversation(row, viewer, base)),
      nextCursor: rows.length > limit && last
        ? encodeCursor({ t: last.updated_at.toISOString(), id: last.conversation_id })
        : null,
    };
  });

  app.get(ROOT + '/unread', async (req) => {
    const viewer = requireUser(req);
    const { rows } = await pool.query<{ messages: number; requests: number }>(
      `WITH member_chats AS (
         SELECT c.id, c.status, c.requested_by FROM direct_conversations c
         WHERE ${MEMBER_ONLY} AND c.status IN ('accepted', 'pending')
       )
       SELECT (
         SELECT count(*)::int FROM member_chats c JOIN direct_messages m ON m.conversation_id = c.id
         WHERE c.status = 'accepted' AND m.sender_id <> $1 AND m.read_at IS NULL
       ) AS messages, (
         SELECT count(*)::int FROM member_chats c WHERE c.status = 'pending' AND c.requested_by <> $1
       ) AS requests`,
      [viewer],
    );
    return rows[0];
  });

  app.post<{ Body: { recipientId?: unknown } }>(ROOT, async (req) => {
    const viewer = requireUser(req);
    const other = req.body?.recipientId;
    if (!validId(other) || other === viewer) throw badRequest('Выберите другого пользователя');

    // The ordered pair and unique constraint cover concurrent opens in both directions.
    await pool.query(
      `INSERT INTO direct_conversations (user_low_id, user_high_id, requested_by, status)
       SELECT LEAST($1::bigint, u.id), GREATEST($1::bigint, u.id), $1,
              CASE WHEN EXISTS (SELECT 1 FROM follows WHERE follower_id = $1 AND followee_id = u.id)
                    AND EXISTS (SELECT 1 FROM follows WHERE follower_id = u.id AND followee_id = $1)
                   THEN 'accepted' ELSE 'pending' END
       FROM users u WHERE u.id = $2
       ON CONFLICT (user_low_id, user_high_id) DO NOTHING`,
      [viewer, other],
    );
    const { rows } = await pool.query<ConversationRow>(
      `${CONVERSATION_SELECT}
       WHERE c.user_low_id = LEAST($1::bigint, $2::bigint)
         AND c.user_high_id = GREATEST($1::bigint, $2::bigint)`,
      [viewer, other],
    );
    if (!rows[0]) throw notFound('Пользователь не найден');
    return toConversation(rows[0], viewer, baseUrl(req));
  });

  app.get<ConversationParams & { Querystring: ThreadQuery }>(ROOT + '/:id', async (req) => {
    const viewer = requireUser(req);
    const id = routeId(req.params.id);
    const row = await conversationById(pool, viewer, id);
    const conversation = toConversation(row, viewer, baseUrl(req));
    if (row.status !== 'accepted') return { conversation, items: [], nextCursor: null };

    const before = messageCursor(req.query.cursor);
    const after = req.query.after === undefined ? null : routeId(req.query.after);
    if (before !== null && after !== null) throw badRequest('Укажите только один курсор');
    const limit = Math.max(1, parseLimit(req.query.limit, 40, 50));
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120).toLowerCase() : '';
    const { rows } = await pool.query<MessageRow>(
      `SELECT id, sender_id, body, created_at, audio_path, transcript FROM direct_messages
       WHERE conversation_id = $1
         AND ($2::bigint IS NULL OR id < $2)
         AND ($3::bigint IS NULL OR id > $3)
         AND ($5 = '' OR strpos(lower(coalesce(body, transcript, '')), $5) > 0)
       ORDER BY id ${after === null ? 'DESC' : 'ASC'} LIMIT $4`,
      [id, before, after, limit + 1, query],
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      conversation,
      items: page.map((message) => toDirectMessage(message, baseUrl(req), viewer)),
      nextCursor: after === null && rows.length > limit && last ? encodeCursor({ id: last.id }) : null,
    };
  });

  app.post<ConversationParams & { Body: { accept?: unknown } }>(ROOT + '/:id/respond', async (req) => {
    const viewer = requireUser(req);
    const id = routeId(req.params.id);
    const accept = req.body?.accept;
    if (typeof accept !== 'boolean') throw badRequest('Укажите решение по запросу');
    const next: Status = accept ? 'accepted' : 'declined';

    const row = await withTransaction(async (db) => {
      const current = await conversationAccess(db, viewer, id, true);
      if (current.requested_by === viewer) throw forbidden('На запрос отвечает получатель');
      if (current.status === 'pending') {
        await db.query(
          'UPDATE direct_conversations SET status = $2, updated_at = clock_timestamp() WHERE id = $1',
          [id, next],
        );
      } else if (current.status !== next) {
        throw new HttpError(409, 'На запрос уже ответили');
      }
      return conversationById(db, viewer, id);
    });
    return toConversation(row, viewer, baseUrl(req));
  });

  app.post<ConversationParams & { Body: { body?: unknown; clientId?: unknown } }>(
    ROOT + '/:id/messages', async (req, reply) => {
      const viewer = requireUser(req);
      const id = routeId(req.params.id);
      const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
      const clientId = req.body?.clientId;
      if (!body || body.length > MAX_MESSAGE_LENGTH || body.includes('\0')) {
        throw badRequest('Введите сообщение от 1 до 2000 символов');
      }
      if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(clientId)) {
        throw badRequest('Некорректный номер сообщения');
      }

      const result = await withTransaction(async (db) => {
        // Allocate message IDs in delivery order within each chat, including concurrent sends.
        await requireAcceptedConversation(db, viewer, id, true);
        const { rows } = await db.query<MessageRow>(
          `INSERT INTO direct_messages (conversation_id, sender_id, client_id, body)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (conversation_id, sender_id, client_id) DO NOTHING
           RETURNING id, sender_id, body, created_at`,
          [id, viewer, clientId, body],
        );
        if (rows[0]) {
          await db.query('UPDATE direct_conversations SET updated_at = clock_timestamp() WHERE id = $1', [id]);
          return { message: rows[0], created: true };
        }
        const existing = await db.query<MessageRow>(
          `SELECT id, sender_id, body, created_at FROM direct_messages
           WHERE conversation_id = $1 AND sender_id = $2 AND client_id = $3`,
          [id, viewer, clientId],
        );
        if (existing.rows[0]?.body !== body) throw new HttpError(409, 'Это сообщение уже было отправлено');
        return { message: existing.rows[0], created: false };
      });
      return reply.code(result.created ? 201 : 200).send(toDirectMessage(result.message, baseUrl(req), viewer));
    },
  );

  app.post<ConversationParams & { Body: { throughId?: unknown } }>(ROOT + '/:id/read', async (req) => {
    const viewer = requireUser(req);
    const id = routeId(req.params.id);
    const through = req.body?.throughId;
    if (!validId(through)) throw badRequest('Некорректный номер сообщения');
    const { status } = await conversationAccess(pool, viewer, id);
    if (status !== 'accepted') throw forbidden('Чат пока недоступен');
    const result = await pool.query(
      `UPDATE direct_messages SET read_at = clock_timestamp()
       WHERE conversation_id = $1 AND sender_id <> $2 AND id <= $3 AND read_at IS NULL`,
      [id, viewer, through],
    );
    return { marked: result.rowCount ?? 0 };
  });
};
