import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as Sentry from "@sentry/hono/cloudflare";
import { Hono } from "hono";
import { diagnosticLog } from "../src/lib/server/diagnostic-log";
import { createHomepageSentryOptions } from "../src/api/app";
import { scrubPlanSyncEvent } from "../src/lib/server/plan-sync-diagnostics";
import { isCredentialRoute } from "../src/lib/server/sentry-credentials";

// Every value that must stay in the Worker contains this marker.
const secret = "MUST-NOT-LEAVE";

const { paths } = JSON.parse(
  readFileSync(
    new URL("../openapi/cominavi-openapi.json", import.meta.url),
    "utf8",
  ),
) as { paths: Record<string, unknown> };
const authPaths = Object.keys(paths).filter((path) =>
  path.startsWith("/api/v2/auth/"),
);

function credentialRequest(path: string): Request {
  return new Request(`https://cominavi.invalid${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      Cookie: `session=${secret}; lang=${secret}`,
      "Content-Type": "application/json",
      Referer: `https://cominavi.invalid/auth/google?nonce=${secret}`,
      "User-Agent": "ComiNavi iOS",
    },
    body: JSON.stringify({ refreshToken: secret, completionCode: secret }),
  });
}

/**
 * Sends one request through the real SDK middleware with the production
 * options, and returns the event payloads that reach the transport.
 */
async function capture(
  request: Request,
  handler: () => Response | Promise<Response>,
  overrides: Partial<Sentry.CloudflareOptions> = {},
  bindings: Record<string, string> = {},
): Promise<{ payloads: Record<string, any>[]; wire: string }> {
  const envelopes: string[] = [];
  const pending: Promise<unknown>[] = [];
  const app = new Hono();
  app.use(
    Sentry.sentry(app, {
      ...createHomepageSentryOptions(),
      enabled: true,
      ...overrides,
      transport: (options) =>
        Sentry.createTransport(options, async ({ body }) => {
          envelopes.push(
            typeof body === "string" ? body : new TextDecoder().decode(body),
          );
          return { statusCode: 200 };
        }),
    }),
  );
  app.onError((_error, context) => context.text("failed", 500));
  // A wildcard route, so that the transaction name does not show the path.
  app.all("/*", async (context) => {
    await context.req.text();
    return handler();
  });
  const response = await app.fetch(request, bindings, {
    waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext);
  // The SDK ends the span of a streamed response when its body is read.
  await response.text();
  await Promise.all(pending);
  const payloads = envelopes.flatMap((envelope) =>
    envelope
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, any>)
      .filter((item) => "event_id" in item && "platform" in item),
  );
  return { payloads, wire: envelopes.join("\n") };
}

test("Worker logs carry the explicit production environment in the SDK envelope", async () => {
  const config = JSON.parse(
    readFileSync("wrangler.jsonc", "utf8")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,(\s*[}\]])/g, "$1"),
  );
  const { wire } = await capture(
    new Request("https://cominavi.invalid/"),
    () => {
      diagnosticLog("scheduled_task", { task: "fixture", outcome: "success" });
      return new Response("ok");
    },
    { tracesSampleRate: 0 },
    { SENTRY_ENVIRONMENT: config.vars.SENTRY_ENVIRONMENT },
  );
  const log = wire
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => JSON.parse(line).items ?? [])
    .find((item) => item.body === "scheduled_task");
  assert.equal(log?.attributes?.["sentry.environment"]?.value, "production");
});

test("the OpenAPI document lists the sign-in routes that this file covers", () => {
  assert.ok(authPaths.includes("/api/v2/auth/refresh"));
  assert.ok(authPaths.includes("/api/v2/auth/logout"));
});

for (const path of [
  ...authPaths,
  "/api/v2/me/identities/circlems/complete",
  "/auth/google",
  "/auth/apple/",
  // Astro serves the entry page for these spellings.
  "//auth/google",
  "/auth//google",
  "/%61uth/google",
  "/%2561uth/google",
]) {
  test(`transactions and errors of ${path} contain no credential`, async () => {
    const transaction = await capture(
      credentialRequest(path),
      () => new Response("ok"),
    );
    assert.deepEqual(
      transaction.payloads.map(({ type }) => type),
      ["transaction"],
    );
    assert.equal(transaction.payloads[0]!.request.data, undefined);
    assert.equal(
      transaction.payloads[0]!.request.headers["user-agent"],
      undefined,
    );
    assert.doesNotMatch(transaction.wire, new RegExp(secret));

    const failure = await capture(credentialRequest(path), () => {
      throw new Error("defect");
    });
    const error = failure.payloads.find(({ exception }) => exception);
    assert.ok(error);
    assert.equal(error.exception.values[0].value, "Server operation failed");
    assert.equal(error.request.url, `https://cominavi.invalid${path}`);
    assert.doesNotMatch(failure.wire, new RegExp(secret));
  });
}

test("the hooks alone remove a body that the SDK did capture", async () => {
  // The default integration ignores `ignoreRequestBody`, as an SDK change
  // could.
  const integrations = (defaults: { name: string }[]) =>
    defaults as ReturnType<typeof Sentry.getDefaultIntegrations>;
  for (const handler of [
    () => new Response("ok"),
    () => {
      throw new Error("defect");
    },
  ]) {
    const { payloads, wire } = await capture(
      credentialRequest("/api/v2/auth/refresh"),
      handler,
      { integrations },
    );
    assert.ok(payloads.length > 0);
    assert.doesNotMatch(wire, new RegExp(secret));
  }
});

test("the Circle.ms callback keeps its path and loses its query string", async () => {
  for (const path of [
    "/oauth/circlems/landing",
    "//oauth/circlems/landing",
    "/%6Fauth/circlems/landing",
    "/%256Fauth/circlems/landing",
  ]) {
    const { payloads, wire } = await capture(
      new Request(
        `https://cominavi.invalid${path}?code=${secret}&state=${secret}`,
      ),
      () => new Response(null, { status: 303 }),
    );
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0]!.request.url, `https://cominavi.invalid${path}`);
    assert.equal(payloads[0]!.contexts.trace.data["url.path"], path);
    assert.doesNotMatch(wire, new RegExp(secret));
  }
});

test("invitation tokens in a path are replaced", async () => {
  for (const [path, redacted] of [
    [`/join/${secret}`, "/join/[token]"],
    [`/join/${secret}/avatar?size=2`, "/join/[token]/avatar"],
    [`//join/${secret}`, "//join/[token]"],
    [`/%6Aoin/${secret}`, "/join/[token]"],
    [`/%6Aoin/${secret}?x=%ZZ&q=%E3%81%82`, "/join/[token]"],
    [`/join/%20${secret}`, "/join/[token]"],
    [`/api/v2/invitations/${secret}`, "/api/v2/invitations/{token}"],
    [
      `/api/v2/invitations/${secret}/accept`,
      "/api/v2/unmatched", // GET cannot accept an invitation.
    ],
  ] as const) {
    for (const handler of [
      () => new Response("ok"),
      () => {
        throw new Error("defect");
      },
    ]) {
      const { payloads, wire } = await capture(
        new Request(`https://cominavi.invalid${path}`, {
          headers: { Referer: `https://cominavi.invalid/join/${secret}` },
        }),
        handler,
      );
      assert.ok(payloads.length > 0);
      for (const { request } of payloads) {
        assert.equal(request.url, `https://cominavi.invalid${redacted}`);
        assert.equal(request.headers.referer, undefined);
      }
      assert.doesNotMatch(wire, new RegExp(secret));
    }
  }
});

test("names that contain an invitation path lose the token", async () => {
  const options = createHomepageSentryOptions();
  const event = await options.beforeSend?.(
    { type: undefined, transaction: `GET /join/${secret}` },
    {},
  );
  assert.equal(event?.transaction, "GET /join/[token]");
  const span = options.beforeSendSpan?.({
    span_id: "fedcba9876543210",
    start_timestamp: 1_700_000_000,
    trace_id: "0123456789abcdef0123456789abcdef",
    description: `GET /join/${secret}`,
    data: {},
  });
  assert.equal(span?.description, "GET /join/[token]");
});

test("a transaction name is enough to recognize a sign-in route", async () => {
  const event = await createHomepageSentryOptions().beforeSend?.(
    {
      type: undefined,
      transaction: "POST /api/v2/auth/refresh",
      request: { data: secret, cookies: { session: secret } },
    },
    {},
  );
  assert.deepEqual(event?.request, {});
});

test("only sign-in routes match", () => {
  for (const target of [
    "https://cominavi.invalid/api/v2/me",
    "https://cominavi.invalid/api/v2/me/avatar",
    "https://cominavi.invalid/api/v2/favorites?next=/auth/google",
    "/api/v2/authors",
    "/oauth2/token",
    "GET /api/v2/*",
    "/%E0%A4%A",
    undefined,
  ]) {
    assert.equal(isCredentialRoute(target), false, String(target));
  }
});

test("profile data, queries, bearer tokens and cookies never reach the transport", async () => {
  const { payloads, wire } = await capture(
    new Request("https://cominavi.invalid/api/v2/me?view=full", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${secret}`,
        Cookie: `session=${secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ displayName: "kept" }),
    }),
    () => new Response("ok"),
  );
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0]!.request.data, undefined);
  assert.doesNotMatch(wire, /kept/);
  assert.equal(payloads[0]!.request.query_string, undefined);
  assert.doesNotMatch(wire, new RegExp(secret));
});

test("standalone spans of sign-in routes contain no credential", () => {
  const span = createHomepageSentryOptions().beforeSendSpan?.({
    span_id: "fedcba9876543210",
    start_timestamp: 1_700_000_000,
    trace_id: "0123456789abcdef0123456789abcdef",
    description: "POST /api/v2/*",
    data: {
      "url.path": "/api/v2/auth/refresh",
      "url.full": `https://cominavi.invalid/api/v2/auth/refresh?x=${secret}`,
      url: `https://cominavi.invalid/api/v2/auth/refresh?x=${secret}`,
      "url.query": `?x=${secret}`,
      "http.query": `?x=${secret}`,
      "http.request.body.data": secret,
      "http.request.header.authorization": secret,
      "http.request.header.cookie.lang": secret,
      "http.response.status_code": 401,
    },
  });
  assert.deepEqual(span?.data, {
    "url.path": "/api/v2/auth/refresh",
    "url.full": "https://cominavi.invalid/api/v2/auth/refresh",
    url: "https://cominavi.invalid/api/v2/auth/refresh",
    "http.response.status_code": 401,
  });
});

test("scrubPlanSyncEvent, the Durable Object hook, drops the whole request", async () => {
  const { payloads, wire } = await capture(
    credentialRequest("/api/v2/auth/refresh"),
    () => {
      throw new Error(secret);
    },
    // A copy of the wrapper options in src/worker.ts, which Node cannot import.
    {
      tracesSampleRate: undefined,
      enableLogs: false,
      dataCollection: undefined,
      sendDefaultPii: false,
      maxBreadcrumbs: 0,
      integrations: (defaults) => defaults,
      beforeSend: scrubPlanSyncEvent,
      beforeSendTransaction: undefined,
      beforeSendSpan: undefined,
    },
  );
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0]!.logger, "shared_plan_sync");
  assert.doesNotMatch(wire, new RegExp(secret));
});

test("a wildcard handler produces the same route on the SDK transaction and error", async () => {
  const { payloads, wire } = await capture(
    new Request(
      "https://cominavi.invalid/api/v2/catalogs/109/versions/" +
        secret +
        "/artifact?q=" +
        secret,
      { headers: { "User-Agent": secret } },
    ),
    () => {
      throw new Error(secret);
    },
  );
  assert.ok(payloads.some((p) => p.type === "transaction"));
  assert.ok(payloads.some((p) => p.exception));
  for (const event of payloads) {
    assert.equal(
      event.transaction,
      "GET /api/v2/catalogs/{comiketNo}/versions/{versionID}/artifact",
    );
  }
  assert.doesNotMatch(wire, new RegExp(secret));
});
