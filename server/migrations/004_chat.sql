
CREATE TABLE conversations (
  id bigserial PRIMARY KEY,
  first_user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  second_user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (first_user_id, second_user_id),
  CHECK (first_user_id < second_user_id)
);
CREATE INDEX conversations_second_idx ON conversations (second_user_id, updated_at DESC);

CREATE TABLE chat_messages (
  id bigserial PRIMARY KEY,
  conversation_id bigint NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text CHECK (length(body) BETWEEN 1 AND 2000),
  audio_path text,
  transcript text,
  transcript_started_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((body IS NULL) <> (audio_path IS NULL))
);
CREATE INDEX chat_messages_recent_idx ON chat_messages (conversation_id, id DESC);

CREATE TABLE watch_rooms (
  conversation_id bigint PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  video_id bigint NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  host_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position_ms integer NOT NULL DEFAULT 0 CHECK (position_ms >= 0),
  playing boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE timed_reactions (
  id bigserial PRIMARY KEY,
  video_id bigint NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  author_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  position_ms integer NOT NULL CHECK (position_ms >= 0),
  kind text NOT NULL CHECK (kind IN ('text', 'sticker', 'audio')),
  body text CHECK (length(body) BETWEEN 1 AND 160),
  audio_path text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'audio' AND audio_path IS NOT NULL AND body IS NULL)
      OR (kind <> 'audio' AND body IS NOT NULL AND audio_path IS NULL))
);
CREATE INDEX timed_reactions_video_idx ON timed_reactions (video_id, position_ms, id);
