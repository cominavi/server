import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createHomepageApp } from "../src/api/app";
import { generateOpenAPIDocument } from "../src/api/openapi";
import { normalizeShinagakiAnalysis } from "../src/lib/server/shinagaki-analysis";
import { prepareShinagakiAnalysisImport } from "../tools/prepare-shinagaki-analysis-import";
import { SQLiteD1Database } from "./sqlite-d1";

const executionContext = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
  exports: {},
  tracing: {},
} as unknown as ExecutionContext;

const snapshotRevision = "a".repeat(64);
const menuPost = "2000000000000000202";
const path = `/api/v2/events/109/posts/${menuPost}/shinagaki-analysis`;

test("the post route serves both generations of imported analyses with cache headers", async () => {
  const { database, revision } = await importedDatabase();
  const env = { COMINAVI_DB: database.binding } as Cloudflare.Env;
  const app = createHomepageApp(() => new Response("astro"));
  const get = (url: string, headers?: Record<string, string>) =>
    app.fetch(
      new Request(`https://cominavi.net${url}`, { headers }),
      env,
      executionContext,
    );

  const response = await get(path);
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(
    response.headers.get("Cache-Control"),
    "public, max-age=300, stale-while-revalidate=300, stale-if-error=86400",
  );
  assert.equal(
    response.headers.get("Cloudflare-CDN-Cache-Control"),
    "public, max-age=300, stale-while-revalidate=300, stale-if-error=86400",
  );
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  const etag = response.headers.get("ETag");
  assert.match(etag ?? "", /^"sha256-[0-9a-f]{64}"$/);
  const body = await response.text();
  // Names that only the catalog may state, and reviewer-only free text, stay
  // in the database.
  for (const secret of [
    "Fixture Circle",
    "fixture_pen",
    "evidence",
    "visual_description",
  ]) {
    assert.ok(!body.includes(secret), secret);
  }
  assert.deepEqual(JSON.parse(body), {
    eventNumber: 109,
    postID: menuPost,
    revision,
    analysis: {
      model: "claude-sonnet-5-6",
      status: "complete",
      confidence: 0.93,
      usable: true,
      verdict: "menu",
      summary: {
        ja: "新刊1種、既刊セットあり",
        zhHans: "新刊1种，另有旧刊套装",
        en: "One new book and a back-issue set",
      },
      printed: { day: 2, hall: "東7", space: "A-12a" },
      otherSpaces: [{ day: 3, space: "ね-03b", role: "consignment" }],
      paymentMethods: ["cash", "paypay"],
      hasR18: true,
      conflictCount: 1,
      products: [
        {
          id: "product_001",
          name: "夜明けの本",
          nameZhHans: "黎明之书",
          releaseStatus: "new",
          category: "book",
          productType: "漫画",
          medium: "manga",
          origin: "fanwork",
          franchise: "ブルーアーカイブ",
          otherFranchises: ["原神"],
          characters: ["砂狼シロコ"],
          pairings: ["先生×シロコ"],
          contentTags: ["nl"],
          ageRating: "R18",
          priceJPY: 700,
          size: "B5",
          pageCount: 28,
          quantityLimit: 2,
          saleDays: [2],
          venueOnly: true,
          mailOrder: "planned",
          availability: "available",
          confidence: 0.95,
        },
        {
          id: "product_002",
          releaseStatus: "existing",
          category: "merchandise",
          medium: "unknown",
          origin: "unknown",
          otherFranchises: [],
          characters: [],
          pairings: [],
          contentTags: [],
          ageRating: "all_ages",
          priceJPY: 0,
          saleDays: [],
          mailOrder: "unknown",
          availability: "unknown",
          confidence: 0.8,
        },
      ],
      offers: [
        {
          id: "offer_001",
          name: "既刊セット",
          type: "bundle",
          priceJPY: 1200,
          contents: [
            { productID: "product_001", quantity: 1, role: "main" },
            { productID: "product_002", quantity: 2, role: "bonus" },
          ],
          condition: "先着30名",
          quantityLimit: 1,
          confidence: 0.9,
        },
      ],
    },
  });

  // The Comiket 108 generation: names come out of their wrappers.
  const older = await get(
    "/api/v2/events/109/posts/2000000000000000201/shinagaki-analysis",
  );
  assert.deepEqual(await older.json(), {
    eventNumber: 109,
    postID: "2000000000000000201",
    revision,
    analysis: {
      model: "gpt-fixture",
      status: "partial",
      confidence: 0.88,
      usable: true,
      printed: { day: 1, hall: "東７", space: "B19a" },
      otherSpaces: [],
      paymentMethods: [],
      hasR18: false,
      conflictCount: 0,
      products: [
        {
          id: "product_001",
          name: "STARDUST",
          nameZhHans: "星尘",
          releaseStatus: "new",
          category: "book",
          productType: "イラスト本",
          medium: "illustration",
          origin: "fanwork",
          franchise: "ホロライブ",
          otherFranchises: [],
          characters: ["常闇トワ"],
          pairings: ["すいトワ"],
          contentTags: [],
          ageRating: "all_ages",
          priceJPY: 1000,
          soldSeparately: true,
          size: "B5",
          pageCount: 28,
          saleDays: [],
          mailOrder: "unknown",
          availability: "available",
          confidence: 0.97,
        },
      ],
      offers: [],
    },
  });

  const unchanged = await get(path, { "If-None-Match": `W/${etag}` });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.get("ETag"), etag);
  assert.equal(await unchanged.text(), "");

  // A post the model rejected is returned, marked, and carries no items. It
  // is filed under two circles in production, which the import accepts.
  const rejected = await get(
    "/api/v2/events/109/posts/2000000000000000203/shinagaki-analysis",
  );
  const rejectedBody = await rejected.json<{
    analysis: Record<string, unknown>;
  }>();
  assert.equal(rejectedBody.analysis.usable, false);
  assert.equal(rejectedBody.analysis.verdict, "not_menu");
  assert.deepEqual(rejectedBody.analysis.products, []);
  assert.deepEqual(
    database.rows(
      "SELECT post_id, wc_id FROM shinagaki_analysis_records ORDER BY post_id",
    ),
    [
      { post_id: "2000000000000000201", wc_id: 9001 },
      { post_id: "2000000000000000202", wc_id: 9001 },
      { post_id: "2000000000000000203", wc_id: 9002 },
    ],
  );

  // A post without an analysis and an event without an import are answers
  // that a cache may keep, not errors.
  const none = await get("/api/v2/events/109/posts/77/shinagaki-analysis");
  assert.equal(none.status, 200);
  assert.match(none.headers.get("Cache-Control") ?? "", /^public, max-age=300/);
  assert.deepEqual(await none.json(), {
    eventNumber: 109,
    postID: "77",
    revision,
  });
  const noImport = await get(
    `/api/v2/events/110/posts/${menuPost}/shinagaki-analysis`,
  );
  assert.deepEqual(await noImport.json(), {
    eventNumber: 110,
    postID: menuPost,
    revision: "none",
  });

  // Only the event's active import is read. A record of an older import, or
  // of another event, is never returned for this event.
  const olderRevision = "b".repeat(64);
  database.native.exec(`
    INSERT INTO crawler_snapshot_versions VALUES (108, '${snapshotRevision}');
    INSERT INTO catalog_stable_circles VALUES (108, 9001);
    INSERT INTO shinagaki_analysis_versions
      SELECT event_number, '${olderRevision}', schema_version,
             '${"c".repeat(64)}', source_index_sha256, source_snapshot_revision,
             source_snapshot_generation, models_json, model_count, record_count,
             complete_count, partial_count, insufficient_count, product_count,
             offer_count, conflict_record_count, conflict_count,
             result_json_bytes, imported_at
      FROM shinagaki_analysis_versions WHERE revision = '${revision}';
    INSERT INTO shinagaki_analysis_versions
      SELECT 108, revision, schema_version, source_archive_sha256,
             source_index_sha256, source_snapshot_revision,
             source_snapshot_generation, models_json, model_count, record_count,
             complete_count, partial_count, insufficient_count, product_count,
             offer_count, conflict_record_count, conflict_count,
             result_json_bytes, imported_at
      FROM shinagaki_analysis_versions WHERE revision = '${revision}';
    INSERT INTO shinagaki_analysis_records
      SELECT event_number, '${olderRevision}', '77', wc_id, author_handle,
             model, status, overall_confidence, product_count, offer_count,
             conflict_count, result_sha256, result_json
      FROM shinagaki_analysis_records WHERE post_id = '${menuPost}';
    INSERT INTO shinagaki_analysis_records
      SELECT 108, revision, '78', wc_id, author_handle, model, status,
             overall_confidence, product_count, offer_count, conflict_count,
             result_sha256, result_json
      FROM shinagaki_analysis_records WHERE post_id = '${menuPost}';
  `);
  for (const postID of ["77", "78"]) {
    const other = await get(
      `/api/v2/events/109/posts/${postID}/shinagaki-analysis`,
    );
    assert.deepEqual(await other.json(), {
      eventNumber: 109,
      postID,
      revision,
    });
  }

  // Numbers that the import never checked still leave as valid values.
  database.native.exec(`
    UPDATE shinagaki_analysis_records
    SET conflict_count = 3,
        result_json = '${JSON.stringify({
          event: { day_number: 12 },
          products: [
            {
              id: "product_001",
              price_jpy: 1e20,
              confidence: -1,
              specifications: { page_count: -3 },
              sales_conditions: { quantity_limit: 1.5, sale_days: [0, 3, 10] },
            },
          ],
          offers: [
            {
              id: "offer_001",
              price_jpy: -100,
              contents: [{ product_id: "product_001", quantity: -2 }],
            },
          ],
        })}'
    WHERE post_id = '2000000000000000201'
  `);
  const hostile = await get(
    "/api/v2/events/109/posts/2000000000000000201/shinagaki-analysis",
  );
  assert.equal(hostile.status, 200, await hostile.clone().text());
  const hostileAnalysis = (
    await hostile.json<{ analysis: Record<string, unknown> }>()
  ).analysis;
  assert.equal(hostileAnalysis.conflictCount, 3);
  assert.deepEqual(hostileAnalysis.printed, {});
  assert.deepEqual(hostileAnalysis.products, [
    {
      id: "product_001",
      releaseStatus: "unknown",
      category: "other",
      medium: "unknown",
      origin: "unknown",
      otherFranchises: [],
      characters: [],
      pairings: [],
      contentTags: [],
      ageRating: "unknown",
      saleDays: [3],
      mailOrder: "unknown",
      availability: "unknown",
      confidence: 0,
    },
  ]);
  assert.deepEqual(hostileAnalysis.offers, [
    {
      id: "offer_001",
      type: "other",
      contents: [{ productID: "product_001", quantity: 1, role: "included" }],
      confidence: 0,
    },
  ]);

  // Only the canonical URL is cacheable.
  const withQuery = await get(`${path}?utm=1`);
  assert.equal(withQuery.status, 200);
  assert.equal(withQuery.headers.get("Cache-Control"), "private, no-store");
  assert.equal(withQuery.headers.get("ETag"), null);
  for (const invalid of [
    "/api/v2/events/109/posts/0/shinagaki-analysis",
    "/api/v2/events/109/posts/077/shinagaki-analysis",
    "/api/v2/events/109/posts/abc/shinagaki-analysis",
    `/api/v2/events/109/posts/${"1".repeat(25)}/shinagaki-analysis`,
    `/api/v2/events/0/posts/${menuPost}/shinagaki-analysis`,
  ]) {
    const response = await get(invalid);
    assert.equal(response.status, 400, invalid);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  }
});

test("a malformed stored result is read as far as it goes and never fails the response", () => {
  const record = {
    model: "m",
    status: "complete",
    overallConfidence: 7,
    conflictCount: 0,
  };
  assert.deepEqual(
    normalizeShinagakiAnalysis({ ...record, resultJSON: "not json" }),
    {
      model: "m",
      status: "complete",
      confidence: 1,
      usable: false,
      printed: {},
      otherSpaces: [],
      paymentMethods: [],
      hasR18: false,
      conflictCount: 0,
      products: [],
      offers: [],
    },
  );
  const odd = normalizeShinagakiAnalysis({
    ...record,
    resultJSON: JSON.stringify({
      event: { day_number: "2", area_or_hall: "  ", booth_code: 12 },
      summary: { ja: "", zh_hans: null },
      payment_methods: "cash",
      products: [
        "text",
        { name_original: "no id" },
        {
          id: "product_001",
          price_jpy: -5,
          characters: [{ name: "A" }, "A", { label: "B" }, 3],
          franchise: "ブルーアーカイブ",
          specifications: { page_count: 2.5 },
          sales_conditions: { sale_days: [0, 2, "3"], venue_only: "yes" },
          confidence: "high",
        },
      ],
      offers: [{ id: "offer_001", contents: [{ quantity: 1 }, null] }],
    }),
  });
  assert.deepEqual(odd.printed, {});
  assert.equal(odd.summary, undefined);
  assert.deepEqual(odd.paymentMethods, []);
  assert.deepEqual(odd.products, [
    {
      id: "product_001",
      releaseStatus: "unknown",
      category: "other",
      medium: "unknown",
      origin: "unknown",
      otherFranchises: [],
      characters: ["A"],
      pairings: [],
      contentTags: [],
      ageRating: "unknown",
      saleDays: [2],
      mailOrder: "unknown",
      availability: "unknown",
      confidence: 0,
    },
  ]);
  assert.deepEqual(odd.offers, [
    { id: "offer_001", type: "other", contents: [], confidence: 0 },
  ]);
  // The C108 generation has no verdict: something read means usable, also when
  // that is only a set, and an item sold only in a set says so.
  assert.equal(odd.usable, true);
  const setOnly = normalizeShinagakiAnalysis({
    ...record,
    resultJSON: JSON.stringify({ offers: [{ id: "offer_001" }] }),
  });
  assert.equal(setOnly.usable, true);
  const bundled = normalizeShinagakiAnalysis({
    ...record,
    resultJSON: JSON.stringify({
      products: [{ id: "product_001", standalone_available: false }],
    }),
  });
  assert.equal(bundled.products[0]?.soldSeparately, false);
});

test("the analysis contract is public and open to new vocabulary", async () => {
  const document = await generateOpenAPIDocument();
  const operation =
    document.paths?.[
      "/api/v2/events/{eventNumber}/posts/{postID}/shinagaki-analysis"
    ]?.get;
  assert.equal(operation?.operationId, "getPostShinagakiAnalysis");
  assert.deepEqual(operation?.security, []);
  assert.ok(operation?.responses?.["304"]);
  const success = JSON.stringify(operation?.responses?.["200"]);
  // A closed enum or a closed object in a generated client would turn a new
  // label value into a failed response on phones that cannot be updated.
  assert.doesNotMatch(success, /"enum"|"const"/);
  assert.doesNotMatch(success, /"additionalProperties":false/);
  assert.doesNotMatch(success, /"null"/);
});

async function importedDatabase(): Promise<{
  database: SQLiteD1Database;
  revision: string;
}> {
  const directory = mkdtempSync(join(tmpdir(), "cominavi-analysis-api-"));
  try {
    const extracted = join(directory, "extracted");
    const results = join(extracted, "output/results");
    mkdirSync(results, { recursive: true });
    const archivePath = join(directory, "analysis.tar");
    const snapshotPath = join(directory, "production.json");
    const outputPath = join(directory, "import.sql");
    writeFileSync(archivePath, "fixture archive bytes");
    const posts = [
      {
        id: "2000000000000000201",
        handle: "Alpha",
        wcIDs: [9001],
        model: "gpt-fixture",
        result: c108Result(),
      },
      {
        id: "2000000000000000202",
        handle: "Alpha",
        wcIDs: [9001],
        model: "claude-sonnet-5-6",
        result: c109Result(),
      },
      {
        id: "2000000000000000203",
        handle: "Beta",
        // Both halves of one table.
        wcIDs: [9003, 9002],
        model: "claude-sonnet-5-6",
        result: c109RejectedResult(),
      },
    ];
    for (const post of posts) {
      writeFileSync(
        join(results, `${post.id}.json`),
        JSON.stringify(post.result),
      );
    }
    writeFileSync(
      join(extracted, "output/index.jsonl"),
      posts
        .map((post) =>
          JSON.stringify({
            tweet_id: post.id,
            tweet_url: `https://x.com/${post.handle}/status/${post.id}`,
            author_handle: post.handle,
            model: post.model,
            status: post.result.status,
            overall_confidence: post.result.overall_confidence,
            product_count: post.result.products.length,
            offer_count: post.result.offers.length,
          }),
        )
        .join("\n") + "\n",
    );
    writeFileSync(
      snapshotPath,
      JSON.stringify({
        publicationRevision: snapshotRevision,
        publicationGeneration: 2,
        updates: posts.map((post) => ({
          stateKind: "shinagaki",
          confidence: "high",
          post: {
            id: post.id,
            author: { handle: post.handle },
            media: [{ key: `${post.id}-media` }],
          },
          circles: post.wcIDs.map((wcID) => ({ wcID })),
        })),
      }),
    );
    const summary = await prepareShinagakiAnalysisImport({
      archivePath,
      extractedDirectory: extracted,
      productionSnapshotPath: snapshotPath,
      outputPath,
      eventNumber: 109,
      importedAt: 1_798_000_000,
    });
    const database = new SQLiteD1Database(`
      CREATE TABLE crawler_snapshot_versions (
        event_number INTEGER NOT NULL,
        revision TEXT NOT NULL,
        PRIMARY KEY (event_number, revision)
      );
      CREATE TABLE catalog_stable_circles (
        comiket_no INTEGER NOT NULL,
        wc_id INTEGER NOT NULL,
        PRIMARY KEY (comiket_no, wc_id)
      );
      INSERT INTO crawler_snapshot_versions VALUES (109, '${snapshotRevision}');
      INSERT INTO catalog_stable_circles VALUES (109, 9001), (109, 9002), (109, 9003);
      ${readFileSync("migrations/0010_shinagaki_analysis.sql", "utf8")}
    `);
    database.native.exec(readFileSync(outputPath, "utf8"));
    return { database, revision: summary.revision };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// The shape of the Comiket 108 import: names wrapped in objects, the circle's
// names in the result, and free text for reviewers.
function c108Result() {
  return {
    status: "partial",
    overall_confidence: 0.88,
    event: {
      name: "コミックマーケット108",
      date: "2026-08-15",
      day_number: 1,
      venue: null,
      area_or_hall: "東７",
      booth_code: "B19a",
    },
    circle: {
      circle_name: "Fixture Circle",
      creator_name: "fixture_pen",
      account_handle: "Alpha",
      participation_type: "unknown",
    },
    products: [
      {
        id: "product_001",
        name_original: "STARDUST",
        name_zh: "星尘",
        release_status: "new",
        category: "book",
        product_type: "イラスト本",
        content_medium: "illustration",
        original_or_fanwork: "fanwork",
        franchise: { name: "ホロライブ", status: "inferred", confidence: 0.99 },
        characters: [
          { name: "常闇トワ", status: "inferred", confidence: 0.99 },
        ],
        pairings: [
          {
            name: "すいトワ",
            relationship_type: "pairing",
            status: "explicit",
          },
        ],
        themes: ["泳装"],
        age_rating: "all_ages",
        description_zh: "插画新刊",
        specifications: {
          size: "B5",
          page_count: 28,
          color: null,
          material: null,
          variant_count: null,
        },
        price_jpy: 1000,
        standalone_available: true,
        sales_conditions: {
          quantity_limit: null,
          randomized: false,
          choice_allowed: null,
          venue_only: null,
          mail_order: "unknown",
          availability: "available",
        },
        visual_description: { subjects: ["紫发角色"] },
        evidence: ["主图左侧明确标注「新刊」"],
        confidence: 0.97,
      },
    ],
    offers: [],
    genre_analysis: {},
    purchase_summary: {},
    uncertainties: [],
    conflicts: [],
    missing_information: [],
  };
}

// A merged result of `cominavi-shinagaki-label/2` (cominavi/collector
// `labeling/`): the label, then `derived` and `labeling`.
function c109Result() {
  return {
    contract: "cominavi-shinagaki-label/2",
    tweet_id: "2000000000000000202",
    verdict: "menu",
    verdict_reason_zh: "带价格的品书",
    event_match: "this_event",
    circle_match: "match",
    status: "complete",
    overall_confidence: 0.93,
    event: {
      name: "C109",
      day_number: 2,
      area_or_hall: "東7",
      booth_code: "A-12a",
    },
    circle: { participation_type: "direct" },
    other_spaces: [
      { day_number: 3, booth_code: "ね-03b", role: "consignment" },
    ],
    products: [
      {
        id: "product_001",
        name_original: "夜明けの本",
        name_zh: "黎明之书",
        release_status: "new",
        category: "book",
        product_type: "漫画",
        content_medium: "manga",
        original_or_fanwork: "fanwork",
        franchise: { name: "ブルーアーカイブ", status: "explicit" },
        other_franchises: ["原神"],
        characters: ["砂狼シロコ"],
        pairings: ["先生×シロコ"],
        content_tags: ["nl"],
        age_rating: "R18",
        price_jpy: 700,
        specifications: { size: "B5", page_count: 28 },
        sales_conditions: {
          quantity_limit: 2,
          sale_days: [2],
          venue_only: true,
          mail_order: "planned",
          availability: "available",
        },
        confidence: 0.95,
      },
      {
        id: "product_002",
        name_original: null,
        name_zh: null,
        release_status: "existing",
        category: "merchandise",
        product_type: null,
        content_medium: "unknown",
        original_or_fanwork: "unknown",
        franchise: { name: null, status: "unknown" },
        other_franchises: [],
        characters: [],
        pairings: [],
        content_tags: [],
        age_rating: "all_ages",
        price_jpy: 0,
        specifications: { size: null, page_count: null },
        sales_conditions: {
          quantity_limit: null,
          sale_days: [],
          venue_only: null,
          mail_order: "unknown",
          availability: "unknown",
        },
        confidence: 0.8,
      },
    ],
    offers: [
      {
        id: "offer_001",
        name_original: "既刊セット",
        name_zh: null,
        type: "bundle",
        price_jpy: 1200,
        contents: [
          { product_id: "product_001", quantity: 1, role: "main" },
          { product_id: "product_002", quantity: 2, role: "bonus" },
        ],
        purchase_condition: "先着30名",
        quantity_limit: 1,
        confidence: 0.9,
      },
    ],
    payment_methods: ["cash", "paypay"],
    summary: {
      ja: "新刊1種、既刊セットあり",
      zh_hans: "新刊1种，另有旧刊套装",
      en: "One new book and a back-issue set",
    },
    conflicts: [
      { field: "price", values: ["700", "800"], resolution: "image" },
    ],
    uncertainties: [],
    derived: {
      product_count: 2,
      offer_count: 1,
      new_product_count: 1,
      has_r18: true,
      wc_id: 9001,
      placement_check: "match",
      usable: true,
    },
    labeling: {
      model: "claude-sonnet-5-6",
      shard_id: "shard-0001",
      replaced_model: null,
      review_reasons: [],
    },
  };
}

function c109RejectedResult() {
  return {
    contract: "cominavi-shinagaki-label/2",
    tweet_id: "2000000000000000203",
    verdict: "not_menu",
    verdict_reason_zh: "只是插画",
    event_match: "not_shown",
    circle_match: "not_shown",
    status: "insufficient",
    overall_confidence: 0.9,
    event: {
      name: null,
      day_number: null,
      area_or_hall: null,
      booth_code: null,
    },
    circle: { participation_type: "unknown" },
    other_spaces: [],
    products: [],
    offers: [],
    payment_methods: [],
    summary: { ja: "イラストのみ", zh_hans: "仅插画", en: "Artwork only" },
    conflicts: [],
    uncertainties: [],
    derived: { product_count: 0, offer_count: 0, usable: false },
    labeling: { model: "claude-sonnet-5-6", shard_id: "shard-0001" },
  };
}
