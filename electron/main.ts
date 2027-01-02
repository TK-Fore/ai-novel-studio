/**
 * Electron 主进程入口 —— AI 小说工坊桌面壳（替代旧 `src-tauri/`）。
 *
 * 职责：
 * 1. 注册特权 scheme `app://` 并托管 `apps/dream-shell/dist`（`electron/protocol.ts`，每个响应带 CSP）；
 * 2. 打开主窗口（1360×900，minWidth 980 / minHeight 640），强隔离 `webPreferences`；
 * 3. 打开 userData 下的 `workspace.sqlite3`（`http.ts` 的 HTTP 代理 / `secrets.ts` 的 safeStorage 目录都在这里）；
 * 4. 注册五组 IPC 通道（workspace / worldtree / secrets / http / updater）；
 * 5. 导航与弹窗拦截：`will-navigate` 只放行自己的 origin；`window.open` 一律 deny；
 *    外链只经 `updater.openDownload()` → `shell.openExternal`，且只允许本仓库 Releases 前缀。
 *
 * 安全基线（不可放宽，安全方案同源）：
 *   `contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true`
 *   —— preload 是唯一桥梁，且只暴露白名单函数（见 `preload.ts`）。
 *
 * 环境变量（只用于开发 / 冒烟测试，生产包不设）：
 *   - `NOVEL_USER_DATA`：把 userData 改到指定目录（冒烟用隔离目录，不污染真实用户数据）；
 *   - `ELECTRON_DEV_URL`：设为 Vite dev server 地址时，窗口加载该地址且 CSP 切到宽松版。
 */

import { app, BrowserWindow, protocol, safeStorage, session, shell } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from './db/index.js';
import { isAllowedDownloadUrl } from './updater.js';
import { HttpProxy } from './http.js';
import { SecretStore, SafeStorageBackend, type SafeStorageLike } from './secrets.js';
import { registerWorkspaceIpc } from './ipc/workspace.js';
import { registerWorldtreeIpc } from './ipc/worldtree.js';
import { registerSecretsIpc } from './ipc/secrets.js';
import { registerHttpIpc } from './ipc/http.js';
import { registerUpdaterIpc } from './ipc/updater.js';
import { registerWindowIpc } from './ipc/window.js';
import {
  APP_HOST,
  APP_ORIGIN,
  APP_SCHEME,
  buildFileResponse,
  DEV_CSP,
  PROD_CSP,
} from './protocol.js';

/** 窗口标题与尺寸（FR-09：默认 1440×900，最小 1024×680）。 */
export const WINDOW_TITLE = 'AI 小说工坊 · 创作台';
export const WINDOW_WIDTH = 1440;
export const WINDOW_HEIGHT = 900;
export const WINDOW_MIN_WIDTH = 1024;
export const WINDOW_MIN_HEIGHT = 680;

/** 应用标识（与 electron-builder appId、旧 Tauri identifier 一致）。 */
export const APP_ID = 'com.ainovelstudio.desktop';

/**
 * 渲染进程的 webPreferences（安全基线）：三件套 + webSecurity。
 * sandbox: true —— preload 内只能 require('electron') 的 ipcRenderer / contextBridge（已够用）。
 */
export const SAFE_WEB_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  spellcheck: false,
} as const;

/**
 * 定位渲染层构建产物目录（apps/dream-shell/dist）。
 *
 * 两种运行形态：
 * - 打包后：`app.getAppPath()` = `…/resources/app.asar` → `appPath/apps/dream-shell/dist`；
 * - 开发态 `electron electron/dist/main.cjs`：`app.getAppPath()` = `<repo>/electron/dist`
 *   → 需要上跳两级（`electron/dist` → `electron` → repo）。
 * 逐个候选判断 index.html 是否存在，取第一个存在的；都不存在回退到打包形态的路径（报错更直观）。
 */
function distRoot(): string {
  const appPath = app.getAppPath();
  const candidates = [
    join(appPath, 'apps', 'dream-shell', 'dist'),
    join(appPath, '..', '..', 'apps', 'dream-shell', 'dist'),
    join(process.cwd(), 'apps', 'dream-shell', 'dist'),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, 'index.html'))) return dir;
  }
  return candidates[0]!;
}

/** 读取 `ELECTRON_DEV_URL`（空串视为未设）。 */
function devUrl(): string {
  const raw = process.env.ELECTRON_DEV_URL;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : '';
}

/**
 * 是否允许当前 URL 在窗口内导航：
 * - 生产：只允许 `app://novel/`（同 origin）；
 * - dev：额外允许 dev server 的 origin（`ELECTRON_DEV_URL` 的 origin）。
 */
export function isAllowedInWindowNavigation(rawUrl: string, devOrigin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === `${APP_SCHEME}:` && parsed.host === APP_HOST) return true;
  if (devOrigin) {
    try {
      const dev = new URL(devOrigin);
      return parsed.origin === dev.origin;
    } catch {
      return false;
    }
  }
  return false;
}

/** 是否是允许在系统浏览器打开的外链。 */
export function isExternalLinkAllowed(rawUrl: string): boolean {
  return isAllowedDownloadUrl(rawUrl);
}

let mainWindow: BrowserWindow | null = null;
let db: Database | null = null;
let httpProxy: HttpProxy | null = null;

function openDatabase(): Database {
  const dir = app.getPath('userData');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'workspace.sqlite3');
  return Database.open(file);
}

function createSecretStore(): SecretStore {
  const dir = join(app.getPath('userData'), 'secrets');
  // safeStorage 只在 app ready 后可调用；这里是 lazy 工厂，handler 调用时已就绪。
  const storage: SafeStorageLike = {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    getSelectedStorageBackend: () => safeStorage.getSelectedStorageBackend(),
    encryptString: (plain: string) => safeStorage.encryptString(plain),
    decryptString: (encrypted: Buffer) => safeStorage.decryptString(encrypted),
  };
  return new SecretStore(new SafeStorageBackend({ dir, storage }));
}

/** 注册 `app://` 特权 scheme（必须在 app ready 之前调用）。 */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

/** app ready 后：协议 handler + 窗口。 */
export function startApplication(): void {
  const dev = devUrl();
  const devCsp = Boolean(dev);
  const root = distRoot();

  protocol.handle(APP_SCHEME, (request) => {
    // 只接受 app://novel/...（其它 host 一律 403）；dev 模式下 CSP 切宽松版。
    try {
      const parsed = new URL(request.url);
      if (parsed.host !== APP_HOST) {
        return new Response('Forbidden', { status: 403, headers: { 'X-Content-Type-Options': 'nosniff' } });
      }
      return buildFileResponse(root, parsed.pathname, {
        csp: devCsp ? DEV_CSP : PROD_CSP,
        method: request.method,
      });
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
  });

  // 会话级兜底：任何网站在本应用里都不许擅自要权限（摄像头 / 麦克风 / 通知…）。
  try {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  } catch {
    /* 极少数环境拿不到 defaultSession：不阻断启动 */
  }

  registerWorkspaceIpc(() => {
    if (!db) throw new Error('数据库未就绪');
    return db;
  });
  registerWorldtreeIpc(() => {
    if (!db) throw new Error('数据库未就绪');
    return db;
  });
  registerSecretsIpc(() => createSecretStore());
  httpProxy = new HttpProxy();
  registerHttpIpc(httpProxy);
  registerUpdaterIpc();
  registerWindowIpc(() => mainWindow);

  mainWindow = createMainWindow({ devUrl: dev, devCsp });

  mainWindow.on('closed', () => {
    mainWindow = null;
    httpProxy?.abortAll();
  });

  // 窗口全关就退出（macOS 也退出：单窗口应用，后台常驻没有意义）。
  app.on('window-all-closed', () => {
    app.quit();
  });
}

function createMainWindow(options: { devUrl: string; devCsp: boolean }): BrowserWindow {
  const win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    minWidth: WINDOW_MIN_WIDTH,
    minHeight: WINDOW_MIN_HEIGHT,
    title: WINDOW_TITLE,
    backgroundColor: '#111318',
    show: false,
    autoHideMenuBar: true,
    // FR-09：macOS 隐藏标题栏并留交通灯位；Windows/Linux 无边框 + 顶栏自绘窗口按钮
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 13 } }
      : { frame: false }),
    webPreferences: {
      ...SAFE_WEB_PREFERENCES,
      preload: join(__dirname, 'preload.cjs'),
    },
  });

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });

  const devOrigin = options.devUrl ? new URL(options.devUrl).origin : '';

  // 导航拦截：除自己的 origin / dev server origin，一律不许在窗口里跳（防止被内容劫持到外站）。
  win.webContents.on('will-navigate', (details) => {
    if (!isAllowedInWindowNavigation(details.url, devOrigin)) {
      details.preventDefault();
    }
  });
  win.webContents.on('will-redirect', (details) => {
    if (!isAllowedInWindowNavigation(details.url, devOrigin)) {
      details.preventDefault();
    }
  });

  // 新窗口一律拒绝；需要打开外链的地方只走主进程受控的 openExternal（见 updater.openDownload）。
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // 子框架导航：越出白名单且属于外链就直接拦下，外链只走 shell.openExternal 白名单。
  win.webContents.on('will-frame-navigate', (details) => {
    if (!isAllowedInWindowNavigation(details.url, devOrigin) && isExternalLinkAllowed(details.url)) {
      details.preventDefault();
      void shell.openExternal(details.url);
    }
  });

  // 权限请求一律拒绝（摄像头 / 麦克风 / 地理位置 / 通知都不需要）。
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  if (options.devUrl) {
    void win.loadURL(options.devUrl);
  } else {
    void win.loadURL(`${APP_ORIGIN}/index.html`);
  }

  return win;
}

/* ================= app 生命周期 ================= */

// 冒烟 / 测试用的隔离数据目录：必须在 ready 之前 setPath。
const overrideUserData = process.env.NOVEL_USER_DATA;
if (typeof overrideUserData === 'string' && overrideUserData.trim()) {
  try {
    app.setPath('userData', overrideUserData.trim());
  } catch {
    /* 路径非法：退回默认 userData */
  }
}

registerAppScheme();

// 单实例锁：第二次启动直接聚焦已有窗口（避免两个进程同写一个 SQLite）。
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

  app.whenReady().then(() => {
    try {
      db = openDatabase();
    } catch (err) {
      console.error('[main] 打开本地数据库失败：', err);
      throw err;
    }
    startApplication();
  });

  app.on('before-quit', () => {
    httpProxy?.abortAll();
    try {
      db?.close();
    } catch {
      /* 已关闭 */
    }
    db = null;
  });
}