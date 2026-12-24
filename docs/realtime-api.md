# Realtime catalog service

The Cloudflare Worker keeps identity and mutable event state out of the bundled
iOS catalog. Circle.ms remains the identity provider; ComiNavi issues a
short-lived service JWT after verifying the Circle.ms access token. D1 stores a
stable service user ID, favorites, device registrations, immutable crawler
events, and current state projections.

## Client authentication

`POST /api/v2/auth/circlems/start` starts the backend-owned Circle.ms OAuth flow
with a client instance ID and PKCE challenge. After the browser callback returns
a short-lived completion code, `POST /api/v2/auth/circlems/complete` exchanges
that code and issues the ComiNavi access and rotating refresh tokens. Circle.ms
provider credentials stay encrypted on the backend and never travel in a
callback URL. Every authenticated endpoint verifies both the ComiNavi token and
the user's current `auth_version`. `POST /api/v2/auth/logout` durably advances
that version using the exact request ID, predecessor bearer token, and refresh
token so lost-response retries return the same receipt.

No Circle.ms password, X credential, or APNs signing key is stored in D1 or sent
to the app.

## Favorites

`GET /api/v2/me/favorites/{eventNumber}` returns the current server revision and
active favorites. `PUT` replaces the user's complete snapshot:

```json
{
  "baseRevision": 4,
  "mutationID": "9fb99b20-4694-4c56-bf33-15fd642227ac",
  "favorites": [{ "wcID": 23000001, "color": 2, "notificationsEnabled": true }]
}
```

WCID is the stable public catalog identity. `baseRevision` prevents a stale
device from silently deleting a newer snapshot; replaying the same mutation ID
is idempotent. The app keeps its local favorites usable when synchronization
fails and retries after the next successful authentication.

## Device registration

`PUT /api/v2/me/devices/{installationID}` registers an APNs token, environment,
and allow-listed bundle ID. `DELETE` disables it. A token is SHA-256 indexed and
can belong to only one current service user. Logging out must disable the local
installation before discarding the service session.

## Realtime updates

`GET /api/v2/events/{eventNumber}/updates` is public. The query-free form
returns every immutable update for backward compatibility. New clients start
with `?afterCursor=0`, persist the last returned cursor, and request later pages
with `?afterCursor={cursor}`. Incremental pages are bounded to 500 updates and
report `hasMore`; clients continue from the last update while it is true. Each
event contains the source post, all retained media (including shinagaki and
covers), and every WCID target, so A+B and one-account-many mappings remain
explicit.

Circle tags are a separate full-replacement overlay, not a realtime
`stateKind`. A client that wants tags adds `tagRevision=none` on its first
request, then sends the last accepted 64-character lowercase revision. The
response includes `tagOverlayStatus` whenever `tagRevision` is supplied. The
status is `current`, `absent`, `invalidated`, or `unavailable`; the optional
top-level `tagOverlay` accompanies `current` only when the active revision
differs from the supplied value. `afterCursor` may be combined only in
canonical order, for example
`?afterCursor=0&tagRevision=<revision>`. Existing requests that omit
`tagRevision` retain the original response shape exactly.

The compact overlay is keyed by stable WCID and contains a sorted term table
plus sorted circle assignments. Term kinds are `work`, `character`, `content`,
`theme`, `format`, and `activity`; labels are returned exactly as curated,
including classifications such as `R-18`, `BL`, and `百合`. The revision is
the SHA-256 of compact JSON with this fixed semantic key order, excluding only
`revision` itself:

```text
schemaVersion, catalogPayloadSHA256, taxonomyRevision,
matchingPolicyRevision, evaluatedCircleCount, taggedCircleCount, terms, circles
```

Terms, circles, and each circle's tag IDs must already be unique and in
canonical ascending order. Every tag ID must resolve to a published term, every
term must be used, `taggedCircleCount` must equal the circle array length, and
`evaluatedCircleCount` must equal the active catalog circle count, and every
assigned WCID must exist in that catalog version. `invalidated` tells the
client to clear an incompatible cache; `unavailable` lets it retain a
source-digest-compatible cache and retry later. Overlay storage failure never
prevents realtime updates or cursor advancement, and both transient statuses
are private/no-store.

The stable full URL and canonical `afterCursor` page URLs are shared at
Cloudflare's edge. Browsers may reuse a response for 60 seconds; Cloudflare
serves stale data while one request revalidates in the background and may
retain the last good response during a short origin outage. Every response
emits a content-derived ETag and honors `If-None-Match`. Unknown tag revisions
return `invalidated` without reading R2 or entering the shared cache.
Duplicated, negative, misordered, or non-canonical cursor/tag revision queries
are rejected without caching so they cannot poison the shared cache. The fixed
page boundary lets fresh installs converge on the same edge-cache keys instead
of inventing client-selected page sizes.

State heads are a projection, not the audit log. They advance by source post
time, source revision, then event key. Late or duplicate webhooks therefore
cannot overwrite a newer booth state.

## Item list analysis

`GET /api/v2/events/{eventNumber}/posts/{postID}/shinagaki-analysis` is public.
It returns what a model read from one item list (お品書き) post: items, prices,
sets, age rating, source work, characters, payment methods, and one-line
summaries in Japanese, Simplified Chinese, and English. The data comes from
`pnpm shinagaki:prepare` (migration 0010); the route serves the event's active
import only.

The route is keyed by post because one post can belong to several circles (both
halves of a table, one account on two days) and the crawler can move it later.
A client takes `post.id` from a realtime update whose `stateKind` is
`shinagaki` and shows the analysis beside that post. A post without an analysis
and an event without an import return 200 without `analysis` (`revision` is
`none` before the first import), so a cache can keep the answer.

`usable` is false when the model found that the post is not the item list of
its circle for this event, or read nothing; a client then shows no items. The
judgement is for the circles the post had at import time, so a new import
follows a crawl that moves posts. The
analysis is machine-read and belongs beside the post image, not in its place.
Vocabulary fields (`releaseStatus`, `ageRating`, `verdict`, ...) are open
strings, and absent values are left out; a client must ignore values and keys
it does not know.

The response has a strong ETag,
`Cache-Control: public, max-age=300, stale-while-revalidate=300, stale-if-error=86400`
for the browser and the CDN; `If-None-Match` returns 304. A new import can
take up to ten minutes to reach a reader. A request with a query string is
answered but not cached.

### Import of labels

`pnpm shinagaki:prepare` checks a package of `cominavi-labeling package`
(cominavi/collector) and writes the SQL of the import. It never opens a
database, and it writes no file without `--write`. An import replaces every
analysis of its event, so a package must hold all posts.

```sh
# 1. Read the target. Name it with --local or --remote each time. (Read-only.)
pnpm exec wrangler d1 execute COMINAVI_DB --local --json \
  --command "$(pnpm -s shinagaki:prepare --print-live-query --event-number 109)" > live.json
# 2. Dry run: what the import would change.
pnpm shinagaki:prepare --event-number 109 --archive package.tar --extracted package/ \
  --production-snapshot updates.json --live-state live.json \
  --left-out left-out.txt --never-show never-show.txt
# 3. The same command with --write --output import-1/ writes part-01.sql, ... and way-back/way-back.sql.
#    Do this directly before the import: the files do not see a later change of the lists.
#    Run the parts in their order. Stop at the first error.
pnpm exec wrangler d1 execute COMINAVI_DB --local --file import-1/part-01.sql
```

`--extracted` is the output root of `package`, with `manifest.json` beside
`output/`. `--production-snapshot` is the same file that `package` used.

The report counts new, replaced, removed, and unchanged posts, and the items
whose price changes. The tool refuses:

- a package for another event or another crawl snapshot than its snapshot file,
  or whose catalog is not the active catalog of the target;
- a label whose `labeling.labeled_at` (RFC 3339) is before that of the live
  label of the same post and model, without `--allow-older`;
- a package from an earlier crawl than the live labels, without
  `--allow-earlier-crawl`;
- a changed label of the same model when one of the two times is missing,
  without `--allow-unknown-age`;
- a package that takes the label from a live post, without
  `--allow-removed <count>` with the exact number;
- a post of the `--never-show` list (one post id for each line), and a post that
  the snapshot of the package still has at a circle of the `--left-out` list
  (`<post> <circle>`). No flag permits these. The tool stops when a file is
  missing or empty, or has a line in another form; `#` starts a comment. The
  lists are operator data and stay out of this repository.

The report names each case, also when a flag permits it. While the
active crawl is still on the former catalog after a catalog change, no package
passes: publish a crawl on the new catalog and package again.

Each part has at most 1 MB and first checks the target again. When the live
labels or the catalog changed after step 1, or a row is missing at the end, it
stops with `CHECK constraint failed`, and the labels that clients see do not
change; start again at step 1. Clients see the earlier labels until the last
part. A part can run a second time after a lost connection.

The rows of earlier imports stay in the database, so `way-back.sql` only moves
the event back to them, or to no labels after a first import. It stops in the
same way when another import is live.

A new crawl publication needs no new import. The labels belong to the post, a
publication never deletes an earlier snapshot, and the foreign key of an import
names the snapshot of its package, not the active one. Import again for new or
changed labels, and when a post moved to another circle.

**A hidden or removed post needs a new import without it.** The route does not
look at the active snapshot, so it serves the label of a post that left the
feed. The way-back file of that import, or of an earlier one, does not read the
lists and can make the label public again. Caches can serve the old answer for about ten minutes.

The package may be from an earlier crawl than the active one.
`wrangler d1 execute --remote --file` makes the database unavailable for all
requests while it runs, so choose a quiet time.

One archive imports once per event (`source_archive_sha256` is unique), so a
later import needs a new tar. A post that the snapshot attaches to several
circles with high confidence is accepted. The tool does not look at the media
of a post. Only the menu updates (`shinagaki_published`) decide the confidence
and the circles. When another update of the post, such as an attendance, has
different circles, the tool refuses the package.

## Crawler ingress

`POST /api/v2/internal/crawler/events` is not a user endpoint. It is described
in the generated OpenAPI document but requires all three HMAC security headers,
not a user bearer token:

```text
Idempotency-Key: twitterapi:<post-id>
X-ComiNavi-Timestamp: <unix seconds>
X-ComiNavi-Signature: v1=<HMAC-SHA256 hex>
```

The signature covers the exact bytes
`<timestamp>.<idempotency-key>.<request-body>`. Requests outside five minutes,
payloads above 1 MB, invalid state enums, unknown WCIDs, and an idempotency key
reused with different bytes fail closed. One request may contain up to 50
events and must remain within the service's bounded D1 statement budget.
Every event key is content-addressed as
`twitterapi:<post-id>:<update-kind>:v<source-revision>:<sha256>`; the digest
binds the classifier state and sorted stable WCID targets, so a revised
classification cannot partially overwrite an immutable event.

The crawler's PostgreSQL outbox retries the same signed logical request after a
network or process failure. D1 stores the immutable batch/event first, advances
each circle/state head only when the observation is newer, and creates at most
one delivery per event/user/device. An A+B update consequently produces one
notification, not two.

### Complete artwork snapshot publication

After every successful retained crawl, the collector publishes its compact,
complete `shinagaki`/`cover` state to
`POST /api/v2/internal/crawler/realtime-snapshots`. This endpoint uses the
separate `COMINAVI_CRAWLER_SNAPSHOT_SECRET`; the ordinary append-only webhook
secret cannot replace a snapshot. It uses the same exact-byte HMAC headers,
rejects bodies above 16 MiB, checks every WCID against the durable
`catalog_stable_circles` authority, and stores normalized JSON as an immutable
private `COMINAVI_CATALOGS` object. A publication may bind either the current
catalog's `source_main_sha256` or the exact catalog SHA of its compare-and-swap
base snapshot. That narrow bridge keeps the last snapshot available across a
catalog rollover while the collector downloads and evaluates the new source.

The envelope contains `baseRevision` and a complete schema-version-1 snapshot
with a monotonically increasing `generation`. `revision` is the SHA-256 of the
UTF-8 semantic JSON with fields in this exact order: `schemaVersion`, `source`,
`eventNumber`, `generation`, `catalogPayloadSHA256`,
`matchingPolicyRevision`, `observedAt`, `events`. Events and each event's WCID
targets must already be canonically ordered. D1 atomically captures the current
append cursor while activating the compare-and-swap head and durable receipt.
A stale base or non-successor generation conflicts, so a delayed crawler cannot
roll back a later publication.

Public update responses expose `publicationRevision`,
`publicationGeneration`, `publicationCursor`, and `resetRequired`. Legacy
query-free requests receive the active complete artwork snapshot. A v3 client
passes its current revision; a change returns one replacement baseline with the
complete artwork snapshot plus pre-fence attendance/inventory/presence events,
followed by any post-fence append events. This removes stale artwork targets
without losing live booth state.

A complete-snapshot response (a reset, or a legacy query-free request) is one
JSON document of about 1.45 kB per event; shipped iOS rejects a paged reset.
The Worker therefore does not build it per request. After a publication is
active, and after its response, the Worker renders the snapshot's update
objects once from the immutable snapshot object into
`crawler-realtime-rendered/v1/events/{eventNumber}/sha256/{revision}/cursor-{publicationCursor}.json`
in the private bucket. A request streams that object between a small envelope
and the append-log rows that D1 returns. A request that finds no rendered
object (it is not written yet, or the snapshot is from older code) renders it
in the same way, one event at a time, and stores it. A failed render therefore
costs a reader some CPU and never costs the publication. Rendered objects are
derived data and may be deleted; the scheduled cleanup deletes those that no
active publication uses one hour after they were written. The ETag of these
responses is `"reset1-…"`, a digest of the content digests of every part, so a
conditional request is answered without transferring a body from R2. The bytes
are those of the general handler, which remains the fallback for append-log
rows that sort between snapshot events and for any failure.

The collector reads authority with a signed, operation-bound, no-store
`POST /api/v2/internal/crawler/realtime-snapshot-authority` request. Its body
uses `operation: "readSnapshotAuthority"`; the response returns the active
snapshot revision/generation/cursor, the snapshot's source-main SHA, and the
current catalog version/SHA/byte count. An optional proposed revision and
generation returns a tagged `activated` durable historical proof or an explicit
`notActivated` result, allowing a lost-response outbox to resolve without
assuming that a superseded publication never activated. When no snapshot has
yet activated, snapshot revision and source-main SHA use the literal `none`
token instead of a nullable generated-client branch.

The authority response points to
`POST /api/v2/internal/crawler/catalog-source-main`. This separate signed body
uses `operation: "downloadActiveCatalogSourceMain"` and pins the advertised
event, version, and source-main SHA. The Worker streams only the active
`source_main` artifact from the private R2 binding and returns exact
`Content-Length`, `Digest`, `ETag`, catalog-version, and SHA headers. Both reads
use `COMINAVI_CRAWLER_SNAPSHOT_SECRET`, enforce distinct deterministic
idempotency-key namespaces, and emit browser/CDN `no-store`; neither creates a
public URL or grants the collector Wrangler/D1/R2 credentials. Sentry request
body capture is disabled for every `/api/v2/internal/` route so instrumentation
cannot tee or retain the exact signed JSON before the bounded authenticator;
the source response remains a binary private-R2 stream rather than an observed
JSON body.

### Circle tag overlay publication

`POST /api/v2/internal/crawler/tag-overlays` uses the same three crawler HMAC
headers and exact-byte signature convention. Its body is bounded to 16 MiB and
contains `eventNumber`, a `baseRevision` (`none` or 64 lowercase hex), and the
complete schema-version-1 overlay. The publisher must calculate the overlay
revision from the canonical semantic representation above.

Before publication, the Worker verifies structure, canonical ordering,
referential integrity, counts, and the content-derived revision. It also
requires `catalogPayloadSHA256` to equal the active event catalog version's raw
main-database SHA-256, verifies the full active circle count/WCID authority, and
records the exact version ID as publication provenance. Applicability remains
bound to the raw main SHA so an image-only catalog rotation does not invalidate
unchanged tags. It records a durable cleanup intent before writing normalized
immutable JSON to `COMINAVI_CATALOGS`, then atomically advances the D1 head and
publication receipt while consuming that intent. The scheduled worker removes
unreferenced objects left by a crash or lost CAS. `baseRevision` is a compare-and-swap fence:
a stale value conflicts rather than rolling back a newer overlay. Exact
idempotency-key/body replays recover the original receipt and repair a missing
immutable object from those exact signed bytes; corrupted objects fail closed.
Reusing a key for other bytes conflicts.

Tag overlay activation does not create notifications, append realtime events,
or modify realtime state heads.

## APNs delivery

The D1 transaction creates durable notification deliveries before advancing
the current head. A Cloudflare Queue consumer claims them, rechecks that the
favorite and device are still active, then sends APNs with a short-lived ES256
provider token. Attendance, inventory, and presence changes use the
time-sensitive interruption level; artwork updates use active delivery.

An alert is complete text, never a `loc-key`: an installed app may lack a key
that the server knows, and iOS then shows the key. `push-text.ts` holds the
words in `ja`, `en`, `ko`, `zh-Hans`, and `zh-Hant`. The language is the
device registration's `locale`, which the app sets to the language it displays
(`Bundle.main.preferredLocalizations`). A missing or unsupported locale means
Japanese. Names of plans, items, circles, and people stay as entered.

### Shared Plan alerts

Every event stays in the inbox. Alerts are grouped by device, plan, and
importance, which the fanout decides per recipient:

| Importance | Events                                                                | Sent after the last change (at most after the first) | Delivery                                    |
| :--------- | :-------------------------------------------------------------------- | :--------------------------------------------------- | :------------------------------------------ |
| `conflict` | A conflict that needs a choice                                        | At once                                              | `active`, sound                             |
| `personal` | Someone made the recipient a buyer, or removed an item they asked for | 15 s (60 s)                                          | `active`, sound                             |
| `routine`  | Everything else                                                       | 60 s (5 min)                                         | `passive`, no sound, one collapse ID a plan |

A group of one names the change and its circle; a larger group is one summary
("3件の変更"). The person who made a change never gets an alert for it.

Transient failures retry with backoff and a dead-letter queue. Expired
processing leases are put back into retry after a Worker termination. APNs responses
that prove a token is invalid disable that device. `BadDeviceToken` can also
mean a token of the other environment, so the other APNs host is asked once
before that; neither it nor `Forbidden` is retried. A rejected provider token is replaced when it
is at least 20 minutes old, and the deliveries wait in retry. The two-minute scheduled
handler recovers due D1 deliveries that were committed before a queue publish
failed.

## Retiring the initial C108 seed

The SQL seed is legacy bootstrap data and must not be reapplied after snapshot
publication is enabled. Once C108 has an active `crawler_snapshot_heads` row,
run `tools/retire-c108-legacy-realtime-seed.sql` once. Its leading guard aborts
the Wrangler SQL execution if no snapshot is active; it does not depend on an
explicit transaction. It removes only `source = 'seed:c108-local'` events and
dependent targets/heads plus unreferenced seed batches, posts/media, and C108
seed receipts. It does not alter circles, user data, or true realtime events.
