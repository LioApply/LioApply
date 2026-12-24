#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function isTruthyEnv(name, env = process.env) {
  const value = (env[name] || '').trim().toLowerCase();
  return value === '1' || value === 'true';
}

function shouldSkipBrowserInstall(env = process.env, options = {}) {
  if (
    isTruthyEnv('CI', env) ||
    isTruthyEnv('LIOAPPLY_SKIP_BROWSER_DOWNLOAD', env) ||
    isTruthyEnv('PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD', env) ||
    Boolean((env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || '').trim())
  ) {
    return true;
  }

  // Skip during local repo development (`pnpm install` in git checkout).
  const repoRoot = options.repoRoot || path.resolve(__dirname, '..');
  return fs.existsSync(path.resolve(repoRoot, '.git'));
}

function hasInstalledPlaywrightChromium() {
  try {
    const { chromium } = require('playwright');
    const exe = chromium.executablePath();
    return Boolean(exe && fs.existsSync(exe));
  } catch {
    return false;
  }
}

function installPlaywrightChromium(options = {}) {
  const env = options.env || process.env;
  if (shouldSkipBrowserInstall(env, options)) {
    return;
  }

  if (hasInstalledPlaywrightChromium()) {
    return;
  }

  try {
    const playwrightCli = require.resolve('playwright/cli');
    console.log(
      '[lioapply] Installing Chromium browser for Playwright/Stagehand...',
    );
    const result = spawnSync(
      process.execPath,
      [playwrightCli, 'install', 'chromium'],
      {
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    );

    if (result.status !== 0) {
      console.warn(
        '[lioapply] Warning: Chromium browser download did not complete. Run `npx playwright install chromium` manually if you plan to use browser scraping or auto-apply.',
      );
    }
  } catch (error) {
    console.warn(
      `[lioapply] Warning: Could not run Playwright Chromium installer (${error instanceof Error ? error.message : String(error)}). Run \`npx playwright install chromium\` manually if needed.`,
    );
  }
}

if (require.main === module) {
  installPlaywrightChromium();
}

module.exports = {
  isTruthyEnv,
  shouldSkipBrowserInstall,
  hasInstalledPlaywrightChromium,
  installPlaywrightChromium,
};
