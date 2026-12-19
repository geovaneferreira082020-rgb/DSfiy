'use strict';

const $ = (s) => document.querySelector(s);
const fmt = (s) => (isFinite(s) && s > 0 ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '0:00');

const ALLOWED_PROPS = new Set(['id', 'type', 'placeholder', 'src', 'maxLength', 'alt', 'autocomplete']);

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') node.className = v;
    else if (/^(data|aria)-[a-z-]+$|^role$/.test(k)) node.setAttribute(k, String(v));
    else if (ALLOWED_PROPS.has(k)) node[k] = v;
    else throw new Error(`Propriedade não permitida em el(): ${k}`);
  }
  for (const c of children) {
    if (typeof c === 'string') node.appendChild(document.createTextNode(c));
    else if (c instanceof Node) node.appendChild(c);
  }
  if (tag === 'input' && node.placeholder) node.setAttribute('aria-label', node.placeholder);
  return node;
}

let U = null;
let catalog = [];
let localLinks = {};
let Q = [];
let qi = -1;
let view = 'now';
let viewArg = null;
let filter = '';
let adminUsersCache = [];
let adminTotal = 0;
let adminPage = 0;
let adminLoading = false;
let navEpoch = 0;
let canRemember = false;

const au = new Audio();
const isAdmin = () => U && U.role === 'admin';
const byId = (id) => catalog.find((s) => s.id === id);
const cur = () => byId(Q[qi]);
const hasAudio = (s) => Boolean(localLinks[s.id] || s.path);

const toast = (msg) => {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => (t.textContent = ''), 4000);
};

const closeModal = () => {
  $('#modal').classList.add('hidden');
  $('#app').inert = false;
  document.querySelector('[data-act="newpl"]')?.focus();
};

function resetClientState() {
  au.pause();
  au.removeAttribute('src');
  U = null;
  catalog = [];
  localLinks = {};
  Q = [];
  qi = -1;
  view = 'now';
  viewArg = null;
  filter = '';
  adminUsersCache = [];
  adminTotal = 0;
  adminPage = 0;
  adminLoading = false;
  navEpoch += 1;
}

function expireSession(message) {
  resetClientState();
  closeModal();
  renderAuth(false);
  $('#a-err').textContent = message;
}

async function call(fn, ...args) {
  const result = await fn(...args);
  if (result && result.expired === true) expireSession('Sessão expirada. Entre novamente.');
  return result;
}

function coverUrl(s) {
  const h = Number.isInteger(s.hue) ? s.hue : (s.artist.length * 47) % 360;
  const safeTitle = String(s.title).slice(0, 22).replace(/[<>&"']/g, '');
  return (
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">` +
        `<rect width="200" height="200" fill="hsl(${h},45%,26%)"/>` +
        `<circle cx="100" cy="92" r="60" fill="#111" opacity=".85"/>` +
        `<circle cx="100" cy="92" r="21" fill="#E2B94B"/>` +
        `<text x="100" y="184" font-size="13" text-anchor="middle" fill="#F3EDE2" font-family="Georgia">${safeTitle}</text>` +
      `</svg>`
    )
  );
}

function renderAuth(isRegister = false) {
  const authBox = $('#auth');
  authBox.classList.remove('hidden');
  $('#app').classList.add('hidden');
  authBox.replaceChildren();

  const errBox = el('div', { className: 'err', id: 'a-err', role: 'alert' });
  const card = el('form', { className: 'card auth' }, [
    el('h2', {}, ['DSfiy']),
    el('small', {}, [isRegister ? 'Criar conta na turma' : 'Entrar'])
  ]);

  if (isRegister) {
    card.append(
      el('input', { id: 'a-user', placeholder: 'Usuário (a-z, 0-9, _)', maxLength: 20, autocomplete: 'username' }),
      el('input', { id: 'a-name', placeholder: 'Nome de exibição', maxLength: 40, autocomplete: 'name' }),
      el('input', { id: 'a-mail', placeholder: 'E-mail', maxLength: 120, autocomplete: 'email' }),
      el('input', { id: 'a-invite', placeholder: 'Código de convite', maxLength: 64, autocomplete: 'off' })
    );
  } else {
    card.append(el('input', { id: 'a-user', placeholder: 'Usuário ou e-mail', maxLength: 120, autocomplete: 'username' }));
  }

  card.append(
    el('input', {
      id: 'a-pass',
      type: 'password',
      placeholder: isRegister ? 'Senha (mínimo 12 caracteres)' : 'Senha',
      maxLength: 128,
      autocomplete: isRegister ? 'new-password' : 'current-password'
    })
  );

  if (canRemember && !isRegister) {
    const remInput = el('input', { type: 'checkbox', id: 'a-rem' });
    card.append(el('label', { className: 'chk' }, [remInput, ' Manter conectado (criptografado)']));
  }

  card.append(
    errBox,
    el('button', { className: 'btn', 'data-act': isRegister ? 'doreg' : 'dologin' }, [
      isRegister ? 'Cadastrar' : 'Entrar'
    ]),
    el('button', { type: 'button', className: 'link', 'data-act': isRegister ? 'tolog' : 'toreg' }, [
      isRegister ? 'Já tenho conta' : 'Criar uma conta'
    ])
  );

  authBox.appendChild(card);
}

async function enterApp(user) {
  resetClientState();
  U = user;
  catalog = await window.api.songs.catalog();
  localLinks = await window.api.local.getLinks();

  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');

  const savedVolume = Number(U.prefs?.vol);
  au.volume = Number.isFinite(savedVolume) ? Math.min(1, Math.max(0, savedVolume)) : 0.8;
  const volEl = $('#vol');
  if (volEl) volEl.value = String(au.volume);

  const nav = $('#nav');
  nav.replaceChildren();
  const items = [
    ['Now Playing', 'now'],
    ['Browse', 'browse'],
    ['Collection', 'coll'],
    ['Settings', 'set']
  ];
  if (isAdmin()) items.push(['Admin', 'admin']);

  for (const [label, v] of items) {
    nav.appendChild(el('button', { 'data-v': v }, [label]));
  }

  go('now');
}

async function playSongById(id) {
  const idx = Q.indexOf(id);
  const s = byId(id);
  if (!s) return;

  let filePath = localLinks[s.id] || s.path;
  if (!filePath) {
    toast(`Selecione o arquivo .mp3 para "${s.title}"`);
    filePath = await window.api.local.linkAudio(s.id);
    if (!filePath) return;
    localLinks[s.id] = filePath;
  }

  qi = idx >= 0 ? idx : 0;
  au.src = filePath.startsWith('assets/')
    ? filePath.split('/').map(encodeURIComponent).join('/')
    : 'media://local/' + encodeURIComponent(filePath);

  try {
    await au.play();
    render();
  } catch {
    toast('Não foi possível reproduzir o arquivo de áudio.');
  }
}

function buildSongRow(s, extraBtn = null) {
  const row = el('button', { className: 'row', 'data-act': 'play', 'data-id': s.id }, [
    el('img', { src: coverUrl(s), alt: '' }),
    el('span', { className: 't' }, [
      document.createTextNode(s.title),
      el('br'),
      el('small', {}, [`${s.artist} · ${s.album}`])
    ]),
    el('small', {}, [`${hasAudio(s) ? '[MP3] ' : ''}${fmt(s.dur)}`])
  ]);
  if (extraBtn) row.appendChild(extraBtn);
  return row;
}

function renderNowView() {
  const s = cur();
  const container = el('div', { className: 'card np' });

  if (!s) {
    container.appendChild(
      el('div', { className: 'meta' }, [
        el('h1', {}, ['Nada tocando']),
        el('p', {}, ['Escolha uma faixa em Browse para começar a ouvir.'])
      ])
    );
    return container;
  }

  const liked = (U.likes || []).includes(s.id);
  container.append(
    el('img', { src: coverUrl(s), alt: '' }),
    el('div', { className: 'meta' }, [
      el('span', { className: 'badge' }, [`${U.prefs?.rpm || 33} RPM`]),
      el('h1', {}, [s.title]),
      el('div', {}, [`${s.artist} · ${s.album}`]),
      el('div', { className: 'ctl' }, [
        el('button', { 'data-act': 'like', className: liked ? 'liked' : '', 'aria-label': 'Curtir', 'aria-pressed': String(liked) }, [liked ? '♥' : '♡']),
        el('button', { className: 'pp', 'data-act': 'toggle', 'aria-label': au.paused ? 'Tocar' : 'Pausar' }, [au.paused ? '▶' : '❚❚'])
      ])
    ])
  );
  return container;
}

function renderListView() {
  const card = el('div', { className: 'card' });
  let title = 'Browse';
  let list = [];

  if (view === 'browse') {
    list = catalog.filter((s) => (s.title + s.artist + s.album).toLowerCase().includes(filter));
  } else if (view === 'coll') {
    title = 'Músicas Curtidas';
    list = (U.likes || []).map(byId).filter(Boolean);
  } else if (view === 'pl') {
    const pl = (U.playlists || []).find((p) => p.id === viewArg);
    if (!pl) {
      view = 'now';
      return renderNowView();
    }
    title = pl.name;
    list = (pl.song_ids || []).map(byId).filter(Boolean);
    card.appendChild(
      el('div', { className: 'hr' }, [
        el('button', { className: 'btn red', 'data-act': 'delpl' }, ['Excluir playlist'])
      ])
    );
  }

  card.prepend(el('h2', { className: 'sec' }, [title.toUpperCase()]));

  if (!list.length) {
    card.appendChild(el('small', {}, ['Nenhuma música encontrada.']));
  } else {
    list.forEach((s) => card.appendChild(buildSongRow(s)));
  }
  return card;
}

function renderAdminView() {
  if (!isAdmin()) return renderNowView();

  const wrapper = document.createDocumentFragment();
  const usersCard = el('div', { className: 'card' }, [
    el('h2', { className: 'sec' }, [`USUÁRIOS DA TURMA (${adminTotal})`])
  ]);

  adminUsersCache.forEach((u) => {
    const row = el('div', { className: 'row' }, [
      el('div', { className: 't' }, [
        el('b', {}, [u.display_name]),
        document.createTextNode(` (@${u.username}) - ${u.email} [${u.role}]`)
      ])
    ]);
    if (u.id !== U.id && u.role !== 'admin') {
      row.appendChild(
        el('button', { className: 'btn red', 'data-act': 'admdeluser', 'data-id': u.id }, ['Excluir'])
      );
    }
    usersCard.appendChild(row);
  });

  if (adminUsersCache.length < adminTotal) {
    usersCard.appendChild(
      el('div', { className: 'hr' }, [
        el('button', { className: 'btn alt', 'data-act': 'admmore' }, ['Carregar mais'])
      ])
    );
  }

  const addSongCard = el('div', { className: 'card' }, [
    el('h2', { className: 'sec' }, ['ADICIONAR MÚSICA AO CATÁLOGO']),
    el('div', { className: 'form' }, [
      el('input', { id: 'adm-title', placeholder: 'Título', maxLength: 100 }),
      el('input', { id: 'adm-artist', placeholder: 'Artista', maxLength: 100 }),
      el('input', { id: 'adm-album', placeholder: 'Álbum', maxLength: 100 }),
      el('input', { id: 'adm-dur', type: 'number', placeholder: 'Duração (segundos)' }),
      el('button', { className: 'btn', 'data-act': 'admaddsong' }, ['Salvar no Banco'])
    ])
  ]);

  wrapper.append(usersCard, addSongCard);
  return wrapper;
}

function renderSettingsView() {
  return el('div', { className: 'card' }, [
    el('h2', { className: 'sec' }, ['CONTA E SESSÃO']),
    el('p', {}, [`Logado como ${U.display_name} (@${U.username})`]),
    el('div', { className: 'hr' }, [
      el('button', { className: 'btn alt', 'data-act': 'logout' }, ['Sair da conta'])
    ])
  ]);
}

function render() {
  const a = document.activeElement;
  const keep = a?.dataset?.act && `[data-act="${a.dataset.act}"]` + (a.dataset.id ? `[data-id="${CSS.escape(a.dataset.id)}"]` : '');
  document.querySelectorAll('#nav button').forEach((b) => {
    b.classList.toggle('on', b.dataset.v === view);
    b.ariaCurrent = b.dataset.v === view ? 'page' : null;
  });

  const plsBox = $('#pls');
  plsBox.replaceChildren();
  (U.playlists || []).forEach((p) => {
    plsBox.appendChild(
      el('button', {
        className: `pl ${view === 'pl' && viewArg === p.id ? 'on' : ''}`,
        'data-act': 'openpl',
        'data-id': p.id
      }, [`♫ ${p.name}`])
    );
  });

  const meBox = $('#me');
  meBox.replaceChildren(
    el('div', { className: 'av' }, [Array.from(U.display_name)[0].toUpperCase()]),
    document.createTextNode(`${U.display_name}${isAdmin() ? ' [ADMIN]' : ''}`)
  );

  const mainView = $('#view');
  mainView.replaceChildren();
  if (view === 'now') mainView.appendChild(renderNowView());
  else if (view === 'set') mainView.appendChild(renderSettingsView());
  else if (view === 'admin') mainView.appendChild(renderAdminView());
  else mainView.appendChild(renderListView());
  if (keep) document.querySelector(keep)?.focus();
}

async function go(v, arg = null) {
  const epoch = ++navEpoch;
  let adminData = null;

  if (v === 'admin') {
    const res = await call(window.api.admin.users, 0);
    if (epoch !== navEpoch || !U) return;
    if (!res.ok) return toast(res.err || 'Acesso negado.');
    adminData = res;
  }

  if (epoch !== navEpoch || !U) return;
  if (adminData) {
    adminUsersCache = adminData.users;
    adminTotal = adminData.total;
    adminPage = adminData.page;
    adminLoading = false;
  }
  view = v;
  viewArg = arg;
  render();
}

$('#q').oninput = (e) => {
  filter = e.target.value.toLowerCase();
  view === 'browse' ? render() : go('browse');
};

$('#vol')?.addEventListener('input', (e) => {
  const v = Number(e.target.value);
  if (!Number.isFinite(v)) return;
  au.volume = Math.min(1, Math.max(0, v));
});

$('#vol')?.addEventListener('change', async (e) => {
  if (!U) return;
  const v = Number(e.target.value);
  if (!Number.isFinite(v)) return;
  const vol = Math.min(1, Math.max(0, v));
  au.volume = vol;
  U.prefs = { ...(U.prefs || {}), vol };
  const r = await call(window.api.user.update, { prefs: { vol } });
  if (r && !r.ok && !r.expired) toast(r.err || 'Não foi possível salvar o volume.');
});

document.addEventListener('click', async (e) => {
  const navBtn = e.target.closest('#nav button');
  if (navBtn) return go(navBtn.dataset.v);

  const actEl = e.target.closest('[data-act]');
  if (!actEl) return;

  const act = actEl.dataset.act;
  const id = actEl.dataset.id;
  const val = (sel) => $(sel)?.value ?? '';

  if (act === 'toreg') return renderAuth(true);
  if (act === 'tolog') return renderAuth(false);

  if (act === 'dologin') {
    const r = await window.api.auth.login(val('#a-user'), val('#a-pass'), $('#a-rem')?.checked === true);
    return r.ok ? enterApp(r.user) : ($('#a-err').textContent = r.err || 'Falha ao autenticar.');
  }

  if (act === 'doreg') {
    const r = await window.api.auth.register(
      val('#a-user'),
      val('#a-name'),
      val('#a-mail'),
      val('#a-pass'),
      val('#a-invite')
    );
    return r.ok ? enterApp(r.user) : ($('#a-err').textContent = r.err || 'Falha ao cadastrar.');
  }

  if (act === 'logout') {
    await window.api.auth.logout();
    resetClientState();
    return renderAuth(false);
  }

  if (act === 'play') {
    Q = [...document.querySelectorAll('#view [data-act="play"]')].map((x) => x.dataset.id);
    return playSongById(id);
  }

  if (act === 'toggle') {
    return au.paused ? au.play().then(render) : (au.pause(), render());
  }

  if (act === 'like') {
    const s = cur();
    if (!s) return;
    const r = await call(window.api.likes.toggle, s.id);
    if (r.ok) {
      U.likes = r.likes;
      render();
    } else if (!r.expired) {
      toast(r.err || 'Não foi possível atualizar a curtida.');
    }
    return;
  }

  if (act === 'newpl') {
    const modalBox = $('#modal');
    modalBox.replaceChildren(
      el('div', { className: 'card auth', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pn-t' }, [
        el('h2', { id: 'pn-t' }, ['Nova playlist']),
        el('input', { id: 'pn', placeholder: 'Nome da playlist', maxLength: 40 }),
        el('div', { className: 'hr' }, [
          el('button', { className: 'btn', 'data-act': 'mkpl' }, ['Criar']),
          el('button', { className: 'btn alt', 'data-act': 'closemodal' }, ['Cancelar'])
        ])
      ])
    );
    modalBox.classList.remove('hidden');
    $('#app').inert = true;
    $('#pn').focus();
    return;
  }

  if (act === 'closemodal') return closeModal();

  if (act === 'mkpl') {
    const name = val('#pn').trim();
    if (!name) return;
    const r = await call(window.api.playlists.create, name, []);
    if (r.ok) {
      U.playlists.unshift(r.playlist);
      closeModal();
      go('pl', r.playlist.id);
    } else if (!r.expired) {
      toast(r.err || 'Não foi possível criar a playlist.');
    }
    return;
  }

  if (act === 'openpl') return go('pl', Number(id));

  if (act === 'delpl') {
    const r = await call(window.api.playlists.delete, viewArg);
    if (r.ok) {
      U.playlists = U.playlists.filter((p) => p.id !== viewArg);
      go('now');
    } else if (!r.expired) {
      toast(r.err || 'Não foi possível excluir a playlist.');
    }
    return;
  }

  if (act === 'admdeluser') {
    const r = await call(window.api.admin.delUser, Number(id));
    if (r.ok) {
      toast('Usuário excluído.');
      go('admin');
    } else if (!r.expired) {
      toast(r.err || 'Não foi possível excluir o usuário.');
    }
    return;
  }

  if (act === 'admmore') {
    if (adminLoading || adminUsersCache.length >= adminTotal) return;
    adminLoading = true;
    const epoch = navEpoch;
    const nextPage = adminPage + 1;
    try {
      const r = await call(window.api.admin.users, nextPage);
      if (epoch !== navEpoch || !U || !r) return;
      if (!r.ok) {
        if (!r.expired) toast(r.err || 'Falha ao carregar usuários.');
        return;
      }
      const seen = new Set(adminUsersCache.map((u) => u.id));
      const merged = [...adminUsersCache];
      for (const u of r.users) {
        if (!seen.has(u.id)) {
          seen.add(u.id);
          merged.push(u);
        }
      }
      adminUsersCache = merged;
      adminTotal = r.total;
      adminPage = r.page;
      return render();
    } finally {
      adminLoading = false;
    }
  }

  if (act === 'admaddsong') {
    const r = await call(window.api.admin.addSong, {
      title: val('#adm-title'),
      artist: val('#adm-artist'),
      album: val('#adm-album'),
      dur: val('#adm-dur')
    });
    if (r.ok) {
      catalog = await window.api.songs.catalog();
      toast('Música adicionada ao catálogo global.');
      go('admin');
    } else if (!r.expired) {
      toast(r.err || 'Não foi possível adicionar a música.');
    }
  }
});

document.addEventListener('submit', (e) => e.preventDefault());

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#modal').classList.contains('hidden')) closeModal();
});

(async () => {
  const caps = await window.api.auth.capabilities();
  canRemember = caps?.canPersist === true;

  const res = await window.api.auth.session();
  if (res.ok) enterApp(res.user);
  else renderAuth(false);
})();
