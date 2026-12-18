-- Keep legacy receipts untouched. A deleted clip still uses up the account's trial.
CREATE TABLE promotion_trials (
  id bigserial PRIMARY KEY,
  reference uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  user_id bigint UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id bigint UNIQUE REFERENCES videos(id) ON DELETE SET NULL,
  amount_kzt integer NOT NULL DEFAULT 0 CHECK (amount_kzt = 0),
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  CHECK (ends_at = starts_at + interval '24 hours')
);

CREATE TABLE promotion_trial_viewers (
  promotion_id bigint NOT NULL REFERENCES promotion_trials(id) ON DELETE CASCADE,
  viewer_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (promotion_id, viewer_id)
);
