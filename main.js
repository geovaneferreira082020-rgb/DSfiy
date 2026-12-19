const { app, BrowserWindow, ipcMain, dialog, protocol, net, Menu, safeStorage, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const Store = require('electron-store');

const REQUEST_TIMEOUT_MS = 10000;
const MAX_INT = 2147483647;
const SONG_ID = /^[a-z0-9_]{1,30}$/;
const AUDIO_EXT = /\.(mp3|wav|ogg|flac|m4a)$/i;
const AUTH_ENDPOINTS = new Set(['/auth/login', '/auth/register', '/auth/logout']);
const INDEX_URL = pathToFileURL(path.join(__dirname, 'index.html')).href;
const INVALID = Object.freeze({ ok: false, err: 'Dados inválidos.' });
const DENIED = Object.freeze({ ok: false, err: 'Acesso negado.' });
const RPM_VALUES = [33, 45, 78];

function loadApiBaseUrl() {
  try {
    const raw = app.isPackaged
      ? require('./package.json').dsfiyApiUrl
      : process.env.DSFIY_API_URL || 'http://localhost:3000';
    const url = new URL(raw);
    const isDevLocal = !app.isPackaged && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
    if (url.protocol !== 'https:' && !isDevLocal) {
      throw new Error('a URL da API precisa usar HTTPS');
    }
    return url.origin;
  } catch (err) {
    dialog.showErrorBox('DSfiy', `Configuração da API inválida: ${err.message}`);
    app.exit(1);
    return null;
  }
}

const API_BASE_URL = loadApiBaseUrl();

const store = new Store({ name: 'dsfiy-secure-vault' });
const allowedAudioPaths = new Set();
let sessionToken = null;
let sessionRole = null;
let sessionEpoch = 0;
let mainWindow = null;

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: { standard: true, stream: true }
  }
]);

function canPersist() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  if (process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
    const backend = safeStorage.getSelectedStorageBackend();
    if (backend === 'basic_text' || backend === 'unknown') return false;
  }
  return true;
}

function setSession(token, persist) {
  sessionToken = token;
  if (persist && canPersist()) {
    store.set('auth_blob', safeStorage.encryptString(token).toString('base64'));
  } else {
    store.delete('auth_blob');
  }
}

function getAuthToken() {
  if (sessionToken) return sessionToken;
  const b64 = store.get('auth_blob');
  if (!b64 || !canPersist()) return null;
  try {
    sessionToken = safeStorage.decryptString(Buffer.from(b64, 'base64'));
    return sessionToken;
  } catch {
    store.delete('auth_blob');
    return null;
  }
}

function clearSession() {
  sessionEpoch += 1;
  sessionToken = null;
  sessionRole = null;
  allowedAudioPaths.clear();
  store.delete('auth_blob');
  store.delete('local_links');
}

async function apiFetch(endpoint, options = {}) {
  if (!API_BASE_URL) throw new Error('URL da API não configurada');
  const tokenAtStart = getAuthToken();
  const epochAtStart = sessionEpoch;

  const res = await fetch(`${API_BASE_URL}${endpoint}`, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      'Content-Type': 'application/json',
      ...(tokenAtStart ? { Authorization: `Bearer ${tokenAtStart}` } : {}),
      ...options.headers
    }
  });

  const body = await res.json();
  if (!body || typeof body !== 'object') throw new Error('Resposta inválida da API');

  if (res.status === 401 && !AUTH_ENDPOINTS.has(endpoint)) {
    if (epochAtStart === sessionEpoch && tokenAtStart === sessionToken) {
      clearSession();
    }
    return { ...body, ok: false, expired: true };
  }
  return body;
}

async function finishSession(token = null, persist = false) {
  const epochAtStart = sessionEpoch;
  if (token) sessionToken = token;
  const me = await apiFetch('/auth/me');
  if (me.ok && me.user) {
    if (epochAtStart !== sessionEpoch) return { ok: false, err: 'Sessão alterada.' };
    sessionRole = me.user.role;
    if (token) setSession(token, persist);
    return me;
  }
  if (epochAtStart === sessionEpoch) clearSession();
  return me.ok ? { ok: false, err: 'Falha ao carregar a sessão.' } : me;
}

const text = (value, max) =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;

const songIdOf = (value) => (typeof value === 'string' && SONG_ID.test(value) ? value : null);

const intIdOf = (value) =>
  Number.isInteger(value) && value > 0 && value <= MAX_INT ? value : null;

function sanitizeExtraSong(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = songIdOf(raw.id);
  const title = text(raw.title, 100);
  const artist = text(raw.artist, 100);
  const album = text(raw.album, 100);
  const dur = Number.isInteger(raw.dur) && raw.dur >= 1 && raw.dur <= 86400 ? raw.dur : null;
  const hue = Number.isInteger(raw.hue) && raw.hue >= 0 && raw.hue <= 360 ? raw.hue : null;
  if (!id || !title || !artist || !album || dur === null || hue === null) return null;
  return { id, title, artist, album, dur, hue, isExtra: true };
}

function sameUrl(a, b) {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

function validateSender(event) {
  const frame = event.senderFrame;
  return Boolean(frame) && frame === event.sender.mainFrame && sameUrl(frame.url, INDEX_URL);
}

function secureHandle(channel, handler, { admin = false } = {}) {
  ipcMain.handle(channel, async (event, payload) => {
    if (!validateSender(event)) throw new Error('Unauthorized IPC sender');
    if (admin && sessionRole !== 'admin') return DENIED;
    try {
      return await handler(payload && typeof payload === 'object' ? payload : {});
    } catch (err) {
      console.error(`[IPC ${channel}]`, err.message);
      return { ok: false, err: 'Falha de conexão com o servidor.' };
    }
  });
}

secureHandle('songs:catalog', async () => {
  const base = require('./songs.json');
  if (!getAuthToken()) return base;
  try {
    const extra = await apiFetch('/songs/extra');
    if (!extra.ok || !Array.isArray(extra.songs)) return base;
    return [...base, ...extra.songs.map(sanitizeExtraSong).filter(Boolean)];
  } catch {
    return base;
  }
});

secureHandle('auth:capabilities', async () => ({ ok: true, canPersist: canPersist() }));

secureHandle('auth:session', async () => {
  if (!getAuthToken()) return { ok: false };
  return finishSession();
});

secureHandle('auth:login', async (p) => {
  const identifier = text(p.identifier, 120);
  const password = text(p.password, 128);
  if (!identifier || !password) return INVALID;

  const data = await apiFetch('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier, password })
  });
  if (!data.ok || !data.token) return data.ok ? INVALID : data;

  return finishSession(data.token, p.remember === true);
});

secureHandle('auth:register', async (p) => {
  const username = text(p.username, 64);
  const name = text(p.name, 64);
  const email = text(p.email, 120);
  const password = text(p.password, 128);
  const inviteCode = typeof p.inviteCode === 'string' ? p.inviteCode.trim() : '';
  if (!username || !name || !email || !password) return INVALID;
  if (!inviteCode) return { ok: false, err: 'Convite inválido.' };
  if (inviteCode.length > 64) return INVALID;

  const data = await apiFetch('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, name, email, password, inviteCode })
  });
  if (!data.ok || !data.token) return data.ok ? INVALID : data;

  return finishSession(data.token, false);
});

secureHandle('auth:logout', async () => {
  if (getAuthToken()) {
    try {
      await apiFetch('/auth/logout', { method: 'POST', body: '{}' });
    } catch (err) {
      console.error('[IPC auth:logout]', err.message);
    }
  }
  clearSession();
  return { ok: true };
});

secureHandle('user:update', async (p) => {
  const patch = {};

  if (p.name !== undefined) {
    const name = typeof p.name === 'string' ? p.name.trim() : '';
    if (!name || name.length > 40) return INVALID;
    patch.name = name;
  }

  if (p.prefs !== undefined) {
    const prefs = p.prefs;
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return INVALID;
    const clean = {};
    if (prefs.rpm !== undefined) {
      if (!RPM_VALUES.includes(prefs.rpm)) return INVALID;
      clean.rpm = prefs.rpm;
    }
    if (prefs.vol !== undefined) {
      if (typeof prefs.vol !== 'number' || !Number.isFinite(prefs.vol) || prefs.vol < 0 || prefs.vol > 1) {
        return INVALID;
      }
      clean.vol = prefs.vol;
    }
    patch.prefs = clean;
  }

  if (patch.name === undefined && patch.prefs === undefined) return INVALID;
  return apiFetch('/users/me', { method: 'PATCH', body: JSON.stringify(patch) });
});

secureHandle('likes:toggle', async (p) => {
  const songId = songIdOf(p.songId);
  if (!songId) return INVALID;
  return apiFetch('/likes/toggle', { method: 'POST', body: JSON.stringify({ songId }) });
});

secureHandle('playlists:create', async (p) => {
  const name = typeof p.name === 'string' ? p.name.trim() : '';
  if (!name || name.length > 40) return INVALID;

  const songIds = p.songIds === undefined ? [] : p.songIds;
  if (!Array.isArray(songIds) || songIds.length > 200 || !songIds.every((id) => songIdOf(id))) {
    return INVALID;
  }
  return apiFetch('/playlists', { method: 'POST', body: JSON.stringify({ name, songIds }) });
});

secureHandle('playlists:delete', async (p) => {
  const id = intIdOf(p.id);
  if (!id) return INVALID;
  return apiFetch(`/playlists/${id}`, { method: 'DELETE' });
});

secureHandle(
  'admin:users',
  async (p) => {
    const page = Number.isInteger(p.page) && p.page >= 0 && p.page <= 10000 ? p.page : 0;
    return apiFetch(`/admin/users?page=${page}`);
  },
  { admin: true }
);

secureHandle(
  'admin:delUser',
  async (p) => {
    const id = intIdOf(p.id);
    if (!id) return INVALID;
    return apiFetch(`/admin/users/${id}`, { method: 'DELETE' });
  },
  { admin: true }
);

secureHandle(
  'admin:addSong',
  async (p) => {
    const title = text(typeof p.title === 'string' ? p.title.trim() : '', 100);
    const artist = text(typeof p.artist === 'string' ? p.artist.trim() : '', 100);
    const album = typeof p.album === 'string' ? p.album.trim() : '';
    const dur = typeof p.dur === 'number' ? String(p.dur) : p.dur;
    if (!title || !artist || album.length > 100) return INVALID;
    if (typeof dur !== 'string' || !/^[0-9]{0,5}$/.test(dur)) return INVALID;
    return apiFetch('/admin/songs', {
      method: 'POST',
      body: JSON.stringify({ title, artist, album, dur })
    });
  },
  { admin: true }
);

secureHandle('local:getLinks', async () => {
  const stored = store.get('local_links', {});
  const links = {};
  for (const [songId, filePath] of Object.entries(stored)) {
    if (!songIdOf(songId) || typeof filePath !== 'string') continue;
    try {
      const real = fs.realpathSync(filePath);
      if (!AUDIO_EXT.test(real)) continue;
      allowedAudioPaths.add(real);
      links[songId] = real;
    } catch {
      continue;
    }
  }
  return links;
});

secureHandle('local:linkAudio', async (p) => {
  const songId = songIdOf(p.songId);
  if (!songId) return null;

  const res = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() ?? undefined, {
    properties: ['openFile'],
    filters: [{ name: 'Áudio', extensions: ['mp3', 'wav', 'ogg', 'flac', 'm4a'] }]
  });
  if (res.canceled || !res.filePaths[0]) return null;

  const real = fs.realpathSync(res.filePaths[0]);
  if (!AUDIO_EXT.test(real)) return null;

  allowedAudioPaths.add(real);
  const links = store.get('local_links', {});
  links[songId] = real;
  store.set('local_links', links);
  return real;
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1100,
    minHeight: 680,
    backgroundColor: '#F3EDE2',
    title: 'DSfiy',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      spellcheck: false,
      devTools: !app.isPackaged
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(INDEX_URL);
}

function handleMediaRequest() {
  const bundledDir = path.resolve(__dirname, 'assets', 'audio') + path.sep;

  protocol.handle('media', async (req) => {
    try {
      const url = new URL(req.url);
      if (url.hostname !== 'local') return new Response('Forbidden', { status: 403 });

      const decoded = decodeURIComponent(url.pathname.slice(1));
      const resolved = path.resolve(bundledDir, decoded);
      const real = await fs.promises.realpath(resolved);
      const bundled = (real + path.sep).startsWith(bundledDir) || real.startsWith(bundledDir);

      if (!AUDIO_EXT.test(real) || (!bundled && !allowedAudioPaths.has(real))) {
        return new Response('Forbidden', { status: 403 });
      }

      const range = req.headers.get('range');
      const upstream = await net.fetch(pathToFileURL(real).href, range ? { headers: { range } } : undefined);
      return new Response(upstream.body, { status: upstream.status, headers: upstream.headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function startAutoUpdate() {
  if (process.env.DSFIY_REQUIRE_SIGNING === '1' && process.platform === 'linux') {
    console.warn('[updater] AppImage sem assinatura nativa no Linux; exija verificação externa.');
  }
  const { autoUpdater } = require('electron-updater');
  autoUpdater.allowDowngrade = false;
  autoUpdater.on('error', (err) => console.error('[updater]', err.message));
  autoUpdater.checkForUpdatesAndNotify().catch((err) => console.error('[updater]', err.message));
}

function buildAppMenu() {
  const template = [
    {
      label: 'DSfiy',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'toggleDevTools' },
        { role: 'quit' }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('web-contents-created', (_event, contents) => {
  const lockNavigation = (event) => {
    if (!sameUrl(event.url, INDEX_URL)) event.preventDefault();
  };
  contents.on('will-navigate', lockNavigation);
  contents.on('will-redirect', lockNavigation);
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    buildAppMenu();
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    handleMediaRequest();
    createWindow();
    if (app.isPackaged) startAutoUpdate();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
