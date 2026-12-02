ALTER TABLE direct_messages
  ALTER COLUMN body DROP NOT NULL,
  ADD COLUMN audio_path text,
  ADD COLUMN transcript text,
  ADD COLUMN transcript_started_at timestamptz,
  ADD CONSTRAINT direct_messages_payload_check CHECK ((body IS NULL) <> (audio_path IS NULL));

CREATE TABLE watch_rooms (
  conversation_id bigint PRIMARY KEY REFERENCES direct_conversations(id) ON DELETE CASCADE,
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
