# Armory proxy

Cloudflare Worker that keeps the Blizzard API client secret off users' machines for **Armory Import** (see [ADR-0003](../../docs/adr/0003-armory-proxy-holds-api-secret.md)).

The Worker:

- holds the Blizzard client ID, client secret and app access key as Worker secrets;
- caches the client-credentials OAuth token until shortly before it expires (and refreshes on expiry or `401`);
- routes `us`, `eu`, `kr` and `tw` requests to `{region}.api.blizzard.com`;
- allows only `GET /character/appearance?region=...&realm=...&character=...`;
- requires the `X-Armory-Key` header and rate-limits each client IP (`30` requests per `60` seconds per Cloudflare location);
- never returns the secret, access key or token in any response or log.

## Request contract

```http
GET https://<worker-url>/character/appearance?region=eu&realm=example-realm&character=examplehero
X-Armory-Key: <access-key>
```

| Parameter | Rules |
| --- | --- |
| `region` | Required. One of `us`, `eu`, `kr`, `tw`. |
| `realm` | Required. Lowercase-normalized realm slug (letters, digits and internal hyphens; accented letters allowed). |
| `character` | Required. Lowercase-normalized character name (2 to 24 Unicode letters/combining marks, starting with a letter). |

No other query parameters or routes are accepted.

## Error responses

| Status | Meaning |
| --- | --- |
| `400` | Invalid or unexpected query parameter |
| `401` | Missing or invalid `X-Armory-Key` header |
| `404` | Endpoint not allowed, or character not found |
| `405` | Method other than `GET` |
| `429` | Client rate limit exceeded, or upstream Blizzard rate limit |
| `500` | Required Worker secrets or bindings are missing |
| `502` | Upstream Blizzard API unavailable or returned an unexpected response |
| `503` | Rate limiter binding unavailable |

## Handover: deploy with your own accounts

Deployment requires the maintainer's own Battle.net developer account and Cloudflare account. No secrets belong in this repository.

### 1. Create a Blizzard API client

1. Open [community.developer.battle.net](https://community.developer.battle.net/) (also reached from `develop.battle.net`) and sign in with your Battle.net account (2FA authenticator required).
2. Accept the API Terms of Use. Note the key obligations: keep the tool free with no premium features (ADR-0003, §2(b)), avoid Blizzard trademarks in the app title, Worker name and URL (ADR-0003, §2(m)), and credit Blizzard as the data source in the app (API terms §2(m), tracked in ticket 24).
3. Open **API Access** and create a new client (for example, `Armory2STL Proxy`). No redirect URI is needed for the client-credentials flow.
4. Copy the generated **Client ID** and **Client Secret**. Do not commit them.

### 2. Create a Cloudflare account and authenticate Wrangler

1. Sign in or create a free account at [dash.cloudflare.com](https://dash.cloudflare.com/).
2. Install Wrangler (`4.36.0` or newer, required for the `ratelimits` binding) from the repo root, or run it via `npx`:

   ```powershell
   npm install -D wrangler
   npx wrangler login
   ```

3. Choose a random app access key (do not reuse your Blizzard secret):

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

### 3. Upload Worker secrets

From `src/armoryProxy/`:

```powershell
npx wrangler secret put BLIZZARD_CLIENT_ID
npx wrangler secret put BLIZZARD_CLIENT_SECRET
npx wrangler secret put ARMORY_ACCESS_KEY
```

### 4. Deploy the Worker

From `src/armoryProxy/`:

```powershell
npx wrangler deploy
```

Note the deployed `https://armory2stl-proxy.<your-subdomain>.workers.dev` URL. If you already have another rate-limit binding in the same Cloudflare account using `namespace_id` `"1001"`, pick an unused positive integer string in `wrangler.jsonc`.

### 5. Verify the deployment

Replace the placeholders with your deployed URL, access key and a character you know:

```powershell
curl.exe -H "X-Armory-Key: <access-key>" "https://armory2stl-proxy.<your-subdomain>.workers.dev/character/appearance?region=eu&realm=<realm-slug>&character=<character-name>"
```

Expected: HTTP `200` with the character's appearance JSON, and no token or secret anywhere in the body or headers. A request without `X-Armory-Key` must return `401`, and a request to any other path must return `404`.

### Local development with Wrangler (optional)

Create an untracked `src/armoryProxy/.dev.vars` file (ignored by `.gitignore`):

```dotenv
BLIZZARD_CLIENT_ID=your-client-id
BLIZZARD_CLIENT_SECRET=your-client-secret
ARMORY_ACCESS_KEY=your-local-access-key
```

Then run `npx wrangler dev` from `src/armoryProxy/`.

### Updating the app

When ticket 24 wires up **Armory Import**, point the app at the deployed Worker URL and configure `X-Armory-Key` (note that an access key shipped inside a desktop app is only a shared throttle key, not a confidential secret; the Blizzard client secret stays strictly inside Cloudflare Worker secrets).
