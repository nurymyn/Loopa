-- Store account identifiers are opaque, durable and scoped to one video.
-- An abandoned checkout is not a purchase. Only a verified receipt buys time.
CREATE TABLE promotion_targets (
  token uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id bigint NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  store text NOT NULL CHECK (store IN ('apple', 'google')),
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  UNIQUE (user_id, video_id, store, environment)
);

CREATE TABLE video_promotions (
  id bigserial PRIMARY KEY,
  video_id bigint NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  store text NOT NULL CHECK (store IN ('apple', 'google')),
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  transaction_hash text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  revoked_at timestamptz,
  UNIQUE (store, environment, transaction_hash),
  CHECK (ends_at = starts_at + interval '24 hours')
);
CREATE INDEX video_promotions_video_idx ON video_promotions(video_id, environment, ends_at DESC);
CREATE INDEX video_promotions_live_idx ON video_promotions(environment, ends_at) WHERE revoked_at IS NULL;

CREATE TABLE promotion_viewers (
  promotion_id bigint NOT NULL REFERENCES video_promotions(id) ON DELETE CASCADE,
  viewer_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (promotion_id, viewer_id)
);
