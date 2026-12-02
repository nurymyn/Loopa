
-- Add publishing, reuse permissions, and playback metadata without changing
-- the meaning or visibility of existing videos and view rows.
ALTER TABLE videos
  ADD COLUMN visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'close_friends')),
  ADD COLUMN draft_settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN is_draft boolean NOT NULL DEFAULT false,
  ADD COLUMN kind text NOT NULL DEFAULT 'video' CHECK (kind IN ('video', 'story')),
  ADD COLUMN allow_duets boolean NOT NULL DEFAULT false,
  ADD COLUMN allow_branches boolean NOT NULL DEFAULT false,
  ADD COLUMN duet_source_id bigint REFERENCES videos(id) ON DELETE SET NULL,
  ADD COLUMN quoted_video_id bigint REFERENCES videos(id) ON DELETE SET NULL,
  ADD COLUMN reply_comment_id bigint REFERENCES comments(id) ON DELETE SET NULL,
  ADD COLUMN paired_video_id bigint UNIQUE REFERENCES videos(id) ON DELETE SET NULL;

ALTER TABLE views ADD COLUMN position_ms integer CHECK (position_ms >= 0);
CREATE INDEX views_user_history_idx ON views (user_id, video_id, id DESC);
CREATE INDEX views_video_date_idx ON views (video_id, created_at);
CREATE INDEX videos_live_stories_idx ON videos (created_at DESC, id DESC) WHERE kind = 'story';

CREATE TABLE close_friends (
  owner_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (owner_id, friend_id),
  CHECK (owner_id <> friend_id)
);

-- Future created_at values hold scheduled posts. Visibility changes as time
-- passes, even if the API was offline at the requested publication time.
CREATE FUNCTION video_visible(v videos, viewer_id bigint) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NOT v.is_draft
    AND v.created_at <= now()
    AND (v.kind = 'video' OR v.created_at > now() - interval '24 hours')
    AND (v.visibility = 'public' OR v.author_id = viewer_id OR EXISTS (
      SELECT 1 FROM close_friends cf WHERE cf.owner_id = v.author_id AND cf.friend_id = viewer_id
    ))
$$;

CREATE FUNCTION visible_videos(viewer_id bigint) RETURNS SETOF videos
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT v.* FROM videos v WHERE video_visible(v, viewer_id)
$$;

CREATE TABLE video_polls (
  video_id bigint PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  question text NOT NULL CHECK (length(question) BETWEEN 1 AND 120)
);

CREATE TABLE poll_options (
  video_id bigint NOT NULL REFERENCES video_polls(video_id) ON DELETE CASCADE,
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 4),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  PRIMARY KEY (video_id, slot)
);

CREATE TABLE poll_votes (
  video_id bigint NOT NULL,
  voter_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slot smallint NOT NULL,
  PRIMARY KEY (video_id, voter_id),
  FOREIGN KEY (video_id, slot) REFERENCES poll_options(video_id, slot) ON DELETE CASCADE
);

CREATE TABLE video_people (
  video_id bigint NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (video_id, user_id)
);

CREATE TABLE video_collaborators (
  video_id bigint PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  accepted_at timestamptz
);
CREATE INDEX video_collaborators_user_idx ON video_collaborators (user_id, video_id);

CREATE TABLE loop_branches (
  parent_id bigint NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  child_id bigint PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  -- A continuation is a new upload. This order makes cycles impossible.
  CHECK (child_id > parent_id)
);
CREATE INDEX loop_branches_parent_idx ON loop_branches (parent_id, child_id);

CREATE TABLE reveal_pairs (
  id bigserial PRIMARY KEY,
  topic text NOT NULL CHECK (length(topic) BETWEEN 1 AND 120),
  creator_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  partner_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  creator_video_id bigint UNIQUE REFERENCES videos(id) ON DELETE SET NULL,
  partner_video_id bigint UNIQUE REFERENCES videos(id) ON DELETE SET NULL,
  creator_confirmed boolean NOT NULL DEFAULT false,
  partner_confirmed boolean NOT NULL DEFAULT false,
  revealed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (creator_id <> partner_id)
);
CREATE INDEX reveal_pairs_partner_idx ON reveal_pairs (partner_id, id DESC);
CREATE INDEX reveal_pairs_creator_idx ON reveal_pairs (creator_id, id DESC);
