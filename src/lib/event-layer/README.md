# Event layer

Serves `GET /api/v2/event-layers/{comiketNo}` (cominavi/cominavi#77). The
contract is owned by cominavi/ios: `docs/design/map-vector.md` and
`Tools/MapData/schema/`.

| Path | Layer |
| :--- | :--- |
| `data/comiket-<N>.json` | Data: one event layer per Comiket, listed in `registry.ts`. |
| `schema/*.v1.schema.json` | Verbatim copies of the ios schemas. Do not format or edit; copy again from ios. |
| `validation.ts` | Validation, used by `tests/event-layer.test.ts` only. |
| `registry.ts` | Loads the files; computes the served bytes and ETag once. |
| `http.ts` | The HTTP response: ETag, `If-None-Match` → 304, cache headers, errors. |

## Correct or add data

1. Edit `data/comiket-<N>.json`. Every feature needs `source` (kind `official`
   or `officialX`) and `checkedOn`. Set `publishedAt` by the rule below and
   `informationAsOf` to the date of the newest official information.
2. A new Comiket: add the file and one entry in `publishedEventLayers`.
3. `pnpm test:agent event-layer`, then open a pull request. Merging to `main`
   runs the tests and deploys; clients see the change within five minutes.

## `publishedAt`

A new `publishedAt` = max(now, previous `publishedAt` + 1 minute), in JST with
the offset (`+09:00`).

The app keeps the file with the newest `publishedAt` and ignores a file from the
server that is older than the one it has. So `publishedAt` must always increase,
and it must not be later than the time of the deploy: a later value blocks every
edit that is published before that time. If a file has a `publishedAt` in the
future, do not move it back. Use the previous value + 1 minute until the clock
passes it.
