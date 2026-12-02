
import type pg from 'pg';
import { badRequest, forbidden, HttpError, notFound } from './errors.js';
import { findUserId, requirePublicVideo } from './video-access.js';
import { extractHashtags } from './videos.js';

export interface PublishSettings {
  visibility: 'public' | 'close_friends';
  kind: 'video' | 'story';
  allowDuets: boolean;
  allowBranches: boolean;
  scheduledAt: string | null;
  coauthor: string;
  people: string[];
  poll: { question: string; options: string[] } | null;
  duetSourceId: number | null;
  replyCommentId: number | null;
  loopParentId: number | null;
  loopLabel: string;
  revealPairId: number | null;
}

function settingsRecord(input: unknown): Record<string, unknown> {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) throw badRequest('Проверьте настройки публикации');
  return input as Record<string, unknown>;
}

function text(input: unknown, max: number): string {
  return typeof input === 'string' ? input.trim().slice(0, max) : '';
}

function id(input: unknown): number | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input <= 0) throw badRequest('Неверная ссылка на публикацию');
  return input;
}

export function publishSettings(input: unknown): PublishSettings {
  const s = settingsRecord(input);
  const poll = s.poll == null ? null : settingsRecord(s.poll);
  const people = Array.isArray(s.people) ? s.people.slice(0, 10).map((v) => text(v, 31)).filter(Boolean) : [];
  return {
    visibility: s.visibility === 'close_friends' ? 'close_friends' : 'public',
    kind: s.kind === 'story' ? 'story' : 'video',
    allowDuets: s.allowDuets === true,
    allowBranches: s.allowBranches === true,
    scheduledAt: text(s.scheduledAt, 40) || null,
    coauthor: text(s.coauthor, 31),
    people,
    poll: poll ? {
      question: text(poll.question, 120),
      options: Array.isArray(poll.options) ? poll.options.slice(0, 4).map((v) => text(v, 60)) : [],
    } : null,
    duetSourceId: id(s.duetSourceId),
    replyCommentId: id(s.replyCommentId),
    loopParentId: id(s.loopParentId),
    loopLabel: text(s.loopLabel, 60),
    revealPairId: id(s.revealPairId),
  };
}

export function parseJsonField(raw: string | undefined): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw badRequest('Проверьте настройки публикации');
  }
}

export function publicationDate(s: PublishSettings, saveAsDraft: boolean): Date {
  if (!s.scheduledAt || saveAsDraft) return new Date();
  const date = new Date(s.scheduledAt);
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(s.scheduledAt) || !Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
    throw badRequest('Укажите будущие дату и время публикации');
  }
  return date;
}

export const editablePublication = `
  (v.is_draft OR v.created_at > now()) AND NOT EXISTS (
    SELECT 1 FROM reveal_pairs rp WHERE v.id IN (rp.creator_video_id, rp.partner_video_id)
  )`;

export async function writePublication(
  db: pg.PoolClient,
  userId: number,
  input: {
    draftId: number | null;
    caption: string;
    requestedTags: string[];
    soundName: string;
    settings: PublishSettings;
    saveAsDraft: boolean;
    file?: { mediaPath: string; mediaType: 'video' | 'photo'; thumbnailPath: string | null; durationMs: number; width: number | null; height: number | null };
  },
): Promise<{ id: number; replaced: string[] }> {
  const { caption, settings: s, saveAsDraft, draftId } = input;
  const createdAt = publicationDate(s, saveAsDraft);
  const links = [s.duetSourceId, s.replyCommentId, s.loopParentId, s.revealPairId].filter((x) => x !== null);
  if (!saveAsDraft && (links.length > 1 || (links.length && (s.kind !== 'video' || s.visibility !== 'public')))) {
    throw badRequest('Ссылки на продолжение, дуэт или видеоответ доступны для одного открытого видео');
  }
  if (!saveAsDraft && s.revealPairId && (s.scheduledAt || s.coauthor)) {
    throw badRequest('Парная публикация выходит после подтверждения обоих авторов');
  }
  const isDraft = saveAsDraft || s.revealPairId !== null;
  const { rows: people } = await db.query<{ handle: string }>('SELECT handle FROM users WHERE id = $1', [userId]);
  if (!people[0]) throw notFound();
  const sound = input.soundName || 'оригинальный звук — ' + people[0].handle;
  const settingsJson = JSON.stringify(s);
  let videoId: number;
  let replaced: string[] = [];
  let mediaType = input.file?.mediaType ?? 'video';

  if (draftId) {
    const { rows } = await db.query<{ media_path: string; thumbnail_path: string | null; media_type: 'video' | 'photo' }>(
      'SELECT media_path, thumbnail_path, media_type FROM videos v WHERE v.id = $1 AND author_id = $2 AND ' + editablePublication + ' FOR UPDATE',
      [draftId, userId],
    );
    if (!rows[0]) throw notFound('Черновик или запланированная публикация не найдены');
    if (!input.file) mediaType = rows[0].media_type;
    if (input.file) {
      replaced = [rows[0].media_path, rows[0].thumbnail_path].filter((x): x is string => x !== null);
      await db.query('UPDATE videos SET media_path = $2, thumbnail_path = $3, duration_ms = $4, width = $5, height = $6, media_type = $7 WHERE id = $1',
        [draftId, input.file.mediaPath, input.file.thumbnailPath, input.file.durationMs, input.file.width, input.file.height, mediaType]);
    }
    await db.query(`
      UPDATE videos SET caption = $2, visibility = $3, kind = $4, created_at = $5, is_draft = $6, draft_settings = $7,
        allow_duets = $8, allow_branches = $9, duet_source_id = NULL, reply_comment_id = NULL WHERE id = $1`,
      [draftId, caption, s.visibility, s.kind, createdAt, isDraft, settingsJson, s.allowDuets, s.allowBranches]);
    for (const table of ['video_tags', 'video_people', 'video_collaborators', 'video_polls']) {
      await db.query('DELETE FROM ' + table + ' WHERE video_id = $1', [draftId]);
    }
    await db.query('DELETE FROM loop_branches WHERE child_id = $1', [draftId]);
    videoId = draftId;
  } else {
    const file = input.file;
    if (!file) throw badRequest('Field "video" with a file is required');
    const { rows } = await db.query<{ id: number }>(`
      INSERT INTO videos (author_id, caption, sound_name, media_path, thumbnail_path, duration_ms, width, height,
        visibility, kind, created_at, is_draft, draft_settings, allow_duets, allow_branches, media_type)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [userId, caption, sound, file.mediaPath, file.thumbnailPath, file.durationMs, file.width, file.height,
        s.visibility, s.kind, createdAt, isDraft, settingsJson, s.allowDuets, s.allowBranches, mediaType]);
    videoId = rows[0].id;
  }

  await db.query(`
    INSERT INTO video_tags (video_id, tag_slug) SELECT $1, slug FROM tags WHERE slug = ANY($2::text[])
  `, [videoId, [...input.requestedTags, ...extractHashtags(caption)]]);
  if (!saveAsDraft && mediaType === 'photo' && links.length) throw badRequest('Для этого формата нужен ролик');
  if (!saveAsDraft) await attachSettings(db, userId, videoId, s);
  return { id: videoId, replaced };
}

async function attachSettings(db: pg.PoolClient, userId: number, videoId: number, s: PublishSettings) {
  const mentions = s.people.map((handle) => handle.toLowerCase().replace(/^@/, ''));
  if (mentions.length) {
    const { rowCount } = await db.query(`
      INSERT INTO video_people (video_id, user_id) SELECT $1, id FROM users WHERE handle = ANY($2::text[])
    `, [videoId, mentions]);
    if (rowCount !== new Set(mentions).size) throw badRequest('Проверьте ники отмеченных людей');
  }

  if (s.coauthor) {
    if (s.visibility !== 'public' || s.kind !== 'video') throw badRequest('Совместная публикация должна быть открытым видео');
    const coauthor = await findUserId(db, s.coauthor);
    if (coauthor === userId) throw badRequest('Укажите другого автора');
    await db.query('INSERT INTO video_collaborators (video_id, user_id) VALUES ($1, $2)', [videoId, coauthor]);
  }

  if (s.poll) {
    const options = s.poll.options.filter(Boolean);
    if (!s.poll.question || options.length < 2 || new Set(options.map((o) => o.toLowerCase())).size !== options.length) {
      throw badRequest('Для опроса укажите вопрос и два или больше разных вариантов');
    }
    await db.query('INSERT INTO video_polls (video_id, question) VALUES ($1, $2)', [videoId, s.poll.question]);
    await db.query(`
      INSERT INTO poll_options (video_id, slot, label)
      SELECT $1, n, label FROM unnest($2::text[]) WITH ORDINALITY AS o(label, n)
    `, [videoId, options]);
  }

  if (s.duetSourceId) {
    const source = await requirePublicVideo(db, s.duetSourceId);
    if (!source.allow_duets || source.author_id === userId || source.duet_source_id !== null) {
      throw forbidden('Для этого видео дуэты недоступны');
    }
    await db.query('UPDATE videos SET duet_source_id = $2 WHERE id = $1', [videoId, source.id]);
  }

  if (s.replyCommentId) {
    const { rows } = await db.query<{ video_id: number }>(
      'SELECT video_id FROM comments WHERE id = $1', [s.replyCommentId],
    );
    if (!rows[0]) throw notFound('Комментарий не найден');
    await requirePublicVideo(db, rows[0].video_id);
    await db.query('UPDATE videos SET reply_comment_id = $2 WHERE id = $1', [videoId, s.replyCommentId]);
  }

  if (s.loopParentId) {
    const parent = await requirePublicVideo(db, s.loopParentId);
    if (parent.author_id !== userId && !parent.allow_branches) throw forbidden('Автор закрыл продолжения');
    if (!s.loopLabel) throw badRequest('Назовите вариант продолжения');
    if (parent.id >= videoId) throw badRequest('Начните новый черновик для этого продолжения');
    await db.query('INSERT INTO loop_branches (parent_id, child_id, label) VALUES ($1, $2, $3)', [parent.id, videoId, s.loopLabel]);
  }

  if (s.revealPairId) {
    const { rows } = await db.query<{ creator_id: number; creator_video_id: number | null; partner_video_id: number | null }>(`
      SELECT creator_id, creator_video_id, partner_video_id FROM reveal_pairs
      WHERE id = $1 AND $2 IN (creator_id, partner_id) AND revealed_at IS NULL FOR UPDATE
    `, [s.revealPairId, userId]);
    if (!rows[0]) throw notFound('Парная публикация не найдена');
    const pair = rows[0];
    const creator = pair.creator_id === userId;
    if (creator ? pair.creator_video_id : pair.partner_video_id) throw new HttpError(409, 'Вы уже отправили свой ролик');
    await db.query('UPDATE reveal_pairs SET ' + (creator ? 'creator_video_id' : 'partner_video_id') + ' = $2 WHERE id = $1', [s.revealPairId, videoId]);
  }
}
