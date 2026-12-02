
import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../auth.js';
import { pool } from '../db.js';
import { badRequest, notFound } from '../lib/errors.js';
import { mediaViewer, privateMediaDir, resourceMediaUrl } from '../lib/private-media.js';
import { baseUrl } from '../lib/urls.js';
import { requireVisibleVideo } from '../lib/video-access.js';
import { readVoice, validVoiceName } from '../lib/voice.js';
import { parseId } from './videos.js';

type Id = { Params: { id: string } };
interface Reaction {
  id: number;
  position_ms: number;
  kind: 'text' | 'sticker' | 'audio';
  body: string | null;
  audio_path: string | null;
  handle: string;
}

const friendAudience = `
  (r.author_id = $2 OR EXISTS (
    SELECT 1 FROM close_friends cf WHERE cf.owner_id = r.author_id AND cf.friend_id = $2
  ))
`;

async function reactions(video: number, user: number, base: string) {
  const { rows } = await pool.query<Reaction>(`
    SELECT r.id, r.position_ms, r.kind, r.body, r.audio_path, u.handle
    FROM timed_reactions r JOIN users u ON u.id = r.author_id
    WHERE r.video_id = $1 AND ${friendAudience}
    ORDER BY r.position_ms, r.id LIMIT 200`, [video, user]);
  return { items: rows.map((r) => ({
    id: r.id, positionMs: r.position_ms, kind: r.kind, body: r.body, handle: r.handle,
    audioUrl: resourceMediaUrl(base, r.audio_path, r.id, user, 'reactions'),
  })) };
}

export const reactionRoutes: FastifyPluginAsync = async (app) => {
  app.get<Id>('/videos/:id/reactions', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    await requireVisibleVideo(pool, id, user);
    return reactions(id, user, baseUrl(req));
  });

  app.post<Id & { Body: { positionMs?: number; body?: string; kind?: string } }>('/videos/:id/reactions', async (req, reply) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    const video = await requireVisibleVideo(pool, id, user);
    const audio = req.isMultipart() ? await readVoice(req) : null;
    let committed = false;
    try {
      const rawPosition = audio ? Number(audio.fields.positionMs) : req.body?.positionMs;
      if (typeof rawPosition !== 'number' || !Number.isFinite(rawPosition) || rawPosition < 0) throw badRequest('Укажите секунду реакции');
      const position = Math.min(Math.round(rawPosition), video.duration_ms || 3_600_000);
      const kind = audio ? 'audio' : req.body?.kind;
      const body = audio ? null : typeof req.body?.body === 'string' ? req.body.body.trim() : '';
      if (kind !== 'text' && kind !== 'sticker' && kind !== 'audio') throw badRequest('Выберите тип реакции');
      if (audio === null && (kind === 'audio' || !body || body.length > 160)) throw badRequest('Добавьте реакцию от 1 до 160 символов');
      await pool.query('INSERT INTO timed_reactions (video_id, author_id, position_ms, kind, body, audio_path) VALUES ($1,$2,$3,$4,$5,$6)',
        [id, user, position, kind, body, audio?.rel ?? null]);
      committed = true;
      return reply.status(201).send(await reactions(id, user, baseUrl(req)));
    } finally {
      if (!committed) await audio?.remove();
    }
  });
};

export const reactionAudioRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { id: string; name: string }; Querystring: { uid?: string; exp?: string; sig?: string } }>(
    '/media/reactions/:id/:name', async (req, reply) => {
      const id = parseId(req.params.id);
      const { name } = req.params;
      if (!validVoiceName(name)) throw notFound();
      const user = req.userId ?? mediaViewer('reactions', id, name, req.query);
      const { rowCount } = await pool.query(`
        SELECT 1 FROM timed_reactions r JOIN visible_videos($2) v ON v.id = r.video_id
        WHERE r.id = $1 AND r.audio_path = $3 AND ${friendAudience}
      `, [id, user, 'private/' + name]);
      if (!rowCount) throw notFound();
      return reply.header('Cache-Control', 'private, no-store').sendFile(name, privateMediaDir, { cacheControl: false });
    },
  );
};
