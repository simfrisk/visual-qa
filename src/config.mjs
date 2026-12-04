// @ts-check
import { readFile } from 'node:fs/promises';

/** @typedef {import('../types/index.d.ts').Config} Config */

/** Read config.json from the repo root. @returns {Promise<Config>} */
export async function loadConfig() {
  const url = new URL('../config.json', import.meta.url);
  return JSON.parse(await readFile(url, 'utf8'));
}
