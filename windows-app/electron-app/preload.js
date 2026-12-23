const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('gkDesktopEnv', {
  isElectronDesktop: true,
  platform: 'win32',
});
