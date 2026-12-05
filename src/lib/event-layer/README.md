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
   or `officialX`) and `checkedOn`. Set `publishedAt` to now and
   `informationAsOf` to the date of the newest official information.
2. A new Comiket: add the file and one entry in `publishedEventLayers`.
3. `pnpm test:agent event-layer`, then open a pull request. Merging to `main`
   runs the tests and deploys; clients see the change within five minutes.
