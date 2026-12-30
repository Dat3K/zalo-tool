import packageJson from '../package.json';
import type { BatchSettings } from '../shared/types';

interface ZaloToolPackageConfig {
  version: string;
  zaloTool?: {
    updateUrl?: string;
    updatePublicKey?: string;
  };
}

const packageConfig = packageJson as ZaloToolPackageConfig;

export const APP_VERSION = packageConfig.version;
export const APP_NAME = 'zalo-tool';
export const DEFAULT_PORT = 43117;

// Update feed settings are baked from package.json at build time; env vars override for dev/testing.
export const UPDATE_MANIFEST_URL = (
  process.env.ZALOTOOL_UPDATE_URL ??
  packageConfig.zaloTool?.updateUrl ??
  ''
).trim();
export const UPDATE_PUBLIC_KEY = (
  process.env.ZALOTOOL_UPDATE_PUBLIC_KEY ??
  packageConfig.zaloTool?.updatePublicKey ??
  ''
).trim();

export const DEFAULT_BATCH_SETTINGS: BatchSettings = {
  delayMinSec: 15,
  delayMaxSec: 30,
  pauseEvery: 25,
  pauseMinSec: 3,
};

export const DEFAULT_COOLDOWN_MS = 15 * 60_000;

export const RATE_LIMIT_MAX_RETRIES = 3;
export const RATE_LIMIT_CONSECUTIVE_LIMIT = 3;
export const RATE_LIMIT_RETRY_DELAY_MS = 5_000;

export const MAX_IMPORT_ROWS = 5000;
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
