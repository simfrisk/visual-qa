// @ts-check
/**
 * Thin client for the Browserhand REST API (every route in the blueprint, 4.1).
 * Auth header is `x-jwt: Bearer <service access token>`, not Authorization.
 * The token is never logged, never put in an error message, never written to disk.
 */
import { readFile } from 'node:fs/promises';

/** @typedef {import('../types/index.d.ts').Snapshot} Snapshot */

export class BrowserhandError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [status]
   */
  constructor(code, message, status) {
    super(message);
    this.name = 'BrowserhandError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Read the token from BROWSERHAND_TOKEN, else from the file named by
 * BROWSERHAND_TOKEN_FILE. A file may hold the bare token or a JSON object
 * with a token field. Returns the bare token without any "Bearer " prefix.
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<string>}
 */
export async function loadToken(env = process.env) {
  let raw = env.BROWSERHAND_TOKEN;
  if (!raw && env.BROWSERHAND_TOKEN_FILE) {
    try {
      raw = await readFile(env.BROWSERHAND_TOKEN_FILE, 'utf8');
    } catch {
      throw new BrowserhandError('no_token', 'could not read the file named by BROWSERHAND_TOKEN_FILE');
    }
  }
  raw = (raw ?? '').trim();
  if (!raw) throw new BrowserhandError('no_token', 'set BROWSERHAND_TOKEN or BROWSERHAND_TOKEN_FILE');
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      raw = String(obj.token ?? obj.accessToken ?? obj.access_token ?? obj.serviceAccessToken ?? '').trim();
    } catch {
      throw new BrowserhandError('no_token', 'the token file looks like JSON but does not parse');
    }
  }
  raw = raw.replace(/^Bearer\s+/i, '');
  if (!raw) throw new BrowserhandError('no_token', 'the token file has no token field');
  return raw;
}

/**
 * @typedef {{ baseUrl: string, token: string, fetchImpl?: typeof fetch,
 *   sleep?: (ms: number) => Promise<void>, retryDelayMs?: number, requestTimeoutMs?: number }} ClientOptions
 */

/** @param {number} ms */
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {ClientOptions} opts
 */
export function createClient(opts) {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? realSleep;
  const retryDelayMs = opts.retryDelayMs ?? 10000;
  const timeout = opts.requestTimeoutMs ?? 60000;

  /**
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body]
   * @param {{ binary?: boolean, timeoutMs?: number }} [o]
   * @returns {Promise<any>}
   */
  async function call(method, path, body, o = {}) {
    /** @type {Record<string, string>} */
    const headers = { 'x-jwt': `Bearer ${opts.token}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await doFetch(base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(o.timeoutMs ?? timeout),
      });
    } catch {
      throw new BrowserhandError('network', 'could not reach Browserhand');
    }
    if (res.status === 401) throw new BrowserhandError('unauthorized', 'unauthorized from Browserhand', 401);
    if (!res.ok) {
      /** @type {any} */
      let parsed = null;
      try {
        parsed = await res.json();
      } catch {
        // not JSON, fall through
      }
      const code = String(parsed?.error?.code ?? `http_${res.status}`);
      const message = String(parsed?.error?.message ?? res.statusText ?? 'request failed').slice(0, 300);
      throw new BrowserhandError(code, message, res.status);
    }
    if (o.binary) return Buffer.from(await res.arrayBuffer());
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  }

  return {
    /**
     * @param {{ width: number, height: number }} viewport
     * @param {number} [timeoutMs]
     * @returns {Promise<{ sessionId: string }>}
     */
    async createSession(viewport, timeoutMs = 120000) {
      const payload = { viewport, timeoutMs };
      try {
        return await call('POST', '/v1/sessions', payload);
      } catch (e) {
        if (e instanceof BrowserhandError && e.code === 'session_limit_reached') {
          await sleep(retryDelayMs);
          return await call('POST', '/v1/sessions', payload);
        }
        throw e;
      }
    },
    /** @param {string} id @param {string} url */
    navigate: (id, url) => call('POST', `/v1/sessions/${id}/navigate`, { url }),
    /** @param {string} id @returns {Promise<Snapshot>} */
    snapshot: (id) => call('GET', `/v1/sessions/${id}/snapshot`),
    /** @param {string} id @param {string} ref */
    click: (id, ref) => call('POST', `/v1/sessions/${id}/click`, { ref }),
    /** @param {string} id @param {string} ref */
    hover: (id, ref) => call('POST', `/v1/sessions/${id}/hover`, { ref }),
    /** @param {string} id @param {string} ref @param {string} text @param {boolean} [submit] */
    type: (id, ref, text, submit) => call('POST', `/v1/sessions/${id}/type`, { ref, text, submit: !!submit }),
    /** @param {string} id @param {string} key */
    press: (id, key) => call('POST', `/v1/sessions/${id}/press`, { key }),
    /** @param {string} id @param {string} text @param {number} [timeoutMs] */
    wait: (id, text, timeoutMs = 5000) =>
      call('POST', `/v1/sessions/${id}/wait`, { text, timeoutMs }, { timeoutMs: timeoutMs + 5000 }),
    /**
     * @param {string} id
     * @param {{ fullPage?: boolean, ref?: string }} [o]
     * @returns {Promise<Buffer>}
     */
    screenshot(id, o = {}) {
      const q = new URLSearchParams();
      if (o.fullPage) q.set('fullPage', 'true');
      if (o.ref) q.set('ref', o.ref);
      const qs = q.toString();
      return call('GET', `/v1/sessions/${id}/screenshot${qs ? `?${qs}` : ''}`, undefined, { binary: true });
    },
    /** @param {string} id */
    logs: (id) => call('GET', `/v1/sessions/${id}/logs?type=console`),
    /** @param {string} id */
    closeSession: (id) => call('DELETE', `/v1/sessions/${id}`),
  };
}

/** @typedef {ReturnType<typeof createClient>} BrowserhandClient */
