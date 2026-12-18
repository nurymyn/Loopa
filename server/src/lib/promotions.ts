import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db.js';

const key = process.env.MEDIA_SIGNING_KEY || randomBytes(32);

export function promotionToken(id: number, video: number, user: number): string {
  const mac = createHmac('sha256', key).update(JSON.stringify(['trial', id, video, user])).digest('hex');
  return id + '.' + mac;
}

// Count a viewer once, only for a placement served to this account. Never
// increment ordinary views for an impression or merely fetching a feed page.
export async function trackPromotion(db: Db, proof: unknown, video: number, viewer: number) {
  if (typeof proof !== 'string' || !/^[1-9][0-9]{0,14}\.[0-9a-f]{64}$/.test(proof)) return;
  const id = Number(proof.split('.')[0]);
  if (!timingSafeEqual(Buffer.from(proof), Buffer.from(promotionToken(id, video, viewer)))) return;
  await db.query(`
    INSERT INTO promotion_trial_viewers(promotion_id, viewer_id)
    SELECT id, $3 FROM promotion_trials
    WHERE id=$1 AND video_id=$2 AND user_id<>$3 AND starts_at <= now() AND ends_at > now()
    ON CONFLICT DO NOTHING`, [id, video, viewer]);
}
