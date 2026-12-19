import assert from "node:assert/strict";
import test from "node:test";
import {
  createHomepageSentryOptions,
  sentrySensitiveCrawlerRequestHeaders,
} from "../src/api/app";

test("Sentry never collects crawler authentication headers", async () => {
  const options = createHomepageSentryOptions();
  assert.deepEqual(options.dataCollection?.httpHeaders?.request, {
    deny: [...sentrySensitiveCrawlerRequestHeaders],
  });

  const event = {
    type: undefined,
    request: {
      headers: {
        "X-ComiNavi-Signature": "signature-must-not-leave-the-worker",
        "x-cominavi-timestamp": "timestamp-must-not-leave-the-worker",
        "Idempotency-Key": "request-id-must-not-leave-the-worker",
        "User-Agent": "ComiNavi collector",
      },
    },
    spans: [
      {
        span_id: "0123456789abcdef",
        start_timestamp: 1_700_000_000,
        trace_id: "0123456789abcdef0123456789abcdef",
        data: {
          "http.request.header.x_cominavi_signature":
            "signature-must-not-leave-the-worker",
          "http.request.header.x_cominavi_timestamp":
            "timestamp-must-not-leave-the-worker",
          "http.request.header.idempotency_key":
            "request-id-must-not-leave-the-worker",
          "http.request.header.user_agent": "ComiNavi collector",
        },
      },
    ],
  };

  const scrubbed = await options.beforeSend?.(event, {});
  assert.ok(scrubbed);
  assert.deepEqual(scrubbed.request?.headers, {
    "User-Agent": "ComiNavi collector",
  });
  assert.deepEqual(scrubbed.spans?.[0]?.data, {
    "http.request.header.user_agent": "ComiNavi collector",
  });

  const serialized = JSON.stringify(scrubbed);
  assert.doesNotMatch(serialized, /signature-must-not-leave-the-worker/);
  assert.doesNotMatch(serialized, /timestamp-must-not-leave-the-worker/);
  assert.doesNotMatch(serialized, /request-id-must-not-leave-the-worker/);

  const scrubbedSpan = options.beforeSendSpan?.({
    span_id: "fedcba9876543210",
    start_timestamp: 1_700_000_000,
    trace_id: "fedcba9876543210fedcba9876543210",
    data: {
      "http.request.header.x_cominavi_signature":
        "streamed-signature-must-not-leave-the-worker",
      "http.request.header.user_agent": "ComiNavi collector",
    },
  });
  assert.deepEqual(scrubbedSpan?.data, {
    "http.request.header.user_agent": "ComiNavi collector",
  });
});

test("Shared Plan HTTP diagnostics survive enrichment without user or bootstrap content", async () => {
  const options = createHomepageSentryOptions();
  for (const request of [
    {
      method: "GET",
      url: "https://example.invalid/api/v2/plans/SECRET/sync?key=SECRET",
    },
    { method: "POST", url: "https://example.invalid/api/v2/plans" },
  ]) {
    const scope = {
      request: { ...request, headers: { Authorization: "SECRET" } },
      extra: { document: "SECRET" },
      user: { id: "SECRET" },
      breadcrumbs: [{ message: "SECRET" }],
    };
    const event = await options.beforeSend?.(
      {
        ...scope,
        type: undefined,
        logger: "shared_plan_sync",
        tags: { stage: "snapshot", code: "invalid_snapshot_schema" },
        contexts: { plan_sync: { httpStatus: 200, body: "SECRET" } },
      },
      {},
    );
    assert.ok(event);
    assert.equal(event.tags?.code, "invalid_snapshot_schema");
    assert.equal(event.contexts?.plan_sync?.httpStatus, 200);
    assert.doesNotMatch(JSON.stringify(event), /SECRET/);
    assert.equal(
      await options.beforeSendTransaction?.(
        {
          ...scope,
          type: "transaction",
          transaction: "GET /api/v2/SECRET",
        },
        {},
      ),
      null,
    );
  }
  assert.equal(
    await options.beforeSendTransaction?.(
      {
        type: "transaction",
        transaction: "GET /api/v2/plans/:planID/sync",
      },
      {},
    ),
    null,
  );
});

test("ordinary list traces survive and standalone sync spans lose HTTP data", async () => {
  const options = createHomepageSentryOptions();
  assert.ok(
    await options.beforeSendTransaction?.(
      { type: "transaction", transaction: "GET /api/v2/plans" },
      {},
    ),
  );
  const list = {
    span_id: "fedcba9876543210",
    start_timestamp: 1_700_000_000,
    trace_id: "0123456789abcdef0123456789abcdef",
    data: {
      "url.full": "https://example.invalid/api/v2/plans",
      "http.request.method": "GET",
    },
  };
  assert.deepEqual(options.beforeSendSpan?.(structuredClone(list)), list);
  const lowercase = {
    ...list,
    description: "get /api/v2/plans",
    data: { ...list.data, "http.request.method": 1 },
  };
  assert.deepEqual(
    options.beforeSendSpan?.(structuredClone(lowercase)),
    lowercase,
  );
  assert.deepEqual(
    options.beforeSendSpan?.({
      ...list,
      data: { ...list.data, "http.request.method": "POST" },
    })?.data,
    {},
  );
  assert.deepEqual(
    options.beforeSendSpan?.({
      ...list,
      data: { "url.full": list.data["url.full"] },
    })?.data,
    {},
  );
  for (const url of [
    "https://plan-sync.internal/snapshot",
    "https://example.invalid/api/v2/plans/SECRET/sync",
  ]) {
    const span: { description?: string } | undefined = options.beforeSendSpan?.(
      {
        span_id: "fedcba9876543210",
        start_timestamp: 1_700_000_000,
        trace_id: "0123456789abcdef0123456789abcdef",
        description: "GET " + url,
        data: { "url.full": url, "http.response.body": "SECRET" },
      },
    );
    assert.equal(span?.description, "Shared Plan sync");
    assert.doesNotMatch(JSON.stringify(span), /SECRET/);
  }
});
