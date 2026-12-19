const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  songs: {
    catalog: () => ipcRenderer.invoke('songs:catalog')
  },
  auth: {
    capabilities: () => ipcRenderer.invoke('auth:capabilities'),
    session: () => ipcRenderer.invoke('auth:session'),
    login: (identifier, password, remember) =>
      ipcRenderer.invoke('auth:login', { identifier, password, remember }),
    register: (username, name, email, password, inviteCode) =>
      ipcRenderer.invoke('auth:register', { username, name, email, password, inviteCode }),
    logout: () => ipcRenderer.invoke('auth:logout')
  },
  user: {
    update: (patch) => ipcRenderer.invoke('user:update', patch)
  },
  likes: {
    toggle: (songId) => ipcRenderer.invoke('likes:toggle', { songId })
  },
  playlists: {
    create: (name, songIds = []) => ipcRenderer.invoke('playlists:create', { name, songIds }),
    delete: (id) => ipcRenderer.invoke('playlists:delete', { id })
  },
  local: {
    getLinks: () => ipcRenderer.invoke('local:getLinks'),
    linkAudio: (songId) => ipcRenderer.invoke('local:linkAudio', { songId })
  },
  admin: {
    users: (page = 0) => ipcRenderer.invoke('admin:users', { page }),
    delUser: (id) => ipcRenderer.invoke('admin:delUser', { id }),
    addSong: (song) => ipcRenderer.invoke('admin:addSong', song)
  }
});
