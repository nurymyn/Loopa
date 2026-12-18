import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../auth.js';
import { pool, withTransaction, type Db } from '../db.js';
import { badRequest, HttpError, notFound } from '../lib/errors.js';
import { parseId } from './videos.js';

type Id = { Params: { id: string } };

async function requireEligible(db: Db, videoId: number, user: number, lock = false) {
  const { rows } = await db.query(`
    SELECT v.id FROM videos v
    WHERE v.id=$1 AND v.author_id=$2 AND video_visible(v, NULL)
      AND v.visibility='public' AND v.media_type='video' AND v.kind='video'
      AND v.quoted_video_id IS NULL AND v.paired_video_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM videos pair WHERE pair.paired_video_id=v.id)
    ${lock ? 'FOR UPDATE OF v' : ''}`, [videoId, user]);
  if (!rows.length) throw notFound('Продвигать можно только своё опубликованное общедоступное видео');
}

async function status(db: Db, user: number, video: number) {
  const { rows } = await db.query(`
    SELECT video_id AS "videoId", reference, amount_kzt AS "amountKzt",
           starts_at AS "startsAt", ends_at AS "endsAt",
           (starts_at <= statement_timestamp() AND statement_timestamp() < ends_at) AS active,
           (SELECT count(*) FROM promotion_trial_viewers WHERE promotion_id=t.id) AS reach
    FROM promotion_trials t WHERE user_id=$1`, [user]);
  return { trialUsed: rows.length > 0, latest: rows[0]?.videoId === video ? rows[0] : null };
}

export const promotionRoutes: FastifyPluginAsync = async (app) => {
  app.get<Id>('/videos/:id/promotion', async (req) => {
    const user = requireUser(req);
    const video = parseId(req.params.id);
    await requireEligible(pool, video, user);
    return status(pool, user, video);
  });

  app.post<Id & { Body: { confirm?: boolean } }>('/videos/:id/promotion/trial', async (req) => {
    const user = requireUser(req);
    const video = parseId(req.params.id);
    if (req.body?.confirm !== true || Object.keys(req.body).length !== 1) {
      throw badRequest('Подтвердите пробное продвижение без передачи реквизитов');
    }
    return withTransaction(async (db) => {
      await requireEligible(db, video, user, true);
      await db.query(`
        INSERT INTO promotion_trials(user_id, video_id) VALUES ($1, $2)
        ON CONFLICT DO NOTHING`, [user, video]);
      // Same clip retries get the original receipt, even after expiry.
      const result = await status(db, user, video);
      if (!result.latest) throw new HttpError(409, 'Пробное продвижение уже использовано для другого видео');
      return result;
    });
  });
};
