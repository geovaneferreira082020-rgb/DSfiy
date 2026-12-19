function httpsUrl(name) {
  let url;
  try {
    url = new URL(process.env[name]);
  } catch {
    throw new Error(`${name} ausente ou inválida`);
  }
  if (url.protocol !== 'https:') throw new Error(`${name} precisa usar https`);
  return url;
}

const apiUrl = httpsUrl('DSFIY_API_URL');
const updateUrl = httpsUrl('DSFIY_UPDATE_URL');

module.exports = {
  appId: 'com.dsfiy.app',
  productName: 'DSfiy',
  asar: true,
  forceCodeSigning: process.env.DSFIY_REQUIRE_SIGNING === '1',
  afterPack: './scripts/fuses.js',
  extraMetadata: {
    dsfiyApiUrl: apiUrl.origin
  },
  files: [
    'main.js',
    'preload.js',
    'index.html',
    'styles.css',
    'renderer.js',
    'songs.json',
    'assets/**/*'
  ],
  publish: [
    {
      provider: 'generic',
      url: updateUrl.href
    }
  ],
  win: {
    target: 'nsis'
  },
  linux: {
    target: 'AppImage',
    category: 'Audio',
    executableName: 'dsfiy'
  }
};
