import crypto from 'node:crypto';
import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import jwt from '@fastify/jwt';
import cors from '@fastify/cors';
import argon2 from 'argon2';
import { env } from './env.js';
import { pool } from './db.js';
import {
  registerSchema,
  loginSchema,
  likeSchema,
  playlistCreateSchema,
  userPatchSchema,
  idParam,
  pageQuery,
  adminSongSchema
} from './schemas.js';

const MAX_LIKES_PER_USER = 5000;
const MAX_PLAYLISTS_PER_USER = 50;
const ADMIN_PAGE_SIZE = 100;
const ARGON_CONCURRENCY = 4;
const ARGON_QUEUE_LIMIT = 64;
const LOGIN_FAIL_LIMIT = 5;
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAIL_MAP_LIMIT = 10000;
const ARGON_OPTIONS = { type: argon2.argon2id };
const SESSION_TTL = { student: '24h', admin: '1h' };

const ERROR_MESSAGES = {
  400: 'Requisição inválida.',
  401: 'Sessão inválida ou expirada.',
  403: 'Acesso negado.',
  404: 'Não encontrado.',
  413: 'Requisição grande demais.',
  415: 'Tipo de conteúdo não suportado.',
  429: 'Muitas requisições. Tente novamente em instantes.',
  503: 'Servidor ocupado. Tente novamente.'
};

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest();
}

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function fail(reply, status, err) {
  return reply.code(status).send({ ok: false, err });
}

function firstIssue(error) {
  return error.issues[0]?.message ?? 'Dados inválidos.';
}

const INVITE_DIGEST = sha256(env.INVITE_CODE);
const DUMMY_HASH = await argon2.hash('dsfiy-timing-equalizer', ARGON_OPTIONS);

let argonActive = 0;
const argonQueue = [];

async function argonSlot(task) {
  if (argonActive >= ARGON_CONCURRENCY) {
    if (argonQueue.length >= ARGON_QUEUE_LIMIT) throw httpError(503, 'busy');
    await new Promise((resolve) => argonQueue.push(resolve));
  } else {
    argonActive += 1;
  }
  try {
    return await task();
  } finally {
    const next = argonQueue.shift();
    if (next) next();
    else argonActive -= 1;
  }
}

const loginFailures = new Map();

function loginKey(ip, identifier) {
  return `${ip}|${identifier.trim().toLowerCase()}`;
}

function isLoginBlocked(ip, identifier) {
  const key = loginKey(ip, identifier);
  const entry = loginFailures.get(key);
  if (!entry) return false;
  if (entry.resetAt <= Date.now()) {
    loginFailures.delete(key);
    return false;
  }
  return entry.count >= LOGIN_FAIL_LIMIT;
}

function registerLoginFailure(ip, identifier) {
  const key = loginKey(ip, identifier);
  if (loginFailures.size >= LOGIN_FAIL_MAP_LIMIT) loginFailures.clear();
  const now = Date.now();
  const entry = loginFailures.get(key);
  if (entry && entry.resetAt > now) entry.count += 1;
  else loginFailures.set(key, { count: 1, resetAt: now + LOGIN_FAIL_WINDOW_MS });
}

function clearLoginFailure(ip, identifier) {
  loginFailures.delete(loginKey(ip, identifier));
}

const app = Fastify({
  logger: { level: env.LOG_LEVEL, redact: ['req.headers.authorization'] },
  bodyLimit: 16 * 1024,
  requestTimeout: 15000,
  trustProxy: env.TRUST_PROXY
});

await app.register(helmet, {
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"]
    }
  },
  strictTransportSecurity:
    env.NODE_ENV === 'production'
      ? { maxAge: 63072000, includeSubDomains: true, preload: true }
      : false,
  referrerPolicy: { policy: 'no-referrer' },
  crossOriginResourcePolicy: { policy: 'same-origin' },
  crossOriginOpenerPolicy: { policy: 'same-origin' },
  xFrameOptions: { action: 'deny' },
  xPoweredBy: false
});

await app.register(cors, { origin: false });

await app.register(rateLimit, { global: true, max: 100, timeWindow: '1 minute' });

await app.register(jwt, {
  secret: env.JWT_SECRET,
  sign: { algorithm: 'HS256', iss: env.JWT_ISSUER, aud: env.JWT_AUDIENCE, expiresIn: SESSION_TTL.student },
  verify: { algorithms: ['HS256'], allowedIss: env.JWT_ISSUER, allowedAud: env.JWT_AUDIENCE }
});

app.addHook('onSend', async (_req, reply, payload) => {
  reply.header('Cache-Control', 'no-store');
  reply.header('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
  return payload;
});

app.setErrorHandler((err, req, reply) => {
  const code = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
  const status = code >= 400 && code < 600 ? code : 500;
  if (status >= 500 && status !== 503) req.log.error({ err }, 'erro não tratado');
  const message = ERROR_MESSAGES[status] ?? (status >= 500 ? 'Erro interno no servidor.' : ERROR_MESSAGES[400]);
  return reply.code(status).send({ ok: false, err: message });
});

app.setNotFoundHandler({ preHandler: app.rateLimit() }, (_req, reply) => fail(reply, 404, ERROR_MESSAGES[404]));

app.decorateRequest('auth', null);

app.decorate('authenticate', async (req, reply) => {
  try {
    await req.jwtVerify();
  } catch {
    return fail(reply, 401, ERROR_MESSAGES[401]);
  }

  const id = Number(req.user?.sub);
  if (!Number.isSafeInteger(id) || id <= 0) return fail(reply, 401, ERROR_MESSAGES[401]);

  const { rows } = await pool.query('SELECT id, role, token_version FROM users WHERE id = $1', [id]);
  const user = rows[0];
  if (!user || user.token_version !== req.user.tv) return fail(reply, 401, ERROR_MESSAGES[401]);

  req.auth = { id: user.id, role: user.role };
});

app.decorate('requireAdmin', async (req, reply) => {
  await app.authenticate(req, reply);
  if (reply.sent) return reply;
  if (req.auth.role !== 'admin') return fail(reply, 403, 'Acesso restrito a administradores.');
});

function issueToken(user) {
  return app.jwt.sign(
    { sub: String(user.id), tv: user.token_version },
    {
      algorithm: 'HS256',
      iss: env.JWT_ISSUER,
      aud: env.JWT_AUDIENCE,
      expiresIn: SESSION_TTL[user.role] ?? SESSION_TTL.student
    }
  );
}

function publicUser(user) {
  const { token_version, password_hash, ...safe } = user;
  return safe;
}

app.post(
  '/auth/register',
  { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } },
  async (req, reply) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, firstIssue(parsed.error));

    const { username, name, email, password, inviteCode } = parsed.data;

    if (!crypto.timingSafeEqual(sha256(inviteCode), INVITE_DIGEST)) {
      return fail(reply, 403, 'Convite inválido.');
    }

    const passwordHash = await argonSlot(() => argon2.hash(password, ARGON_OPTIONS));

    try {
      const { rows } = await pool.query(
        `INSERT INTO users (username, display_name, email, password_hash, role)
         VALUES ($1, $2, $3, $4, 'student')
         RETURNING id, username, display_name, email, role, token_version`,
        [username, name, email, passwordHash]
      );
      const user = rows[0];
      return { ok: true, token: issueToken(user), user: publicUser(user) };
    } catch (err) {
      if (err.code === '23505') return fail(reply, 409, 'Usuário ou e-mail já cadastrado.');
      throw err;
    }
  }
);

app.post(
  '/auth/login',
  { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
  async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'Dados inválidos.');

    const { identifier, password } = parsed.data;
    const normalized = identifier.trim().toLowerCase();

    const { rows } = await pool.query(
      `SELECT id, username, display_name, email, role, token_version, password_hash
         FROM users WHERE username = $1 OR email = $1 LIMIT 1`,
      [normalized]
    );
    const user = rows[0];

    const validPassword = await argonSlot(() =>
      argon2.verify(user ? user.password_hash : DUMMY_HASH, password)
    );

    if (!user || !validPassword) {
      registerLoginFailure(req.ip, normalized);
      return fail(reply, 401, 'Credenciais inválidas.');
    }

    if (isLoginBlocked(req.ip, normalized)) {
      return fail(reply, 429, 'Muitas tentativas. Tente novamente em 15 minutos.');
    }

    clearLoginFailure(req.ip, normalized);
    return { ok: true, token: issueToken(user), user: publicUser(user) };
  }
);

app.post('/auth/logout', { onRequest: [app.authenticate] }, async (req) => {
  await pool.query('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [req.auth.id]);
  return { ok: true };
});

app.get('/auth/me', { onRequest: [app.authenticate] }, async (req, reply) => {
  const { rows } = await pool.query(
    `SELECT id, username, display_name, email, avatar, role, prefs FROM users WHERE id = $1`,
    [req.auth.id]
  );
  if (!rows[0]) return fail(reply, 404, 'Usuário não encontrado.');

  const [playlistsRes, likesRes] = await Promise.all([
    pool.query(
      `SELECT id, name, song_ids FROM playlists WHERE user_id = $1 ORDER BY created_at DESC`,
      [req.auth.id]
    ),
    pool.query(
      `SELECT song_id FROM user_likes WHERE user_id = $1 ORDER BY created_at DESC`,
      [req.auth.id]
    )
  ]);

  return {
    ok: true,
    user: {
      ...rows[0],
      playlists: playlistsRes.rows,
      likes: likesRes.rows.map((r) => r.song_id)
    }
  };
});

app.post('/likes/toggle', { onRequest: [app.authenticate] }, async (req, reply) => {
  const parsed = likeSchema.safeParse(req.body);
  if (!parsed.success) return fail(reply, 400, 'Faixa inválida.');
  const { songId } = parsed.data;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [1042, req.auth.id]);

    const { rows: songRows } = await client.query(
      `SELECT 1 FROM global_songs WHERE id = $1`,
      [songId]
    );
    const inCatalog = songRows.length > 0;

    const { rowCount: removed } = await client.query(
      `DELETE FROM user_likes WHERE user_id = $1 AND song_id = $2`,
      [req.auth.id, songId]
    );

    let added = 0;
    if (removed === 0) {
      if (!inCatalog) {
        await client.query('ROLLBACK');
        return fail(reply, 404, 'Faixa não encontrada.');
      }
      const { rows: countRows } = await client.query(
        `SELECT count(*)::int AS total FROM user_likes WHERE user_id = $1`,
        [req.auth.id]
      );
      if (countRows[0].total >= MAX_LIKES_PER_USER) {
        await client.query('ROLLBACK');
        return fail(reply, 409, 'Limite de curtidas atingido.');
      }
      const ins = await client.query(
        `INSERT INTO user_likes (user_id, song_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [req.auth.id, songId]
      );
      added = ins.rowCount;
    }

    await client.query('COMMIT');
    const { rows } = await pool.query(
      'SELECT song_id FROM user_likes WHERE user_id = $1 ORDER BY created_at DESC',
      [req.auth.id]
    );
    return { ok: true, likes: rows.map((r) => r.song_id), added: added > 0 };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

app.patch('/users/me', { onRequest: [app.authenticate] }, async (req, reply) => {
  const parsed = userPatchSchema.safeParse(req.body);
  if (!parsed.success) return fail(reply, 400, firstIssue(parsed.error));
  const { name, prefs } = parsed.data;

  await pool.query(
    `UPDATE users
        SET display_name = COALESCE($1, display_name),
            prefs = prefs || COALESCE($2::jsonb, '{}'::jsonb)
      WHERE id = $3`,
    [name ?? null, prefs ? JSON.stringify(prefs) : null, req.auth.id]
  );
  return { ok: true };
});

app.get('/playlists', { onRequest: [app.authenticate] }, async (req) => {
  const { rows } = await pool.query(
    `SELECT id, name, song_ids FROM playlists WHERE user_id = $1 ORDER BY created_at DESC`,
    [req.auth.id]
  );
  return { ok: true, playlists: rows };
});

app.post('/playlists', { onRequest: [app.authenticate] }, async (req, reply) => {
  const parsed = playlistCreateSchema.safeParse(req.body);
  if (!parsed.success) return fail(reply, 400, 'Dados inválidos.');

  const uniqueIds = [...new Set(parsed.data.songIds)];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [1043, req.auth.id]);

    if (uniqueIds.length > 0) {
      const { rows } = await client.query(
        `SELECT id FROM global_songs WHERE id = ANY($1::varchar[])`,
        [uniqueIds]
      );
      if (rows.length !== uniqueIds.length) {
        await client.query('ROLLBACK');
        return fail(reply, 400, 'Uma ou mais faixas não existem.');
      }
    }

    const { rows: countRows } = await client.query(
      `SELECT count(*)::int AS total FROM playlists WHERE user_id = $1`,
      [req.auth.id]
    );
    if (countRows[0].total >= MAX_PLAYLISTS_PER_USER) {
      await client.query('ROLLBACK');
      return fail(reply, 409, 'Limite de playlists atingido.');
    }

    const { rows } = await client.query(
      `INSERT INTO playlists (user_id, name, song_ids)
       VALUES ($1, $2, $3::jsonb)
       RETURNING id, name, song_ids`,
      [req.auth.id, parsed.data.name, JSON.stringify(uniqueIds)]
    );
    await client.query('COMMIT');
    return { ok: true, playlist: rows[0] };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

app.delete('/playlists/:id', { onRequest: [app.authenticate] }, async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success) return fail(reply, 400, 'ID inválido.');

  const { rowCount } = await pool.query(
    `DELETE FROM playlists WHERE id = $1 AND user_id = $2`,
    [params.data.id, req.auth.id]
  );
  if (rowCount === 0) return fail(reply, 404, 'Playlist não encontrada ou sem permissão.');
  return { ok: true };
});

app.get('/songs/extra', { onRequest: [app.authenticate] }, async () => {
  const { rows } = await pool.query(
    `SELECT id, title, artist, album, dur, hue FROM global_songs ORDER BY created_at ASC`
  );
  return { ok: true, songs: rows.map((r) => ({ ...r, isExtra: true })) };
});

app.get('/admin/users', { onRequest: [app.requireAdmin] }, async (req, reply) => {
  const query = pageQuery.safeParse(req.query);
  if (!query.success) return fail(reply, 400, 'Parâmetros inválidos.');
  const { page } = query.data;

  const [usersRes, totalRes] = await Promise.all([
    pool.query(
      `SELECT id, username, display_name, email, role, created_at
         FROM users ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
      [ADMIN_PAGE_SIZE, page * ADMIN_PAGE_SIZE]
    ),
    pool.query('SELECT count(*)::int AS total FROM users')
  ]);

  req.log.info({ audit: 'users_listed', actor: req.auth.id, page }, 'listagem de usuários');
  return {
    ok: true,
    users: usersRes.rows,
    page,
    pageSize: ADMIN_PAGE_SIZE,
    total: totalRes.rows[0].total
  };
});

app.post('/admin/songs', { onRequest: [app.requireAdmin] }, async (req, reply) => {
  const parsed = adminSongSchema.safeParse(req.body);
  if (!parsed.success) return fail(reply, 400, firstIssue(parsed.error));
  const { title, artist, album, dur } = parsed.data;

  const id = `adm_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  await pool.query(
    `INSERT INTO global_songs (id, title, artist, album, dur, hue) VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, title, artist, album, dur, crypto.randomInt(0, 361)]
  );

  req.log.warn({ audit: 'song_added', actor: req.auth.id, songId: id }, 'música adicionada');
  return { ok: true };
});

app.delete('/admin/users/:id', { onRequest: [app.requireAdmin] }, async (req, reply) => {
  const params = idParam.safeParse(req.params);
  if (!params.success || params.data.id === req.auth.id) {
    return fail(reply, 400, 'Operação inválida.');
  }

  const { rowCount } = await pool.query(
    `DELETE FROM users WHERE id = $1 AND role <> 'admin'`,
    [params.data.id]
  );
  if (rowCount === 0) return fail(reply, 404, 'Usuário não encontrado ou protegido.');

  req.log.warn({ audit: 'user_deleted', actor: req.auth.id, target: params.data.id }, 'usuário removido');
  return { ok: true };
});

app.addHook('onClose', async () => {
  await pool.end();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    app.close().then(
      () => process.exit(0),
      () => process.exit(1)
    );
  });
}

process.on('unhandledRejection', (reason) => {
  app.log.error({ err: reason }, 'unhandledRejection');
  process.exit(1);
});

try {
  await pool.query('SELECT 1');
  await app.listen({ port: env.PORT, host: env.HOST });
} catch (err) {
  app.log.error({ err }, 'falha ao iniciar o servidor');
  process.exit(1);
}
