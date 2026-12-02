
-- Photos use the existing publication, audience, caption and tag model.
ALTER TABLE videos
  ADD COLUMN media_type text NOT NULL DEFAULT 'video' CHECK (media_type IN ('video', 'photo'));
