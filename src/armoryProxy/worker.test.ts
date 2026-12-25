import { afterEach, describe, expect, it, vi } from 'vitest';
import { createArmoryProxy, type ArmoryProxyEnv, type RateLimiter } from './worker';

const TEST_CLIENT_ID = 'test-client-id-synthetic';
const TEST_CLIENT_SECRET = 'test-client-secret-synthetic-987654';
const TEST_ACCESS_KEY = 'test-access-key-synthetic-123456';
const TEST_TOKEN_1 = 'test-oauth-token-alpha-0001';
const TEST_TOKEN_2 = 'test-oauth-token-beta-0002';

const SYNTHETIC_APPEARANCE = {
  playable_race: { id: 1, name: 'Synthetic Race' },
  gender: { type: 'FEMALE', name: 'Female' },
  customizations: [
    { option: { id: 10, name: 'Face' }, choice: { id: 101, name: 'Choice 1', display_order: 1 } },
  ],
  items: [
    {
      id: 5001,
      slot: { type: 'HEAD', name: 'Head' },
      item_appearance_modifier_id: 2,
    },
  ],
};

function createTestRateLimiter(maxPerClient = 100): {
  limiter: RateLimiter;
  calls: string[];
} {
  const counts = new Map<string, number>();
  const calls: string[] = [];

  return {
    calls,
    limiter: {
      async limit({ key }) {
        calls.push(key);
        const next = (counts.get(key) ?? 0) + 1;
        counts.set(key, next);
        return { success: next <= maxPerClient };
      },
    },
  };
}

function createEnv(overrides: Partial<ArmoryProxyEnv> = {}): ArmoryProxyEnv {
  return {
    BLIZZARD_CLIENT_ID: TEST_CLIENT_ID,
    BLIZZARD_CLIENT_SECRET: TEST_CLIENT_SECRET,
    ARMORY_ACCESS_KEY: TEST_ACCESS_KEY,
    RATE_LIMITER: createTestRateLimiter().limiter,
    ...overrides,
  };
}

function makeRequest(
  pathWithQuery = '/character/appearance?region=eu&realm=example-realm&character=examplehero',
  init: RequestInit = {},
  headers: Record<string, string> = {},
): Request {
  return new Request(`https://armory-proxy.example.workers.dev${pathWithQuery}`, {
    method: 'GET',
    ...init,
    headers: {
      'x-armory-key': TEST_ACCESS_KEY,
      'cf-connecting-ip': '203.0.113.10',
      ...headers,
    },
  });
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  });
}

function expectNoSensitiveValues(text: string, tokens: string[] = [TEST_TOKEN_1, TEST_TOKEN_2]): void {
  expect(text).not.toContain(TEST_CLIENT_ID);
  expect(text).not.toContain(TEST_CLIENT_SECRET);
  expect(text).not.toContain(TEST_ACCESS_KEY);
  for (const token of tokens) {
    expect(text).not.toContain(token);
  }
}

function createMockFetch(options: {
  tokens?: Array<{ token: string; expiresIn: number }>;
  onAppearance?: (url: string, init: RequestInit | undefined, callIndex: number) => Response | Promise<Response>;
} = {}) {
  const tokenQueue = [...(options.tokens ?? [{ token: TEST_TOKEN_1, expiresIn: 3600 }])];
  const tokenCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const appearanceCalls: Array<{ url: string; init: RequestInit | undefined }> = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url === 'https://oauth.battle.net/token') {
      tokenCalls.push({ url, init });
      const next = tokenQueue.shift() ?? { token: TEST_TOKEN_2, expiresIn: 3600 };
      return jsonResponse({
        access_token: next.token,
        token_type: 'bearer',
        expires_in: next.expiresIn,
      });
    }

    appearanceCalls.push({ url, init });
    if (options.onAppearance) {
      return options.onAppearance(url, init, appearanceCalls.length - 1);
    }
    return jsonResponse(SYNTHETIC_APPEARANCE);
  });

  return { fetchMock, tokenCalls, appearanceCalls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('armory proxy Worker', () => {
  it.each([
    ['us', 'https://us.api.blizzard.com'],
    ['eu', 'https://eu.api.blizzard.com'],
    ['kr', 'https://kr.api.blizzard.com'],
    ['tw', 'https://tw.api.blizzard.com'],
  ])('routes region %s to %s and returns appearance JSON', async (region, expectedHost) => {
    const { fetchMock, tokenCalls, appearanceCalls } = createMockFetch();
    const proxy = createArmoryProxy({ fetch: fetchMock });
    const env = createEnv();

    const response = await proxy.fetch(
      makeRequest(`/character/appearance?region=${region.toUpperCase()}&realm=Example-Realm&character=ExampleHero`),
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');

    const bodyText = await response.text();
    expect(JSON.parse(bodyText)).toEqual(SYNTHETIC_APPEARANCE);
    expectNoSensitiveValues(bodyText);
    expectNoSensitiveValues(JSON.stringify(Object.fromEntries(response.headers.entries())));

    expect(tokenCalls).toHaveLength(1);
    const tokenHeaders = new Headers(tokenCalls[0]?.init?.headers);
    expect(tokenHeaders.get('authorization')).toBe(`Basic ${btoa(`${TEST_CLIENT_ID}:${TEST_CLIENT_SECRET}`)}`);
    expect(tokenCalls[0]?.init?.method).toBe('POST');
    expect(tokenCalls[0]?.init?.body).toBe('grant_type=client_credentials');

    expect(appearanceCalls).toHaveLength(1);
    expect(appearanceCalls[0]?.url).toBe(
      `${expectedHost}/profile/wow/character/example-realm/examplehero/appearance?namespace=profile-${region}&locale=en_US`,
    );
    const appearanceHeaders = new Headers(appearanceCalls[0]?.init?.headers);
    expect(appearanceHeaders.get('authorization')).toBe(`Bearer ${TEST_TOKEN_1}`);
  });

  it('supports accented realm slugs and Unicode character names by percent-encoding upstream', async () => {
    const { fetchMock, appearanceCalls } = createMockFetch();
    const proxy = createArmoryProxy({ fetch: fetchMock });
    const env = createEnv();

    const response = await proxy.fetch(
      makeRequest('/character/appearance?region=eu&realm=example-st%C3%BCrme&character=%C3%A9lise'),
      env,
    );

    expect(response.status).toBe(200);
    expect(appearanceCalls[0]?.url).toBe(
      `https://eu.api.blizzard.com/profile/wow/character/${encodeURIComponent('example-stürme')}/${encodeURIComponent('élise')}/appearance?namespace=profile-eu&locale=en_US`,
    );
  });

  it('caches the OAuth token until shortly before expiry, then refreshes it', async () => {
    let currentTimeMs = 1_000_000;
    const { fetchMock, tokenCalls, appearanceCalls } = createMockFetch({
      tokens: [
        { token: TEST_TOKEN_1, expiresIn: 120 },
        { token: TEST_TOKEN_2, expiresIn: 120 },
      ],
    });
    const proxy = createArmoryProxy({ fetch: fetchMock, now: () => currentTimeMs });
    const env = createEnv();

    const first = await proxy.fetch(makeRequest(), env);
    expect(first.status).toBe(200);
    expect(tokenCalls).toHaveLength(1);

    // 100 s elapsed (still inside 120 s - 12 s refresh buffer = 108 s).
    currentTimeMs += 100_000;
    const second = await proxy.fetch(makeRequest(), env);
    expect(second.status).toBe(200);
    expect(tokenCalls).toHaveLength(1);
    expect(new Headers(appearanceCalls[1]?.init?.headers).get('authorization')).toBe(`Bearer ${TEST_TOKEN_1}`);

    // 109 s elapsed (past refresh buffer): must fetch a new token.
    currentTimeMs += 9_000;
    const third = await proxy.fetch(makeRequest(), env);
    expect(third.status).toBe(200);
    expect(tokenCalls).toHaveLength(2);
    expect(new Headers(appearanceCalls[2]?.init?.headers).get('authorization')).toBe(`Bearer ${TEST_TOKEN_2}`);
  });

  it('deduplicates concurrent token fetches', async () => {
    const { fetchMock, tokenCalls } = createMockFetch();
    const proxy = createArmoryProxy({ fetch: fetchMock });
    const env = createEnv();

    const [a, b] = await Promise.all([
      proxy.fetch(makeRequest(), env),
      proxy.fetch(makeRequest(), env),
    ]);

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(tokenCalls).toHaveLength(1);
  });

  it('refreshes the cached token once when Blizzard rejects it with 401', async () => {
    const { fetchMock, tokenCalls, appearanceCalls } = createMockFetch({
      tokens: [
        { token: TEST_TOKEN_1, expiresIn: 3600 },
        { token: TEST_TOKEN_2, expiresIn: 3600 },
      ],
      onAppearance: (_url, _init, callIndex) =>
        callIndex === 0 ? jsonResponse({ detail: 'revoked' }, 401) : jsonResponse(SYNTHETIC_APPEARANCE),
    });
    const proxy = createArmoryProxy({ fetch: fetchMock });
    const env = createEnv();

    const response = await proxy.fetch(makeRequest(), env);

    expect(response.status).toBe(200);
    expect(tokenCalls).toHaveLength(2);
    expect(appearanceCalls).toHaveLength(2);
    expect(new Headers(appearanceCalls[0]?.init?.headers).get('authorization')).toBe(`Bearer ${TEST_TOKEN_1}`);
    expect(new Headers(appearanceCalls[1]?.init?.headers).get('authorization')).toBe(`Bearer ${TEST_TOKEN_2}`);
  });

  it('refuses a token cached under different Worker credentials', async () => {
    const { fetchMock, tokenCalls } = createMockFetch({
      tokens: [
        { token: TEST_TOKEN_1, expiresIn: 3600 },
        { token: TEST_TOKEN_2, expiresIn: 3600 },
      ],
    });
    const proxy = createArmoryProxy({ fetch: fetchMock });

    await proxy.fetch(makeRequest(), createEnv());
    await proxy.fetch(makeRequest(), createEnv({ BLIZZARD_CLIENT_SECRET: 'rotated-secret-synthetic-111' }));

    expect(tokenCalls).toHaveLength(2);
  });

  it('never leaks secrets or tokens in responses or logs, even if upstream echoes them', async () => {
    const logSpy = vi.spyOn(console, 'log');
    const warnSpy = vi.spyOn(console, 'warn');
    const errorSpy = vi.spyOn(console, 'error');

    const { fetchMock } = createMockFetch({
      onAppearance: (_url, _init, callIndex) => {
        if (callIndex === 0) {
          return jsonResponse({ leaked: TEST_CLIENT_ID });
        }
        if (callIndex === 1) {
          return jsonResponse({ leaked: TEST_CLIENT_SECRET });
        }
        if (callIndex === 2) {
          return jsonResponse({ leaked: TEST_TOKEN_1 });
        }
        return new Response(`upstream boom ${TEST_CLIENT_ID} ${TEST_CLIENT_SECRET} ${TEST_TOKEN_1}`, {
          status: 500,
          headers: { 'x-upstream-echo': TEST_CLIENT_SECRET },
        });
      },
    });
    const proxy = createArmoryProxy({ fetch: fetchMock });
    const env = createEnv();

    for (let i = 0; i < 4; i++) {
      const response = await proxy.fetch(makeRequest(), env);
      expect(response.status).toBe(502);
      expectNoSensitiveValues(await response.text());
      expectNoSensitiveValues(JSON.stringify(Object.fromEntries(response.headers.entries())));
    }

    const failingTokenProxy = createArmoryProxy({
      fetch: vi.fn(async () => new Response(`bad secret ${TEST_CLIENT_SECRET}`, { status: 401 })),
    });
    const tokenErrorResponse = await failingTokenProxy.fetch(makeRequest(), env);
    expect(tokenErrorResponse.status).toBe(502);
    expectNoSensitiveValues(await tokenErrorResponse.text());
    expectNoSensitiveValues(JSON.stringify(Object.fromEntries(tokenErrorResponse.headers.entries())));

    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('fails closed with 500 when Worker secrets or bindings are missing', async () => {
    const { fetchMock } = createMockFetch();
    const proxy = createArmoryProxy({ fetch: fetchMock });

    const response = await proxy.fetch(makeRequest(), createEnv({ BLIZZARD_CLIENT_SECRET: '' }));

    expect(response.status).toBe(500);
    expectNoSensitiveValues(await response.text());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('refuses %s requests with 405', async (method) => {
    const { fetchMock } = createMockFetch();
    const proxy = createArmoryProxy({ fetch: fetchMock });

    const response = await proxy.fetch(makeRequest('/character/appearance', { method }), createEnv());

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    '/',
    '/token',
    '/character/equipment?region=eu&realm=example-realm&character=examplehero',
    '/character/appearance/extra?region=eu&realm=example-realm&character=examplehero',
    '/character/%2e%2e/token?region=eu&realm=example-realm&character=examplehero',
    '/profile/wow/character/example-realm/examplehero/appearance',
    '/data/wow/mount/1',
  ])('refuses disallowed endpoint %s with 404', async (path) => {
    const { fetchMock } = createMockFetch();
    const proxy = createArmoryProxy({ fetch: fetchMock });

    const response = await proxy.fetch(makeRequest(path), createEnv());

    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    '/character/appearance?region=cn&realm=example-realm&character=examplehero',
    '/character/appearance?region=constructor&realm=example-realm&character=examplehero',
    '/character/appearance?region=eu&realm=&character=examplehero',
    '/character/appearance?region=eu&realm=bad/realm&character=examplehero',
    '/character/appearance?region=eu&realm=-leading&character=examplehero',
    '/character/appearance?region=eu&realm=example-realm&character=a',
    '/character/appearance?region=eu&realm=example-realm&character=%CC%81%CC%81',
    '/character/appearance?region=eu&realm=example-realm&character=bad123',
    '/character/appearance?region=eu&realm=example-realm&character=examplehero&namespace=dynamic-eu',
    '/character/appearance?region=eu&realm=example-realm&character=examplehero&key=ignored',
    '/character/appearance?region=eu&region=us&realm=example-realm&character=examplehero',
  ])('rejects invalid query %s with 400', async (path) => {
    const { fetchMock } = createMockFetch();
    const proxy = createArmoryProxy({ fetch: fetchMock });

    const response = await proxy.fetch(makeRequest(path), createEnv());

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses requests without a valid access key before calling rate limiter or Blizzard', async () => {
    const { fetchMock } = createMockFetch();
    const { limiter, calls } = createTestRateLimiter();
    const proxy = createArmoryProxy({ fetch: fetchMock });
    const env = createEnv({ RATE_LIMITER: limiter });

    const missing = await proxy.fetch(
      new Request('https://armory-proxy.example.workers.dev/character/appearance?region=eu&realm=example-realm&character=examplehero'),
      env,
    );
    const wrong = await proxy.fetch(makeRequest(undefined, {}, { 'x-armory-key': 'wrong-key' }), env);

    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(calls).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rate-limits per client IP independently', async () => {
    const { fetchMock, appearanceCalls } = createMockFetch();
    const { limiter, calls } = createTestRateLimiter(2);
    const proxy = createArmoryProxy({ fetch: fetchMock });
    const env = createEnv({ RATE_LIMITER: limiter });

    const clientA = { 'cf-connecting-ip': '203.0.113.10' };
    const clientB = { 'cf-connecting-ip': '203.0.113.20' };

    expect((await proxy.fetch(makeRequest(undefined, {}, clientA), env)).status).toBe(200);
    expect((await proxy.fetch(makeRequest(undefined, {}, clientA), env)).status).toBe(200);

    const blocked = await proxy.fetch(makeRequest(undefined, {}, clientA), env);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('60');

    expect((await proxy.fetch(makeRequest(undefined, {}, clientB), env)).status).toBe(200);
    expect(calls).toEqual(['203.0.113.10', '203.0.113.10', '203.0.113.10', '203.0.113.20']);
    expect(appearanceCalls).toHaveLength(3);
  });

  it('returns 503 when the rate limiter binding throws', async () => {
    const { fetchMock } = createMockFetch();
    const proxy = createArmoryProxy({ fetch: fetchMock });
    const env = createEnv({
      RATE_LIMITER: {
        async limit() {
          throw new Error('binding failure');
        },
      },
    });

    const response = await proxy.fetch(makeRequest(), env);

    expect(response.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps upstream 404, 429 and network errors cleanly', async () => {
    const httpDate = 'Fri, 25 Dec 2026 22:00:00 GMT';
    const { fetchMock } = createMockFetch({
      onAppearance: (_url, _init, callIndex) => {
        if (callIndex === 0) {
          return jsonResponse({ code: 404 }, 404);
        }
        if (callIndex === 1) {
          return jsonResponse({ code: 429 }, 429, { 'retry-after': '15' });
        }
        if (callIndex === 2) {
          return jsonResponse({ code: 429 }, 429, { 'retry-after': httpDate });
        }
        if (callIndex === 3) {
          return jsonResponse({ code: 429 }, 429, { 'retry-after': 'not-a-number' });
        }
        throw new TypeError('network down');
      },
    });
    const proxy = createArmoryProxy({ fetch: fetchMock });
    const env = createEnv();

    const notFound = await proxy.fetch(makeRequest(), env);
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toEqual({ error: 'Character not found.' });

    const limited = await proxy.fetch(makeRequest(), env);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('15');

    const limitedDateHeader = await proxy.fetch(makeRequest(), env);
    expect(limitedDateHeader.status).toBe(429);
    expect(limitedDateHeader.headers.get('retry-after')).toBe(httpDate);

    const limitedBadHeader = await proxy.fetch(makeRequest(), env);
    expect(limitedBadHeader.status).toBe(429);
    expect(limitedBadHeader.headers.get('retry-after')).toBeNull();

    const unavailable = await proxy.fetch(makeRequest(), env);
    expect(unavailable.status).toBe(502);
    expect(await unavailable.json()).toEqual({ error: 'Armory is currently unavailable.' });
  });

  it('rejects oversized or non-object upstream payloads with 502', async () => {
    const { fetchMock } = createMockFetch({
      onAppearance: (_url, _init, callIndex) => {
        if (callIndex === 0) {
          return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('x'.repeat(1_048_577), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const proxy = createArmoryProxy({ fetch: fetchMock });
    const env = createEnv();

    expect((await proxy.fetch(makeRequest(), env)).status).toBe(502);
    expect((await proxy.fetch(makeRequest(), env)).status).toBe(502);
  });
});
