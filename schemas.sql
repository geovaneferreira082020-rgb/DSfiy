BEGIN;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username VARCHAR(20) NOT NULL UNIQUE
    CHECK (username ~ '^[a-z0-9_]{3,20}$'),
  display_name VARCHAR(40) NOT NULL
    CHECK (char_length(btrim(display_name)) >= 1
           AND display_name !~ '[[:cntrl:]\u00AD\u034F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF]'),
  email VARCHAR(120) NOT NULL UNIQUE
    CHECK (email = lower(email)
           AND email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  password_hash TEXT NOT NULL
    CHECK (password_hash LIKE '$argon2id$%'),
  avatar TEXT NOT NULL DEFAULT ''
    CHECK (char_length(avatar) <= 255
           AND (avatar = '' OR avatar ~ '^https://[^[:space:]]+$')),
  role VARCHAR(10) NOT NULL DEFAULT 'student'
    CHECK (role IN ('student', 'admin')),
  prefs JSONB NOT NULL DEFAULT '{"rpm": 33, "vol": 0.8}'::jsonb
    CHECK (jsonb_typeof(prefs) = 'object' AND length(prefs::text) <= 512),
  token_version INTEGER NOT NULL DEFAULT 0,
  email_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS playlists (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(40) NOT NULL
    CHECK (char_length(btrim(name)) >= 1
           AND name !~ '[[:cntrl:]\u00AD\u034F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF]'),
  song_ids JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(song_ids) = 'array' AND jsonb_array_length(song_ids) <= 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_playlists_user_id ON playlists(user_id);

CREATE TABLE IF NOT EXISTS global_songs (
  id VARCHAR(30) PRIMARY KEY
    CHECK (id ~ '^[a-z0-9_]{1,30}$'),
  title VARCHAR(100) NOT NULL
    CHECK (char_length(btrim(title)) >= 1
           AND title !~ '[[:cntrl:]\u00AD\u034F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF]'),
  artist VARCHAR(100) NOT NULL
    CHECK (char_length(btrim(artist)) >= 1
           AND artist !~ '[[:cntrl:]\u00AD\u034F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF]'),
  album VARCHAR(100) NOT NULL DEFAULT 'Single'
    CHECK (char_length(btrim(album)) >= 1
           AND album !~ '[[:cntrl:]\u00AD\u034F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF]'),
  dur INTEGER NOT NULL DEFAULT 180
    CHECK (dur BETWEEN 1 AND 86400),
  hue INTEGER NOT NULL DEFAULT 280
    CHECK (hue BETWEEN 0 AND 360),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_likes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  song_id VARCHAR(30) NOT NULL
    CHECK (song_id ~ '^[a-z0-9_]{1,30}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, song_id),
  CONSTRAINT fk_user_likes_song FOREIGN KEY (song_id) REFERENCES global_songs(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_user_likes_user_created ON user_likes(user_id, created_at DESC);

COMMIT;
