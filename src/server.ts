import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app';
import { APP_NAME, DEFAULT_COOLDOWN_MS, DEFAULT_PORT } from './defaults';
import { formatSendError } from './errors';

function isCompiled(): boolean {
  const base = path.basename(process.execPath).toLowerCase();
  return base !== 'bun' && base !== 'bun.exe';
}

function resolveDataDir(): string {
  if (process.env.ZALOTOOL_DATA_DIR) return path.resolve(process.env.ZALOTOOL_DATA_DIR);
  if (isCompiled()) return path.join(path.dirname(process.execPath), 'data');
  return path.join(process.cwd(), 'data');
}

function resolveWebDistDir(): string {
  if (isCompiled()) return path.join(import.meta.dir, 'web-dist');
  return path.join(import.meta.dir, '..', 'web-dist');
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

async function isExistingInstance(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(800) });
    if (!response.ok) return false;
    const data: unknown = await response.json();
    return typeof data === 'object' && data !== null && 'app' in data && data.app === APP_NAME;
  } catch {
    return false;
  }
}

function openBrowser(url: string): void {
  if (process.env.ZALOTOOL_NO_OPEN === '1') return;
  try {
    if (process.platform === 'win32') {
      Bun.spawn(['cmd', '/c', 'start', '', url], { stdout: 'ignore', stderr: 'ignore' });
    } else if (process.platform === 'darwin') {
      Bun.spawn(['open', url], { stdout: 'ignore', stderr: 'ignore' });
    } else {
      Bun.spawn(['xdg-open', url], { stdout: 'ignore', stderr: 'ignore' });
    }
  } catch {
    // The console URL still lets the user open the app manually.
  }
}

function showStartupError(err: unknown): void {
  const message = formatSendError(err);
  try {
    const logPath = path.join(path.dirname(process.execPath), 'zalo-tool-error.log');
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // Nothing else can report the failure if even the log cannot be written.
  }
  console.error(message);
  if (process.platform === 'win32' && isCompiled()) {
    try {
      const safeMessage = message.replace(/'/g, "''");
      const script = `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('${safeMessage}', 'Zalo Tool - Lỗi khởi động', 'OK', 'Error') | Out-Null`;
      Bun.spawnSync(['powershell', '-NoProfile', '-Command', script], { stdout: 'ignore', stderr: 'ignore' });
    } catch {
      // Message box is best-effort.
    }
  }
  process.exit(1);
}

async function main(): Promise<void> {
  const dataDir = resolveDataDir();
  const webDistDir = resolveWebDistDir();
  fs.mkdirSync(dataDir, { recursive: true });

  const mock = process.env.ZALOTOOL_MOCK_ZALO === '1';
  const requestedPortRaw = envNumber('ZALOTOOL_PORT', DEFAULT_PORT);
  const requestedPort = requestedPortRaw > 0 && requestedPortRaw <= 65535 ? Math.floor(requestedPortRaw) : DEFAULT_PORT;
  const minDelaySec = envNumber('ZALOTOOL_MIN_DELAY_SEC', 10);
  const cooldownMs = envNumber('ZALOTOOL_COOLDOWN_MS', DEFAULT_COOLDOWN_MS);

  if (await isExistingInstance(requestedPort)) {
    openBrowser(`http://127.0.0.1:${requestedPort}/`);
    return;
  }

  let shutdownHandler: (() => void) | null = null;
  const compiled = isCompiled();
  const app = createApp({
    dataDir,
    webDistDir,
    mock,
    minDelaySec,
    cooldownMs,
    onShutdown: () => shutdownHandler?.(),
    update: {
      exePath: process.execPath,
      canInstall: process.platform === 'win32' && compiled,
    },
  });

  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({ hostname: '127.0.0.1', port: requestedPort, fetch: (request) => app.fetch(request) });
  } catch (err) {
    if (await isExistingInstance(requestedPort)) {
      app.close();
      openBrowser(`http://127.0.0.1:${requestedPort}/`);
      return;
    }
    try {
      server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => app.fetch(request) });
    } catch (retryErr) {
      app.close();
      throw retryErr;
    }
  }

  const port = server.port ?? requestedPort;
  const url = `http://127.0.0.1:${port}/`;
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      server.stop(true);
    } catch {
      // Server already stopped.
    }
    try {
      app.close();
    } catch {
      // Store already closed.
    }
    process.exit(0);
  };
  shutdownHandler = shutdown;

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGBREAK', shutdown);

  console.log(`Zalo Tool đang chạy tại ${url}`);
  openBrowser(url);

  if (app.update.getState().configured) {
    void app.update.check({ silent: true });
  }

  if (process.platform === 'win32' && compiled) {
    setTimeout(() => {
      try {
        fs.rmSync(`${process.execPath}.old`, { force: true });
      } catch {
        // Best-effort cleanup of the previous executable after a successful update.
      }
    }, 10_000);
  }
}

void main().catch(showStartupError);
