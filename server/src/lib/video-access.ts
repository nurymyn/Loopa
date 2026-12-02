
import type { Db } from '../db.js';
import { badRequest, notFound } from './errors.js';

export interface VisibleVideo {
  id: number;
  author_id: number;
  visibility: 'public' | 'close_friends';
  kind: 'video' | 'story';
  media_type: 'video' | 'photo';
  allow_duets: boolean;
  allow_branches: boolean;
  duet_source_id: number | null;
  duration_ms: number;
}

export async function requireVisibleVideo(db: Db, id: number, viewerId: number | null): Promise<VisibleVideo> {
  const { rows } = await db.query<VisibleVideo>(
    'SELECT id, author_id, visibility, kind, media_type, allow_duets, allow_branches, duet_source_id, duration_ms FROM visible_videos($2) WHERE id = $1',
    [id, viewerId],
  );
  if (!rows[0]) throw notFound('Video not found');
  return rows[0];
}

export async function requirePublicVideo(db: Db, id: number): Promise<VisibleVideo> {
  const video = await requireVisibleVideo(db, id, null);
  if (video.kind !== 'video' || video.media_type !== 'video') throw badRequest('Use a published video for this action');
  return video;
}

export async function findUserId(db: Db, raw: string): Promise<number> {
  const handle = raw.trim().toLowerCase().replace(/^@/, '');
  if (!/^[a-z0-9._]{2,30}$/.test(handle)) throw badRequest('Укажите ник пользователя');
  const { rows } = await db.query<{ id: number }>('SELECT id FROM users WHERE handle = $1', [handle]);
  if (!rows[0]) throw notFound('Пользователь не найден');
  return rows[0].id;
}
