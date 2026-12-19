const path = require('path');

exports.default = async function afterPack(context) {
  const fusesModule = await import('@electron/fuses');
  const { flipFuses, FuseVersion, FuseV1Options } = fusesModule.flipFuses ? fusesModule : fusesModule.default;

  const { electronPlatformName: platform, appOutDir, packager } = context;

  const executables = {
    win32: `${packager.appInfo.productFilename}.exe`,
    linux: packager.executableName
  };

  const executable = executables[platform];
  if (!executable) {
    throw new Error(`Plataforma sem suporte no hook de fuses: ${platform}`);
  }

  await flipFuses(path.join(appOutDir, executable), {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true
  });
};
