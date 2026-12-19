\set ON_ERROR_STOP on

SELECT CASE
  WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dsfiy_app')
  THEN format('ALTER ROLE dsfiy_app WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', :'app_password')
  ELSE format('CREATE ROLE dsfiy_app WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', :'app_password')
END
\gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO dsfiy_app', current_database())
\gexec

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM dsfiy_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM dsfiy_app;

GRANT USAGE ON SCHEMA public TO dsfiy_app;

GRANT SELECT, INSERT, DELETE ON users TO dsfiy_app;
GRANT UPDATE (display_name, avatar, prefs, token_version, email_verified_at) ON users TO dsfiy_app;
GRANT SELECT, INSERT, DELETE ON playlists TO dsfiy_app;
GRANT SELECT, INSERT, DELETE ON user_likes TO dsfiy_app;
GRANT SELECT, INSERT ON global_songs TO dsfiy_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO dsfiy_app;

ALTER ROLE dsfiy_app SET statement_timeout = '5s';
ALTER ROLE dsfiy_app SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE dsfiy_app SET lock_timeout = '3s';
