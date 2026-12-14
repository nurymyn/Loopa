import { createHash } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../auth.js';
import { pool, withTransaction, type Db } from '../db.js';
import { productId, unavailable, type Billing, type Store } from '../lib/billing.js';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors.js';
import { parseId } from './videos.js';

type Id = { Params: { id: string } };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function storeName(value: unknown): Store {
  if (value !== 'apple' && value !== 'google') throw badRequest('Неизвестный магазин');
  return value;
}

async function eligible(db: Db, videoId: number, user: number, lock = false) {
  const { rows } = await db.query<{ demo: boolean }>(`
    SELECT u.is_demo_account AS demo FROM videos v JOIN users u ON u.id=v.author_id
    WHERE v.id=$1 AND v.author_id=$2 AND video_visible(v, NULL)
      AND v.visibility='public' AND v.media_type='video' AND v.kind='video'
      AND v.quoted_video_id IS NULL AND v.paired_video_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM videos pair WHERE pair.paired_video_id=v.id)
    ${lock ? 'FOR UPDATE OF v' : ''}`, [videoId, user]);
  if (!rows.length) throw notFound('Продвигать можно только своё опубликованное общедоступное видео');
  return !rows[0].demo;
}

async function summary(db: Db, video: number, user: number, env: string, store?: Store, digest?: string) {
  const { rows } = await db.query(`
    SELECT video_id AS "videoId", store, starts_at AS "startsAt", ends_at AS "endsAt",
      revoked_at IS NOT NULL AS revoked,
      (revoked_at IS NULL AND starts_at<=now() AND now()<ends_at) AS active,
      (SELECT count(*) FROM promotion_viewers pv WHERE pv.promotion_id=p.id) AS reach
    FROM video_promotions p WHERE video_id=$1 AND user_id=$2 AND environment=$3
      AND ($4::text IS NULL OR (store=$4 AND transaction_hash=$5))
    ORDER BY active DESC, ends_at DESC LIMIT 1`, [video, user, env, store ?? null, digest ?? null]);
  return rows[0] ?? null;
}

export const promotionRoutes: FastifyPluginAsync<{ billing: Billing }> = async (app, { billing }) => {
  const env = billing.environment;
  app.get<Id>('/videos/:id/promotion', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    const personal = await eligible(pool, id, user);
    return {
      productId, environment: env, personal, stores: personal ? Object.keys(billing.verify) : [],
      latest: await summary(pool, id, user, env),
    };
  });

  app.post<Id & { Body: { store?: unknown } }>('/videos/:id/promotion/checkout', async (req) => {
    const user = requireUser(req);
    const id = parseId(req.params.id);
    const store = storeName(req.body?.store);
    return withTransaction(async (db) => {
      if (!await eligible(db, id, user, true)) throw forbidden('Покупки недоступны в демо-аккаунте');
      if (!billing.verify[store]) throw unavailable();
      if ((await summary(db, id, user, env))?.active) throw new HttpError(409, 'Видео уже продвигается');
      const { rows } = await db.query(`
        INSERT INTO promotion_targets(user_id,video_id,store,environment) VALUES ($1,$2,$3,$4)
        ON CONFLICT (user_id,video_id,store,environment) DO UPDATE SET user_id=excluded.user_id
        RETURNING token`, [user, id, store, env]);
      return { accountToken: rows[0].token, productId };
    });
  });

  app.post<{ Body: { store?: unknown; proof?: unknown } }>('/promotions/verify', async (req) => {
    const user = requireUser(req);
    const store = storeName(req.body?.store);
    const proof = req.body?.proof;
    if (typeof proof !== 'string' || !proof || proof.length > 4096) throw badRequest('Нет данных покупки');
    const verify = billing.verify[store];
    if (!verify) throw unavailable();
    // No network calls under row locks. Never log a store's credential-bearing errors.
    const receipt = await verify(proof).catch((e: unknown) => {
      throw e instanceof HttpError ? e : unavailable();
    });
    const digest = hash(receipt.transaction);
    return withTransaction(async (db) => {
      const { rows } = await db.query<{ video_id: number }>(`
        SELECT video_id FROM promotion_targets
        WHERE token=$1 AND user_id=$2 AND store=$3 AND environment=$4`, [receipt.token, user, store, env]);
      if (!rows[0]) throw forbidden('Войдите в аккаунт, в котором началась покупка');
      const video = rows[0].video_id;
      if (!await eligible(db, video, user, true)) throw forbidden();
      // A retry can't extend an existing purchase. If two devices genuinely
      // paid concurrently, preserve both days rather than discarding a receipt.
      await db.query(`
        INSERT INTO video_promotions(video_id,user_id,store,environment,transaction_hash,starts_at,ends_at)
        SELECT $1,$2,$3,$4,$5,start_time,start_time + interval '24 hours'
        FROM (SELECT greatest(now(), max(ends_at)) AS start_time FROM video_promotions
              WHERE video_id=$1 AND environment=$4 AND revoked_at IS NULL) schedule
        ON CONFLICT (store,environment,transaction_hash) DO NOTHING`, [video, user, store, env, digest]);
      const result = await summary(db, video, user, env, store, digest);
      if (!result || result.revoked) throw forbidden('Покупка недоступна');
      return result;
    });
  });

  async function refund(store: Store, verified: Promise<string | null>) {
    const transaction = await verified.catch(() => { throw forbidden(); });
    if (transaction) {
      await pool.query(`
        UPDATE video_promotions SET revoked_at=now()
        WHERE store=$1 AND environment=$2 AND transaction_hash=$3 AND revoked_at IS NULL`,
      [store, env, hash(transaction)]);
    }
    return { ok: true };
  }

  app.post<{ Body: { signedPayload?: string } }>('/promotions/notifications/apple', async (req) => {
    if (!billing.appleRefund) throw unavailable();
    if (typeof req.body?.signedPayload !== 'string') throw badRequest('Missing payload');
    return refund('apple', billing.appleRefund(req.body.signedPayload));
  });

  app.post<{ Body: { message?: { data?: string } } }>('/promotions/notifications/google', async (req) => {
    if (!billing.googleRefund) throw unavailable();
    const data = req.body?.message?.data;
    if (typeof data !== 'string') throw badRequest('Missing payload');
    return refund('google', billing.googleRefund(req.headers.authorization ?? '', data));
  });
};
