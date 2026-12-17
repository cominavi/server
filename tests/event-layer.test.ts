import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createHomepageApp } from "../src/api/app";
import { generateOpenAPIDocument } from "../src/api/openapi";
import {
  eventLayerCacheControl,
  serveEventLayer,
} from "../src/lib/event-layer/http";
import {
  createEventLayerRegistry,
  publishedEventLayers,
  type EventLayerDocument,
} from "../src/lib/event-layer/registry";
import { validateEventLayer } from "../src/lib/event-layer/validation";

const dataDirectory = join(import.meta.dirname, "../src/lib/event-layer/data");
const fixturePath = join(
  import.meta.dirname,
  "fixtures/event-layer.fixture.json",
);

function readJSON(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function fixture(): EventLayerDocument {
  return readJSON(fixturePath) as EventLayerDocument;
}

const environment = {} as Cloudflare.Env;
const executionContext = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
  exports: {},
  tracing: {},
} as unknown as ExecutionContext;

function app() {
  return createHomepageApp(() => new Response("astro", { status: 404 }));
}

test("the schema copies validate the cominavi/ios event layer fixture", () => {
  const result = validateEventLayer(fixture());
  assert.deepEqual(result.errors, []);
  assert.equal(result.valid, true);
});

test("every event layer data file is valid, named for its Comiket, and published", () => {
  const files = readdirSync(dataDirectory).filter((name) =>
    name.endsWith(".json"),
  );
  assert.ok(files.length > 0);
  const numbers: number[] = [];
  for (const file of files) {
    const document = readJSON(join(dataDirectory, file)) as EventLayerDocument;
    const result = validateEventLayer(document);
    assert.deepEqual(result.errors, [], `${file} is invalid`);
    assert.equal(file, `comiket-${document.comiketNo}.json`);
    for (const feature of document.features as Array<{
      properties: Record<string, unknown>;
    }>) {
      assert.ok(feature.properties.source, `${file}: a feature has no source`);
      assert.ok(
        feature.properties.checkedOn,
        `${file}: a feature has no checkedOn`,
      );
    }
    numbers.push(document.comiketNo);
  }
  assert.deepEqual(
    publishedEventLayers.map((document) => document.comiketNo).sort(),
    numbers.sort(),
    "every file in data/ must be listed in publishedEventLayers, and only those",
  );
});

test("a feature without a source fails validation", () => {
  const document = fixture();
  const feature = document.features[0] as {
    properties: Record<string, unknown>;
  };
  delete feature.properties.source;
  const result = validateEventLayer(document);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("no source")));
});

test("a feature without checkedOn, or with a non-official source, fails validation", () => {
  const withoutDate = fixture();
  delete (withoutDate.features[1] as { properties: Record<string, unknown> })
    .properties.checkedOn;
  assert.equal(validateEventLayer(withoutDate).valid, false);

  const fromOSM = fixture();
  (
    fromOSM.features[1] as { properties: Record<string, unknown> }
  ).properties.source = {
    kind: "osm",
    url: "https://www.openstreetmap.org/way/1",
    osm: "way/1",
  };
  assert.equal(validateEventLayer(fromOSM).valid, false);

  const hostlessURL = fixture();
  (
    hostlessURL.features[1] as { properties: Record<string, unknown> }
  ).properties.source = { kind: "official", url: "https://" };
  assert.equal(validateEventLayer(hostlessURL).valid, false);
});

test("duplicate feature ids fail validation", () => {
  const document = fixture();
  document.features.push(structuredClone(document.features[0]));
  const result = validateEventLayer(document);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes("duplicate id")));
});

test("the fixture round-trips through the HTTP layer with a strong ETag and 304", async () => {
  const registry = createEventLayerRegistry([fixture()]);
  const response = await serveEventLayer(
    new Request("https://cominavi.net/api/v2/event-layers/109"),
    "109",
    registry,
  );
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("Content-Type") ?? "",
    /^application\/json/,
  );
  assert.equal(response.headers.get("Cache-Control"), eventLayerCacheControl);
  const body = new Uint8Array(await response.arrayBuffer());
  assert.deepEqual(JSON.parse(new TextDecoder().decode(body)), fixture());
  const etag = response.headers.get("ETag");
  assert.equal(
    etag,
    `"sha256-${createHash("sha256").update(body).digest("hex")}"`,
  );

  for (const ifNoneMatch of [etag!, `W/${etag}`, `"other", ${etag}`, "*"]) {
    const conditional = await serveEventLayer(
      new Request("https://cominavi.net/api/v2/event-layers/109", {
        headers: { "If-None-Match": ifNoneMatch },
      }),
      "109",
      registry,
    );
    assert.equal(conditional.status, 304, ifNoneMatch);
    assert.equal(conditional.headers.get("ETag"), etag);
    assert.equal(
      conditional.headers.get("Cache-Control"),
      eventLayerCacheControl,
    );
    assert.equal(await conditional.text(), "");
  }

  const stale = await serveEventLayer(
    new Request("https://cominavi.net/api/v2/event-layers/109", {
      headers: { "If-None-Match": '"sha256-0000"' },
    }),
    "109",
    registry,
  );
  assert.equal(stale.status, 200);

  for (const ifNoneMatch of ['"old,*,tag"', 'W/"a", "b"']) {
    const other = await serveEventLayer(
      new Request("https://cominavi.net/api/v2/event-layers/109", {
        headers: { "If-None-Match": ifNoneMatch },
      }),
      "109",
      registry,
    );
    assert.equal(other.status, 200, ifNoneMatch);
  }

  const again = await registry.find(109);
  assert.equal(again?.etag, etag, "the representation is computed once");
});

test("the service serves the published C109 layer, 304s, and rejects unknown Comikets", async () => {
  const response = await app().fetch(
    new Request("https://cominavi.net/api/v2/event-layers/109"),
    environment,
    executionContext,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), eventLayerCacheControl);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  const document = await response.json<EventLayerDocument>();
  assert.equal(document.schema, "cominavi.event-layer");
  assert.equal(document.comiketNo, 109);
  const etag = response.headers.get("ETag");
  assert.match(etag ?? "", /^"sha256-[0-9a-f]{64}"$/);

  const notModified = await app().fetch(
    new Request("https://cominavi.net/api/v2/event-layers/109", {
      headers: { "If-None-Match": etag! },
    }),
    environment,
    executionContext,
  );
  assert.equal(notModified.status, 304);

  const head = await app().fetch(
    new Request("https://cominavi.net/api/v2/event-layers/109", {
      method: "HEAD",
    }),
    environment,
    executionContext,
  );
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("ETag"), etag);
  assert.equal(await head.text(), "");

  const unknown = await app().fetch(
    new Request("https://cominavi.net/api/v2/event-layers/999"),
    environment,
    executionContext,
  );
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), {
    error: "event_layer_not_found",
    message: "No event layer is published for Comiket 999.",
  });

  assert.equal(unknown.headers.get("Access-Control-Allow-Origin"), "*");

  const preflight = await app().fetch(
    new Request("https://cominavi.net/api/v2/event-layers/109", {
      method: "OPTIONS",
      headers: {
        Origin: "https://example.com",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "if-none-match",
      },
    }),
    environment,
    executionContext,
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
  assert.match(
    preflight.headers.get("Access-Control-Allow-Headers") ?? "",
    /If-None-Match/i,
  );
  assert.match(
    preflight.headers.get("Access-Control-Allow-Methods") ?? "",
    /GET/,
  );

  for (const malformed of ["abc", "0", "0109", "10000"]) {
    const invalid = await app().fetch(
      new Request(`https://cominavi.net/api/v2/event-layers/${malformed}`),
      environment,
      executionContext,
    );
    assert.equal(invalid.status, 400, malformed);
    assert.equal(
      (await invalid.json<{ error: string }>()).error,
      "invalid_comiket_no",
    );
  }
});

test("the OpenAPI contract documents the public event layer operation", async () => {
  const document = await generateOpenAPIDocument();
  const operation = document.paths?.["/api/v2/event-layers/{comiketNo}"]?.get;
  assert.equal(operation?.operationId, "getEventLayer");
  assert.deepEqual(operation?.security, []);
  assert.ok(operation?.responses?.["304"]);
  assert.ok(operation?.responses?.["404"]);
});

// The schema files and the fixture are byte-for-byte copies of
// cominavi/ios Tools/MapData at 803cd5489f9698c81663180d10f200558e9fe89d (cominavi/ios#238).
// A formatter or a hand edit changes these hashes; re-copy from ios instead.
test("the schema copies and the fixture are verbatim copies of cominavi/ios", () => {
  const expected: Record<string, string> = {
    "../src/lib/event-layer/schema/common.v1.schema.json":
      "28cac135a363eac885eac2b4485dd54db5dfdd70b46f2d6d2dc175b888e5972a",
    "../src/lib/event-layer/schema/event-layer.v1.schema.json":
      "c4fc67993646877d57ced3026cf2ba362ab6ee576ebe23ac0bccbe425cc28510",
    "fixtures/event-layer.fixture.json":
      "97844fb56a38cad0c185f7125c3ec7a072b353f01a20e9886086ad8c5d8a1ba1",
  };
  for (const [path, sha256] of Object.entries(expected)) {
    const bytes = readFileSync(join(import.meta.dirname, path));
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      sha256,
      path,
    );
  }
});
