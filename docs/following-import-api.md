# X following import API

The native app completes the backend-owned Circle.ms OAuth flow, receives a
short-lived ComiNavi access token plus a rotating refresh token, and asks the
backend to fetch the public accounts followed by one X account. Catalog matching
stays on the device: the backend never receives the user's local catalog or
circle matches.

## Endpoints

### `POST /api/v2/auth/circlems/start` and `/complete`

The start operation binds the environment, client instance, request ID, and PKCE
challenge before returning the Circle.ms authorization URL. The complete
operation accepts only the short-lived completion code and PKCE verifier. It
returns a ComiNavi session; Circle.ms access and refresh credentials remain
encrypted on the backend. See the generated OpenAPI document at
`/api/openapi.json` for the typed request and response schemas.

### `POST /api/v2/imports/x-followings`

Headers:

```text
Authorization: Bearer <ComiNavi JWT>
Content-Type: application/json
```

Body:

```json
{ "userName": "example" }
```

The response contains only the basic fields needed for on-device matching and presentation: stable X user ID, username, display name, canonical X URL, and optional profile image URL.

## Caching and cost boundary

- D1 atomically enforces one TweetAPI fetch attempt per authenticated Circle.ms user every six hours.
- Requests made inside the interval return the last successful snapshot for the same X username. A different username receives `429 import_cooldown`.
- Failed imports never replace or delete the last successful KV snapshot. The app likewise retains its last successful local union.
- One profile lookup gives the numeric user ID. It also rejects private accounts and lists of more than 5,000 accounts before any page is bought.
- Pagination uses 200 accounts per request and fails closed on provider errors, repeated cursors, or more than 25 pages.
- TweetAPI charges one unit per request. A list of 1,000 accounts costs six units, and the largest list of 5,000 accounts costs 26. The units come from the same account as the collector.

## Cloudflare bindings

The Worker requires:

- secret `COMINAVI_JWT_SECRET` (at least 32 random characters)
- secret `TWEETAPI_API_KEY`
- D1 binding `COMINAVI_DB`
- KV binding `COMINAVI_FOLLOWING_SNAPSHOTS`

Apply `migrations/0001_following_imports.sql` to the bound D1 database before deployment. Never put either secret in `wrangler.jsonc` or the iOS application.

Before running any Wrangler command for this project, verify that the active Cloudflare account is `GalvinGao`.
