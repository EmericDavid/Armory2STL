export type ArmoryRegion = 'us' | 'eu' | 'kr' | 'tw';

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface ArmoryProxyEnv {
  BLIZZARD_CLIENT_ID: string;
  BLIZZARD_CLIENT_SECRET: string;
  ARMORY_ACCESS_KEY: string;
  RATE_LIMITER: RateLimiter;
}

export interface ArmoryProxyOptions {
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  upstreamTimeoutMs?: number;
}

interface CharacterQuery {
  region: ArmoryRegion;
  realm: string;
  character: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
  credentialsKey: string;
}

const REGION_HOSTS: Record<ArmoryRegion, string> = {
  us: 'https://us.api.blizzard.com',
  eu: 'https://eu.api.blizzard.com',
  kr: 'https://kr.api.blizzard.com',
  tw: 'https://tw.api.blizzard.com',
};

const OAUTH_TOKEN_URL = 'https://oauth.battle.net/token';
const APPEARANCE_PATH = '/character/appearance';
const ALLOWED_QUERY_PARAMS = new Set(['region', 'realm', 'character']);
const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_UPSTREAM_BYTES = 1_048_576;
const MAX_TOKEN_REFRESH_BUFFER_MS = 60_000;
const RATE_LIMIT_RETRY_AFTER_SECONDS = 60;

// Allows Unicode letters, digits and internal hyphens for localized realm slugs.
const REALM_SLUG_PATTERN = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;
// Starts with a Unicode letter and allows letters and combining marks (2 to 24 code points).
const CHARACTER_NAME_PATTERN = /^\p{L}[\p{L}\p{M}]{1,23}$/u;

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

export function createArmoryProxy(options: ArmoryProxyOptions = {}) {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const upstreamTimeoutMs = options.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;

  let cachedToken: CachedToken | null = null;
  let pendingToken: { credentialsKey: string; promise: Promise<string> } | null = null;

  async function getAccessToken(env: ArmoryProxyEnv, forceRefresh = false): Promise<string> {
    const credentialsKey = await hashText(`${env.BLIZZARD_CLIENT_ID}\0${env.BLIZZARD_CLIENT_SECRET}`);

    if (
      !forceRefresh &&
      cachedToken !== null &&
      cachedToken.credentialsKey === credentialsKey &&
      now() < cachedToken.expiresAtMs
    ) {
      return cachedToken.accessToken;
    }

    if (pendingToken !== null && pendingToken.credentialsKey === credentialsKey) {
      return pendingToken.promise;
    }

    const promise = fetchClientCredentialsToken(env, credentialsKey).finally(() => {
      if (pendingToken?.promise === promise) {
        pendingToken = null;
      }
    });

    pendingToken = { credentialsKey, promise };
    return promise;
  }

  async function fetchClientCredentialsToken(env: ArmoryProxyEnv, credentialsKey: string): Promise<string> {
    const basicCredentials = encodeBase64Utf8(`${env.BLIZZARD_CLIENT_ID}:${env.BLIZZARD_CLIENT_SECRET}`);
    const response = await fetchFn(OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: {
        authorization: `Basic ${basicCredentials}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(upstreamTimeoutMs),
    });

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Token request failed.');
    }

    const text = await readBoundedText(response);
    const data = parseJsonObject(text);
    if (data === null) {
      throw new Error('Invalid token response.');
    }

    const accessToken = data.access_token;
    const expiresInSeconds = data.expires_in;
    if (
      typeof accessToken !== 'string' ||
      accessToken.length === 0 ||
      typeof expiresInSeconds !== 'number' ||
      !Number.isFinite(expiresInSeconds) ||
      expiresInSeconds <= 0
    ) {
      throw new Error('Invalid token response.');
    }

    const lifetimeMs = expiresInSeconds * 1000;
    const bufferMs = Math.min(MAX_TOKEN_REFRESH_BUFFER_MS, Math.floor(lifetimeMs * 0.1));
    cachedToken = {
      accessToken,
      expiresAtMs: now() + lifetimeMs - bufferMs,
      credentialsKey,
    };

    return accessToken;
  }

  async function fetchCharacterAppearance(env: ArmoryProxyEnv, query: CharacterQuery): Promise<Response> {
    const url = buildAppearanceUrl(query);
    let token = await getAccessToken(env, false);

    let response = await fetchWithBearer(fetchFn, url, token, upstreamTimeoutMs);
    if (response.status === 401) {
      await response.body?.cancel();
      cachedToken = null;
      token = await getAccessToken(env, true);
      response = await fetchWithBearer(fetchFn, url, token, upstreamTimeoutMs);
    }

    if (response.status === 404) {
      await response.body?.cancel();
      return jsonError(404, 'Character not found.');
    }

    if (response.status === 429) {
      const retryAfter = sanitizeRetryAfter(response.headers.get('retry-after'));
      await response.body?.cancel();
      return jsonError(429, 'Armory is temporarily rate-limited. Try again later.', {
        ...(retryAfter !== null ? { 'retry-after': retryAfter } : {}),
      });
    }

    if (!response.ok) {
      await response.body?.cancel();
      return jsonError(502, 'Armory is currently unavailable.');
    }

    const bodyText = await readBoundedText(response);
    if (containsSensitiveValue(bodyText, env, token)) {
      return jsonError(502, 'Armory returned an unexpected response.');
    }

    const payload = parseJsonObject(bodyText);
    if (payload === null) {
      return jsonError(502, 'Armory returned an unexpected response.');
    }

    return jsonResponse(200, payload);
  }

  return {
    async fetch(request: Request, env: ArmoryProxyEnv): Promise<Response> {
      if (!isConfigured(env)) {
        return jsonError(500, 'Armory proxy is not configured.');
      }

      if (request.method !== 'GET') {
        return jsonError(405, 'Method not allowed.', { allow: 'GET' });
      }

      const url = new URL(request.url);
      if (url.pathname !== APPEARANCE_PATH) {
        return jsonError(404, 'Endpoint not allowed.');
      }

      const providedKey = request.headers.get('x-armory-key');
      if (providedKey === null || !(await timingSafeEqual(providedKey, env.ARMORY_ACCESS_KEY))) {
        return jsonError(401, 'Missing or invalid access key.');
      }

      const clientKey = request.headers.get('cf-connecting-ip')?.trim() || 'unknown';
      let allowed: boolean;
      try {
        ({ success: allowed } = await env.RATE_LIMITER.limit({ key: clientKey }));
      } catch {
        return jsonError(503, 'Service temporarily unavailable.');
      }
      if (!allowed) {
        return jsonError(429, 'Rate limit exceeded. Try again later.', {
          'retry-after': String(RATE_LIMIT_RETRY_AFTER_SECONDS),
        });
      }

      const params = parseAppearanceQuery(url.searchParams);
      if ('error' in params) {
        return jsonError(400, params.error);
      }

      try {
        return await fetchCharacterAppearance(env, params);
      } catch {
        return jsonError(502, 'Armory is currently unavailable.');
      }
    },
  };
}

function isConfigured(env: ArmoryProxyEnv | undefined): boolean {
  return (
    env !== undefined &&
    typeof env.BLIZZARD_CLIENT_ID === 'string' &&
    env.BLIZZARD_CLIENT_ID.length > 0 &&
    typeof env.BLIZZARD_CLIENT_SECRET === 'string' &&
    env.BLIZZARD_CLIENT_SECRET.length > 0 &&
    typeof env.ARMORY_ACCESS_KEY === 'string' &&
    env.ARMORY_ACCESS_KEY.length > 0 &&
    typeof env.RATE_LIMITER?.limit === 'function'
  );
}

function parseAppearanceQuery(searchParams: URLSearchParams): CharacterQuery | { error: string } {
  for (const key of searchParams.keys()) {
    if (!ALLOWED_QUERY_PARAMS.has(key)) {
      return { error: 'Unexpected query parameter.' };
    }
  }

  for (const key of ALLOWED_QUERY_PARAMS) {
    if (searchParams.getAll(key).length > 1) {
      return { error: `Duplicate query parameter: ${key}.` };
    }
  }

  const rawRegion = searchParams.get('region')?.trim().toLowerCase() ?? '';
  if (!isArmoryRegion(rawRegion)) {
    return { error: 'Invalid region. Expected one of: us, eu, kr, tw.' };
  }

  const realm = searchParams.get('realm')?.trim().toLowerCase() ?? '';
  if (realm.length === 0 || realm.length > 64 || !REALM_SLUG_PATTERN.test(realm)) {
    return { error: 'Invalid realm slug.' };
  }

  const character = searchParams.get('character')?.trim().toLowerCase() ?? '';
  if (!CHARACTER_NAME_PATTERN.test(character)) {
    return { error: 'Invalid character name.' };
  }

  return { region: rawRegion, realm, character };
}

function isArmoryRegion(value: string): value is ArmoryRegion {
  return Object.hasOwn(REGION_HOSTS, value);
}

function buildAppearanceUrl({ region, realm, character }: CharacterQuery): string {
  const host = REGION_HOSTS[region];
  const encodedRealm = encodeURIComponent(realm);
  const encodedCharacter = encodeURIComponent(character);
  return `${host}/profile/wow/character/${encodedRealm}/${encodedCharacter}/appearance?namespace=profile-${region}&locale=en_US`;
}

function fetchWithBearer(
  fetchFn: typeof globalThis.fetch,
  url: string,
  token: string,
  timeoutMs: number,
): Promise<Response> {
  return fetchFn(url, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function readBoundedText(response: Response): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (Number.isFinite(parsed) && parsed > MAX_UPSTREAM_BYTES) {
      await response.body?.cancel();
      throw new Error('Upstream response too large.');
    }
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_UPSTREAM_BYTES) {
    throw new Error('Upstream response too large.');
  }

  return new TextDecoder().decode(bytes);
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return null;
    }
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

function containsSensitiveValue(text: string, env: ArmoryProxyEnv, token: string): boolean {
  return (
    text.includes(env.BLIZZARD_CLIENT_ID) ||
    text.includes(env.BLIZZARD_CLIENT_SECRET) ||
    text.includes(env.ARMORY_ACCESS_KEY) ||
    text.includes(token)
  );
}

function sanitizeRetryAfter(headerValue: string | null): string | null {
  if (headerValue === null) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return trimmed;
  }
  // Also allow RFC 9110 HTTP-date values.
  if (Number.isFinite(Date.parse(trimmed)) && /[A-Za-z]{3},\s\d{2}\s[A-Za-z]{3}\s\d{4}\s\d{2}:\d{2}:\d{2}\sGMT/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

async function sha256Bytes(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

async function hashText(value: string): Promise<string> {
  const digest = await sha256Bytes(value);
  let hex = '';
  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const [bytesA, bytesB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  let mismatch = 0;
  for (let i = 0; i < bytesA.length; i++) {
    mismatch |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return mismatch === 0;
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function jsonError(status: number, message: string, extraHeaders: Record<string, string> = {}): Response {
  return jsonResponse(status, { error: message }, extraHeaders);
}

export default createArmoryProxy();
