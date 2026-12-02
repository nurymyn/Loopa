-- 003: private one-to-one conversations, requests, and unread messages.

ALTER TABLE users ADD COLUMN is_demo_account boolean NOT NULL DEFAULT false;

-- Older seeds assigned the exact same salted password hash to every demo
-- account. Signup generates a fresh salt per account, even for the same password.
UPDATE users AS account
SET is_demo_account = true
FROM users AS seed
WHERE seed.id = 1
  AND seed.handle = 'demo'
  AND account.password_hash = seed.password_hash
  AND EXISTS (
    SELECT 1 FROM users another
    WHERE another.id <> seed.id AND another.password_hash = seed.password_hash
  );

CREATE TABLE direct_conversations (
  id            bigserial PRIMARY KEY,
  user_low_id   bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_high_id  bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requested_by  bigint NOT NULL,
  status        text NOT NULL CHECK (status IN ('pending', 'accepted', 'declined')),
  updated_at    timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (user_low_id, user_high_id),
  CHECK (user_low_id < user_high_id),
  CHECK (requested_by IN (user_low_id, user_high_id))
);

CREATE INDEX direct_conversations_low_idx
  ON direct_conversations (user_low_id, status, updated_at DESC, id DESC);
CREATE INDEX direct_conversations_high_idx
  ON direct_conversations (user_high_id, status, updated_at DESC, id DESC);

CREATE TABLE direct_messages (
  id              bigserial PRIMARY KEY,
  conversation_id bigint NOT NULL REFERENCES direct_conversations(id) ON DELETE CASCADE,
  sender_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id       text NOT NULL CHECK (length(client_id) BETWEEN 1 AND 64),
  body            text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at         timestamptz,
  UNIQUE (conversation_id, sender_id, client_id)
);

CREATE INDEX direct_messages_conversation_idx ON direct_messages (conversation_id, id DESC);
CREATE INDEX direct_messages_sender_idx ON direct_messages (sender_id);
CREATE INDEX direct_messages_unread_idx ON direct_messages (conversation_id, id) WHERE read_at IS NULL;
