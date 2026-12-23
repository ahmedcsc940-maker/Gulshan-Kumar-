const { app, BrowserWindow, Menu, shell } = require('electron');
const path = require('path');

const TARGET_URL = '__GK_CMS_APP_URL__';
const APP_URL = TARGET_URL.startsWith('http') ? TARGET_URL : 'http://localhost:3000/';
const ALLOWED_ORIGIN = new URL(APP_URL).origin;

let mainWindow = null;

function isSafeExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: 'M/s Gulshan Kumar — CMS Desktop',
    icon: path.join(__dirname, '..', 'gk_cms.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.loadURL(APP_URL);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url);
      if (target.origin === ALLOWED_ORIGIN) {
        return { action: 'allow' };
      }
      if (isSafeExternalUrl(url)) {
        void shell.openExternal(url);
      }
    } catch {
      // ignore invalid URLs
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      const target = new URL(url);
      if (
        target.origin !== ALLOWED_ORIGIN &&
        target.hostname !== 'accounts.google.com' &&
        !target.hostname.endsWith('.firebaseapp.com')
      ) {
        event.preventDefault();
        if (isSafeExternalUrl(url)) {
          void shell.openExternal(url);
        }
      }
    } catch {
      event.preventDefault();
    }
  });

  const template = [
    {
      label: 'GK CMS',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => mainWindow && mainWindow.reload() },
        { label: 'Back', accelerator: 'Alt+Left', click: () => mainWindow && mainWindow.webContents.canGoBack() && mainWindow.webContents.goBack() },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
