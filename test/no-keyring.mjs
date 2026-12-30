// On a Linux computer without a keyring, the app must refuse to save a key, and say what to do.
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';

const { _electron } = createRequire(import.meta.url)('playwright');
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-data-'));
const app = await _electron.launch({ executablePath: process.argv[2], args: [], env: { ...process.env, HARNESS_DATA: data } });
try {
  const page = await app.firstWindow();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('OpenRouter key').fill('sk-window-test');
  await page.getByLabel('OpenRouter key').press('Enter');
  await page.getByText(/not saved.*keyring/).waitFor();
  assert.doesNotMatch(await fs.readFile(path.join(data, 'settings.json'), 'utf8').catch(() => ''), /sk-window-test|openrouter/);
  console.log('Refused.');
} finally { await app.close(); }
