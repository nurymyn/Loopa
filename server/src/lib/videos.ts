
import type { Db } from '../db.js';
import { resourceMediaUrl } from './private-media.js';
import { mediaUrl } from './urls.js';
import type { UserSummary } from './users.js';

export interface Poll {
  question: string;
  votedSlot: number | null;
  options: { slot: number; label: string; votes: number }[];
}

interface VideoPerson {
  id: number;
  handle: string;
  displayName: string;
}

interface VideoLink {
  id: number;
  handle: string;
  caption: string;
}

export interface VideoDto {
  id: number;
  author: UserSummary;
  caption: string;
  soundName: string;
  tags: string[];
  videoUrl: string;
  thumbnailUrl: string | null;
  durationMs: number;
  width: number | null;
  height: number | null;
  likeCount: number;
  commentCount: number;
  saveCount: number;
  shareCount: number;
  viewCount: number;
  createdAt: string;
  likedByMe: boolean;
  savedByMe: boolean;
  followingAuthor: boolean;
  repostedByMe: boolean;
  visibility: 'public' | 'close_friends';
  kind: 'video' | 'story';
  mediaType: 'video' | 'photo';
  isDraft: boolean;
  resumePositionMs: number;
  lastViewedAt: string | null;
  allowDuets: boolean;
  allowBranches: boolean;
  hasBranches: boolean;
  coauthor: VideoPerson | null;
  people: VideoPerson[];
  poll: Poll | null;
  replyTo: { id: number; videoId: number; body: string; handle: string } | null;
  quoted: VideoLink | null;
  paired: VideoLink | null;
  duet: { id: number; videoUrl: string; handle: string } | null;
}

interface VideoRow {
  id: number;
  author_id: number;
  caption: string;
  sound_name: string;
  media_path: string;
  thumbnail_path: string | null;
  duration_ms: number;
  width: number | null;
  height: number | null;
  like_count: number;
  comment_count: number;
  save_count: number;
  share_count: number;
  view_count: number;
  created_at: Date;
  handle: string;
  display_name: string;
  avatar_color: string;
  avatar_path: string | null;
  tags: string[];
  liked: boolean;
  saved: boolean;
  following: boolean;
  reposted: boolean;
  visibility: VideoDto['visibility'];
  kind: VideoDto['kind'];
  media_type: VideoDto['mediaType'];
  is_draft: boolean;
  allow_duets: boolean;
  allow_branches: boolean;
  position_ms: number | null;
  last_viewed_at: Date | null;
  branched: boolean;
  coauthor: VideoPerson | null;
  people: VideoPerson[];
  poll: Poll | null;
  reply_to: VideoDto['replyTo'];
  quoted: VideoDto['quoted'];
  paired: VideoDto['paired'];
  duet: { id: number; path: string; handle: string } | null;
}

/** $1 is always the viewer. Callers append joins and filters using $2 onward. */
const selectVideos = (includeUnpublished: boolean) => `
  SELECT v.*, u.handle, u.display_name, u.avatar_color, u.avatar_path,
    COALESCE((SELECT array_agg(vt.tag_slug ORDER BY vt.tag_slug)
              FROM video_tags vt WHERE vt.video_id = v.id), '{}') AS tags,
    EXISTS (SELECT 1 FROM likes l WHERE l.video_id = v.id AND l.user_id = $1) AS liked,
    EXISTS (SELECT 1 FROM saves s WHERE s.video_id = v.id AND s.user_id = $1) AS saved,
    EXISTS (SELECT 1 FROM follows f WHERE f.followee_id = v.author_id AND f.follower_id = $1) AS following,
    EXISTS (SELECT 1 FROM reposts r WHERE r.video_id = v.id AND r.user_id = $1) AS reposted,
    last_watch.position_ms, last_watch.created_at AS last_viewed_at,
    EXISTS (SELECT 1 FROM loop_branches b JOIN visible_videos($1) next ON next.id = b.child_id WHERE b.parent_id = v.id) AS branched,
    (SELECT jsonb_build_object('id', p.id, 'handle', p.handle, 'displayName', p.display_name)
     FROM video_collaborators co JOIN users p ON p.id = co.user_id
     WHERE co.video_id = v.id AND co.accepted_at IS NOT NULL) AS coauthor,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'handle', p.handle, 'displayName', p.display_name) ORDER BY p.handle)
              FROM video_people vp JOIN users p ON p.id = vp.user_id WHERE vp.video_id = v.id), '[]') AS people,
    (SELECT jsonb_build_object('id', c.id, 'videoId', c.video_id, 'body', c.body, 'handle', p.handle)
     FROM comments c JOIN users p ON p.id = c.author_id JOIN visible_videos($1) source ON source.id = c.video_id
     WHERE c.id = v.reply_comment_id) AS reply_to,
    (SELECT jsonb_build_object('id', q.id, 'handle', p.handle, 'caption', q.caption)
     FROM visible_videos($1) q JOIN users p ON p.id = q.author_id WHERE q.id = v.quoted_video_id) AS quoted,
    (SELECT jsonb_build_object('id', q.id, 'handle', p.handle, 'caption', q.caption)
     FROM visible_videos($1) q JOIN users p ON p.id = q.author_id WHERE q.id = v.paired_video_id) AS paired,
    (SELECT jsonb_build_object('id', d.id, 'path', d.media_path, 'handle', p.handle)
     FROM visible_videos($1) d JOIN users p ON p.id = d.author_id WHERE d.id = v.duet_source_id) AS duet,
    (SELECT jsonb_build_object('question', p.question,
       'votedSlot', (SELECT pv.slot FROM poll_votes pv WHERE pv.video_id = v.id AND pv.voter_id = $1),
       'options', (SELECT jsonb_agg(jsonb_build_object('slot', o.slot, 'label', o.label, 'votes',
                     (SELECT count(*) FROM poll_votes pv WHERE pv.video_id = o.video_id AND pv.slot = o.slot)) ORDER BY o.slot)
                   FROM poll_options o WHERE o.video_id = v.id))
     FROM video_polls p WHERE p.video_id = v.id) AS poll
  FROM ${includeUnpublished ? 'videos' : 'visible_videos($1)'} v
  JOIN users u ON u.id = v.author_id
  LEFT JOIN LATERAL (
    SELECT w.position_ms, w.created_at FROM views w
    WHERE w.user_id = $1 AND w.video_id = v.id ORDER BY w.id DESC LIMIT 1
  ) last_watch ON true
`;

function toVideoDto(row: VideoRow, base: string, viewer: number | null): VideoDto {
  const mediaUser = row.visibility === 'public' && !row.is_draft && row.created_at.getTime() <= Date.now() ? null : viewer;
  return {
    id: row.id,
    author: {
      id: row.author_id,
      handle: row.handle,
      displayName: row.display_name,
      avatarColor: row.avatar_color,
      avatarUrl: mediaUrl(base, row.avatar_path),
    },
    caption: row.caption,
    soundName: row.sound_name,
    tags: row.tags,
    videoUrl: resourceMediaUrl(base, row.media_path, row.id, mediaUser)!,
    thumbnailUrl: resourceMediaUrl(base, row.thumbnail_path, row.id, mediaUser),
    durationMs: row.duration_ms,
    width: row.width,
    height: row.height,
    likeCount: row.like_count,
    commentCount: row.comment_count,
    saveCount: row.save_count,
    shareCount: row.share_count,
    viewCount: row.view_count,
    createdAt: row.created_at.toISOString(),
    likedByMe: row.liked,
    savedByMe: row.saved,
    followingAuthor: row.following,
    repostedByMe: row.reposted,
    visibility: row.visibility,
    isDraft: row.is_draft,
    kind: row.kind,
    mediaType: row.media_type,
    allowDuets: row.allow_duets,
    allowBranches: row.allow_branches,
    hasBranches: row.branched,
    lastViewedAt: row.last_viewed_at?.toISOString() ?? null,
    resumePositionMs: row.position_ms ?? 0,
    coauthor: row.coauthor,
    people: row.people,
    poll: row.poll,
    replyTo: row.reply_to,
    quoted: row.quoted,
    paired: row.paired,
    duet: row.duet ? {
      id: row.duet.id, handle: row.duet.handle,
      videoUrl: resourceMediaUrl(base, row.duet.path, row.duet.id, null)!,
    } : null,
  };
}

export async function queryVideos(
  db: Db,
  viewerId: number | null,
  tail: string,
  params: unknown[],
  base: string,
): Promise<VideoDto[]> {
  const { rows } = await db.query<VideoRow>(selectVideos(false) + ' ' + tail, [viewerId, ...params]);
  return rows.map((r) => toVideoDto(r, base, viewerId));
}

/** Unpublished items are only queried in the author's studio. */
export async function ownedVideos(db: Db, userId: number, filter: string, params: unknown[], base: string): Promise<VideoDto[]> {
  const { rows } = await db.query<VideoRow>(
    selectVideos(true) + ' WHERE v.author_id = $1 AND ' + filter, [userId, ...params],
  );
  return rows.map((row) => toVideoDto(row, base, userId));
}

/** Fetch videos by id and return them in the order of ids. */
export async function videosByIds(db: Db, viewerId: number | null, ids: number[], base: string): Promise<VideoDto[]> {
  if (ids.length === 0) return [];
  const list = await queryVideos(db, viewerId, 'WHERE v.id = ANY($2::bigint[])', [ids], base);
  const byId = new Map(list.map((v) => [v.id, v]));
  return ids.map((id) => byId.get(id)).filter((v): v is VideoDto => v !== undefined);
}

export function extractHashtags(caption: string): string[] {
  const out = new Set<string>();
  for (const m of caption.matchAll(/#([\p{L}\p{N}_]+)/gu)) out.add(m[1].toLowerCase());
  return [...out];
}
