'use strict';

const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { app, BrowserWindow, ipcMain, protocol, session, shell } = require('electron');

// Constants
const APP_SCHEME = 'app';
const APP_HOST = 'kiran-relief';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const SESSION_PARTITION = 'persist:kiran-relief';

const BACKEND_HOST = '127.0.0.1';
const PREFERRED_BACKEND_PORT = 8000;
const FALLBACK_PORT_END = 8010;
const MAX_PORT_ATTEMPTS = 8;
const DEV_UI_URL = 'http://127.0.0.1:5173';
const HEALTH_POLL_INTERVAL_MS = 300;
const HEALTH_TIMEOUT_MS = 45000;

const IS_DEV = !app.isPackaged && (process.argv.includes('--dev') || process.env.KIRAN_DEV === '1');
const IS_SMOKE_TEST = process.argv.includes('--smoke-test');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PACKAGED_FRONTEND_DIR = path.join(process.resourcesPath, 'frontend');
const FRONTEND_DIST_DIR = app.isPackaged
  ? PACKAGED_FRONTEND_DIR
  : path.join(PROJECT_ROOT, 'frontend', 'dist');
const PACKAGED_BACKEND_EXE = path.join(process.resourcesPath, 'backend', 'KiranBackend', 'KiranBackend.exe');
const VENV_PYTHON_WIN = path.join(PROJECT_ROOT, '.venv', 'Scripts', 'python.exe');
const VENV_PYTHON_POSIX = path.join(PROJECT_ROOT, '.venv', 'bin', 'python');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
};

// MUST be called before app.whenReady() for IndexedDB, Fetch API, CORS & secure context support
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

// Runtime state
let backendPort = PREFERRED_BACKEND_PORT;
let backendUrl = `http://${BACKEND_HOST}:${backendPort}`;
let healthUrl = `${backendUrl}/api/health`;
let splashWindow = null;
let mainWindow = null;
let backendProcess = null;
let ownsBackend = false;
let isShuttingDown = false;
let backendLogStream = null;
let currentStatus = {
  phase: 'starting',
  message: 'Initializing KIRAN AI 3D RELIEF…',
  error: null,
  backendReused: false,
  apiBaseUrl: backendUrl,
  backendPort,
  uiOrigin: IS_DEV ? DEV_UI_URL : APP_ORIGIN,
};

function setBackendPort(port) {
  backendPort = port;
  backendUrl = `http://${BACKEND_HOST}:${port}`;
  healthUrl = `${backendUrl}/api/health`;
  setStatus({ apiBaseUrl: backendUrl, backendPort });
}

function setStatus(patch) {
  currentStatus = { ...currentStatus, ...patch };
  for (const win of [splashWindow, mainWindow]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('kiran:status', currentStatus);
    }
  }
}

function getLogFilePath() {
  const logDir = path.join(app.getPath('userData'), 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  return path.join(logDir, 'backend.log');
}

function writeDesktopLog(line) {
  try {
    if (!backendLogStream) {
      backendLogStream = fs.createWriteStream(getLogFilePath(), { flags: 'a' });
    }
    backendLogStream.write(`[${new Date().toISOString()}] ${line}\n`);
  } catch {
    // Non-fatal logging failure
  }
}

function locatePythonExecutable() {
  if (process.platform === 'win32' && fs.existsSync(VENV_PYTHON_WIN)) {
    return VENV_PYTHON_WIN;
  }
  if (fs.existsSync(VENV_PYTHON_POSIX)) {
    return VENV_PYTHON_POSIX;
  }
  return null;
}

function isPortOpen(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
}

function isPortFreeOnLoopback(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen({ host: BACKEND_HOST, port, exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

function getEphemeralPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen({ host: BACKEND_HOST, port: 0, exclusive: true }, () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      server.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error('OS did not assign an ephemeral port on 127.0.0.1'));
      });
    });
  });
}

async function selectCandidatePort(excludedPorts) {
  // 1. Always prefer port 8000 if not excluded and actually bindable
  if (!excludedPorts.has(PREFERRED_BACKEND_PORT)) {
    const open = await isPortOpen(BACKEND_HOST, PREFERRED_BACKEND_PORT, 400);
    if (!open && (await isPortFreeOnLoopback(PREFERRED_BACKEND_PORT))) {
      return PREFERRED_BACKEND_PORT;
    }
  }
  // 2. Deterministic fallback range 8001-8010
  for (let p = PREFERRED_BACKEND_PORT + 1; p <= FALLBACK_PORT_END; p++) {
    if (excludedPorts.has(p)) continue;
    const open = await isPortOpen(BACKEND_HOST, p, 300);
    if (!open && (await isPortFreeOnLoopback(p))) {
      return p;
    }
  }
  // 3. OS-assigned ephemeral loopback port
  for (let i = 0; i < 8; i++) {
    const p = await getEphemeralPort();
    if (!excludedPorts.has(p)) {
      return p;
    }
  }
  throw new Error('Could not find any available local TCP port on 127.0.0.1.');
}

function probeKiranHealth(targetHealthUrl = healthUrl, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(targetHealthUrl, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (body.length < 4096) body += chunk;
      });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve({ healthy: false, isKiran: false });
          return;
        }
        try {
          const json = JSON.parse(body);
          const isKiran = json && json.status === 'ok' && json.app === 'KIRAN AI 3D RELIEF';
          resolve({ healthy: isKiran, isKiran, data: json });
        } catch {
          resolve({ healthy: false, isKiran: false });
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ healthy: false, isKiran: false });
    });
    req.on('error', () => resolve({ healthy: false, isKiran: false }));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForBackendHealth(targetHealthUrl, timeoutMs = HEALTH_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (backendProcess && backendProcess.exitCode !== null && ownsBackend) {
      const err = new Error(
        `FastAPI backend exited unexpectedly (code ${backendProcess.exitCode}). Check logs in ${getLogFilePath()}.`
      );
      err.earlyExit = true;
      throw err;
    }
    const probe = await probeKiranHealth(targetHealthUrl, 1200);
    if (probe.healthy) {
      return probe;
    }
    await sleep(HEALTH_POLL_INTERVAL_MS);
  }
  throw new Error(
    `Backend did not become healthy within ${Math.round(timeoutMs / 1000)} seconds at ${targetHealthUrl}. Check logs in ${getLogFilePath()}.`
  );
}

async function startOrReuseBackend() {
  setStatus({ phase: 'starting', message: 'Checking local AI backend status…', error: null });

  // 1. Check if preferred port 8000 already hosts a healthy KIRAN backend (never kill unrelated apps)
  const preferredOccupied = await isPortOpen(BACKEND_HOST, PREFERRED_BACKEND_PORT, 500);
  if (preferredOccupied && process.env.KIRAN_FORCE_NEW_BACKEND !== '1') {
    const preferredHealthUrl = `http://${BACKEND_HOST}:${PREFERRED_BACKEND_PORT}/api/health`;
    const probe = await probeKiranHealth(preferredHealthUrl, 1500);
    if (probe.healthy) {
      ownsBackend = false;
      backendProcess = null;
      setBackendPort(PREFERRED_BACKEND_PORT);
      writeDesktopLog(`Reusing already-running KIRAN AI 3D RELIEF backend on ${backendUrl} (not owned).`);
      setStatus({
        phase: 'ready',
        message: 'Connected to existing local AI backend.',
        backendReused: true,
      });
      return;
    }
    writeDesktopLog(
      `Port ${PREFERRED_BACKEND_PORT} is occupied by another application (leaving it untouched). Selecting an available alternative port automatically.`
    );
  }

  // 2. Determine backend command (packaged KiranBackend.exe vs dev .venv Python)
  let spawnCmd = null;
  let spawnCwd = PROJECT_ROOT;

  if (app.isPackaged) {
    if (!fs.existsSync(PACKAGED_BACKEND_EXE)) {
      throw new Error(
        `Packaged AI backend executable is missing at ${PACKAGED_BACKEND_EXE}. Please reinstall KIRAN AI 3D RELIEF.`
      );
    }
    spawnCmd = PACKAGED_BACKEND_EXE;
    spawnCwd = path.dirname(PACKAGED_BACKEND_EXE);
  } else {
    const pythonExe = locatePythonExecutable();
    if (!pythonExe) {
      throw new Error(
        `Python virtual environment not found at ${VENV_PYTHON_WIN}. Run scripts/setup.ps1 in the project folder first.`
      );
    }
    spawnCmd = pythonExe;
    spawnCwd = PROJECT_ROOT;
  }

  const allowedOrigin = IS_DEV ? DEV_UI_URL : APP_ORIGIN;
  const triedPorts = new Set();
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_PORT_ATTEMPTS; attempt++) {
    let selectedPort;
    try {
      selectedPort = await selectCandidatePort(triedPorts);
    } catch (err) {
      lastError = err;
      break;
    }
    triedPorts.add(selectedPort);
    setBackendPort(selectedPort);

    const spawnArgs = app.isPackaged
      ? []
      : ['-m', 'uvicorn', 'backend.app.main:app', '--host', BACKEND_HOST, '--port', String(selectedPort), '--workers', '1'];

    const env = {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      HOST: BACKEND_HOST,
      PORT: String(selectedPort),
      KIRAN_PORT: String(selectedPort),
      ALLOWED_ORIGINS: allowedOrigin,
      ENABLE_PUBLIC_MODEL_DOWNLOADS: 'false',
      EXPOSE_HARDWARE_DETAILS: 'false',
      TRUST_PROXY_HEADERS: 'false',
    };

    if (app.isPackaged) {
      // Store persistent user data outside Program Files; allow explicit env override for isolated testing
      const defaultDataDir = path.join(app.getPath('userData'), 'data');
      env.KIRAN_DATA_DIR = (process.env.KIRAN_DATA_DIR || '').trim() || defaultDataDir;
      fs.mkdirSync(env.KIRAN_DATA_DIR, { recursive: true });

      const defaultModelsDir = path.join(
        process.env.LOCALAPPDATA || app.getPath('userData'),
        'KiranAI3DRelief',
        'models'
      );
      env.KIRAN_MODELS_DIR = (process.env.KIRAN_MODELS_DIR || '').trim() || defaultModelsDir;
      fs.mkdirSync(env.KIRAN_MODELS_DIR, { recursive: true });
    }

    const msg =
      selectedPort === PREFERRED_BACKEND_PORT
        ? `Starting local FastAPI AI engine on 127.0.0.1:${selectedPort}…`
        : `Port ${PREFERRED_BACKEND_PORT} busy — starting local AI engine on 127.0.0.1:${selectedPort}…`;
    setStatus({ phase: 'starting', message: msg, error: null });
    writeDesktopLog(
      `[attempt ${attempt}/${MAX_PORT_ATTEMPTS}] Spawning backend on ${backendUrl}: ${spawnCmd} ${spawnArgs.join(' ')} (cwd=${spawnCwd}, dataDir=${env.KIRAN_DATA_DIR || 'default:backend/data'})`
    );

    const child = spawn(spawnCmd, spawnArgs, {
      cwd: spawnCwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    backendProcess = child;
    ownsBackend = true;

    child.stdout.on('data', (buf) => {
      writeDesktopLog(`[stdout] ${buf.toString('utf8').trimEnd()}`);
    });
    child.stderr.on('data', (buf) => {
      writeDesktopLog(`[stderr] ${buf.toString('utf8').trimEnd()}`);
    });
    child.on('error', (err) => {
      writeDesktopLog(`[error] Failed to spawn backend: ${err.message}`);
    });
    child.on('exit', (code, signal) => {
      writeDesktopLog(`[exit] Backend on port ${selectedPort} exited (code=${code}, signal=${signal})`);
      if (backendProcess === child) {
        backendProcess = null;
      }
    });

    try {
      setStatus({ phase: 'starting', message: `Waiting for AI backend health check on 127.0.0.1:${selectedPort}…`, error: null });
      await waitForBackendHealth(healthUrl, HEALTH_TIMEOUT_MS);
      setStatus({
        phase: 'ready',
        message: `AI backend ready on 127.0.0.1:${selectedPort}.`,
        backendReused: false,
      });
      return;
    } catch (err) {
      lastError = err;
      writeDesktopLog(`[attempt ${attempt}/${MAX_PORT_ATTEMPTS}] Failed on port ${selectedPort}: ${err.message}`);
      await stopOwnedBackend();
      if (!err.earlyExit) {
        // Non-bind failure (e.g. timeout) — stop retrying endlessly
        break;
      }
    }
  }

  const triedList = Array.from(triedPorts).join(', ') || 'none';
  throw new Error(
    `Could not start the local AI backend after trying port(s): ${triedList}. ${lastError ? lastError.message : ''}`
  );
}

function stopOwnedBackend() {
  if (!ownsBackend || !backendProcess) {
    return Promise.resolve();
  }
  const child = backendProcess;
  const pid = child.pid;
  ownsBackend = false;
  backendProcess = null;

  if (!pid || child.exitCode !== null) {
    return Promise.resolve();
  }

  writeDesktopLog(`Stopping owned backend process tree (PID ${pid})…`);

  return new Promise((resolve) => {
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      resolve();
    };

    child.once('exit', done);

    // Attempt graceful shutdown first
    try {
      child.kill('SIGTERM');
    } catch {
      // Fall through to Windows process-tree cleanup
    }

    // Fallback: terminate process tree ONLY for the child PID owned by Electron
    const timer = setTimeout(() => {
      if (child.exitCode === null) {
        if (process.platform === 'win32') {
          const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          });
          killer.once('exit', done);
          killer.once('error', done);
        } else {
          try {
            child.kill('SIGKILL');
          } catch {
            // Already gone
          }
          done();
        }
      } else {
        done();
      }
    }, 2500);

    timer.unref();
  });
}

function resolveDistFile(requestUrl) {
  let parsed;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${APP_SCHEME}:` || parsed.hostname !== APP_HOST) {
    return null;
  }

  let relPath = decodeURIComponent(parsed.pathname || '/');
  if (relPath === '/' || relPath === '') {
    relPath = '/index.html';
  }

  // Strip leading slashes and resolve strictly within FRONTEND_DIST_DIR
  const safeRel = relPath.replace(/^\/+/, '');
  const rootResolved = path.resolve(FRONTEND_DIST_DIR);
  let target = path.resolve(rootResolved, safeRel);

  // Path traversal protection
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    return null;
  }

  // SPA fallback for client-side routes without file extensions
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    if (!path.extname(safeRel)) {
      target = path.join(rootResolved, 'index.html');
    } else {
      return null;
    }
  }

  return fs.existsSync(target) ? target : null;
}

function registerSessionHandlers(desktopSession) {
  // Custom app://kiran-relief protocol handler scoped to persist:kiran-relief session
  desktopSession.protocol.handle(APP_SCHEME, async (request) => {
    const filePath = resolveDistFile(request.url);
    if (!filePath) {
      return new Response('Not Found', { status: 404 });
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.promises.readFile(filePath);
    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // Dynamic Content Security Policy permitting only the actually selected local backend origin
  desktopSession.webRequest.onHeadersReceived((details, callback) => {
    const url = details.url || '';
    if (url.startsWith(APP_ORIGIN) || url.startsWith(DEV_UI_URL)) {
      const apiOrigin = backendUrl;
      const cspDev =
        `default-src 'self' http://127.0.0.1:5173 ${apiOrigin}; ` +
        "script-src 'self' 'unsafe-inline' 'unsafe-eval' http://127.0.0.1:5173; " +
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
        "font-src 'self' data: https://fonts.gstatic.com; " +
        `img-src 'self' data: blob: ${apiOrigin} http://127.0.0.1:5173; ` +
        `connect-src 'self' blob: ${apiOrigin} http://127.0.0.1:5173 ws://127.0.0.1:5173; ` +
        "object-src 'none'; frame-ancestors 'none';";

      const cspProd =
        "default-src 'self' app://kiran-relief; " +
        "script-src 'self' app://kiran-relief; " +
        "style-src 'self' 'unsafe-inline' app://kiran-relief https://fonts.googleapis.com; " +
        "font-src 'self' data: app://kiran-relief https://fonts.gstatic.com; " +
        `img-src 'self' data: blob: app://kiran-relief ${apiOrigin}; ` +
        `connect-src 'self' blob: app://kiran-relief ${apiOrigin}; ` +
        "object-src 'none'; frame-ancestors 'none';";

      const headers = { ...(details.responseHeaders || {}) };
      headers['Content-Security-Policy'] = [IS_DEV ? cspDev : cspProd];
      callback({ responseHeaders: headers });
      return;
    }
    callback({ responseHeaders: details.responseHeaders });
  });
}

function attachWindowSecurity(win) {
  const allowedUiPrefix = IS_DEV ? DEV_UI_URL : APP_ORIGIN;

  // Deny unexpected popups; open safe HTTPS links in OS browser only
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (typeof url === 'string' && url.startsWith('https://')) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  // Block navigation to untrusted external websites
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (targetUrl.startsWith(allowedUiPrefix) || targetUrl.startsWith('file://')) {
      return;
    }
    event.preventDefault();
    if (targetUrl.startsWith('https://')) {
      shell.openExternal(targetUrl).catch(() => {});
    }
  });
}

function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 520,
    height: 360,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    center: true,
    backgroundColor: '#07080a',
    show: !IS_SMOKE_TEST,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: [`--kiran-api-url=${backendUrl}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      partition: SESSION_PARTITION,
    },
  });
  attachWindowSecurity(splashWindow);
  splashWindow.loadFile(path.join(__dirname, 'splash.html'));
  splashWindow.on('closed', () => {
    splashWindow = null;
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#07080a',
    title: 'KIRAN AI 3D RELIEF',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: [`--kiran-api-url=${backendUrl}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      partition: SESSION_PARTITION,
    },
  });

  attachWindowSecurity(mainWindow);

  const targetUrl = IS_DEV ? DEV_UI_URL : `${APP_ORIGIN}/`;
  mainWindow.loadURL(targetUrl);

  mainWindow.once('ready-to-show', () => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
    }
    if (!IS_SMOKE_TEST && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function runStartupFlow() {
  try {
    await startOrReuseBackend();

    if (IS_SMOKE_TEST) {
      // Headless verification mode: prove startup, health check, IndexedDB availability, and clean shutdown
      createMainWindow();

      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Main window load timed out')), 15000);
        mainWindow.webContents.once('did-finish-load', () => {
          clearTimeout(timeout);
          resolve();
        });
        mainWindow.webContents.once('did-fail-load', (_e, code, desc) => {
          clearTimeout(timeout);
          reject(new Error(`Renderer failed to load (${code}): ${desc}`));
        });
      });

      const check = await mainWindow.webContents.executeJavaScript(`
        (async () => {
          const bridgeOk = Boolean(window.kiranDesktop && window.kiranDesktop.apiBaseUrl === '${backendUrl}');
          const noNode = typeof require === 'undefined' && typeof process === 'undefined';
          const health = await fetch(window.kiranDesktop.apiBaseUrl + '/api/health').then(r => r.json());
          const hasIdb = typeof indexedDB !== 'undefined';
          let markerVal = null;
          if (hasIdb) {
            markerVal = await new Promise((resolve) => {
              const req = indexedDB.open('__kiran_smoke_persist__', 1);
              req.onupgradeneeded = () => req.result.createObjectStore('kv');
              req.onsuccess = () => {
                const db = req.result;
                const tx = db.transaction('kv', 'readwrite');
                const store = tx.objectStore('kv');
                const getReq = store.get('seen');
                getReq.onsuccess = () => {
                  const prev = getReq.result || null;
                  store.put('persisted-ok', 'seen');
                  tx.oncomplete = () => { db.close(); resolve(prev || 'first-write'); };
                };
              };
              req.onerror = () => resolve('error');
            });
          }
          return {
            origin: location.origin,
            title: document.title,
            bridgeOk,
            noNode,
            health,
            hasIdb,
            markerVal,
          };
        })()
      `);
      const smokePayload = JSON.stringify({
        ...check,
        apiBaseUrl: backendUrl,
        backendPort,
        ownsBackend,
        backendReused: currentStatus.backendReused,
        isPackaged: app.isPackaged,
        backendCommand: app.isPackaged ? PACKAGED_BACKEND_EXE : 'dev-venv-python',
        dataDir: app.isPackaged ? ((process.env.KIRAN_DATA_DIR || '').trim() || path.join(app.getPath('userData'), 'data')) : 'default:backend/data',
      });
      console.log('SMOKE_TEST_RESULT:', smokePayload);
      if (process.env.KIRAN_SMOKE_OUT) {
        try {
          fs.writeFileSync(process.env.KIRAN_SMOKE_OUT, smokePayload, 'utf8');
        } catch {
          // Non-fatal
        }
      }
      isShuttingDown = true;
      await stopOwnedBackend();
      app.exit(0);
      return;
    }

    if (!mainWindow) {
      createMainWindow();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    writeDesktopLog(`Startup failed: ${message}`);
    setStatus({
      phase: 'error',
      message: 'Could not start the local AI backend.',
      error: message,
    });
    if (IS_SMOKE_TEST) {
      console.error('SMOKE_TEST_ERROR:', message);
      isShuttingDown = true;
      await stopOwnedBackend();
      app.exit(1);
    }
  }
}

// IPC handlers (strictly validated)
ipcMain.handle('kiran:get-status', () => currentStatus);

ipcMain.handle('kiran:open-external', async (_event, url) => {
  if (typeof url !== 'string' || url.length > 2048 || !url.startsWith('https://')) {
    return false;
  }
  try {
    await shell.openExternal(url);
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('kiran:retry-startup', async () => {
  await stopOwnedBackend();
  runStartupFlow();
  return true;
});

ipcMain.handle('kiran:close-app', () => {
  app.quit();
  return true;
});

// Single-instance lock prevents duplicate desktop shells fighting over port 8000
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = mainWindow || splashWindow;
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    const desktopSession = session.fromPartition(SESSION_PARTITION);
    registerSessionHandlers(desktopSession);
    if (!IS_SMOKE_TEST) {
      createSplashWindow();
    }
    runStartupFlow();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    if (isShuttingDown) return;
    if (ownsBackend && backendProcess) {
      event.preventDefault();
      isShuttingDown = true;
      stopOwnedBackend().finally(() => {
        if (backendLogStream) {
          backendLogStream.end();
          backendLogStream = null;
        }
        app.quit();
      });
    } else if (backendLogStream) {
      backendLogStream.end();
      backendLogStream = null;
    }
  });
}
