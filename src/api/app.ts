import { normalizeAPIEvent, sanitizeTransport } from "./telemetry";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { onError } from "@orpc/server";
import * as Sentry from "@sentry/hono/cloudflare";
import {
  planSyncHTTP,
  reportSyncHTTPFailure,
  scrubPlanSyncEvent,
  serverSentryDSN,
} from "../lib/server/plan-sync-diagnostics";
import {
  scrubCredentialsFromSentryEvent,
  scrubCredentialsFromSentrySpan,
} from "../lib/server/sentry-credentials";
import { Hono } from "hono";
import { logger } from "hono/logger";
import type { Context } from "hono";
import { generateOpenAPIDocument } from "./openapi";
import { apiRouter } from "./router";
import { canonicalErrorResponseBody } from "./core";
import { apiErrorResponse } from "../lib/server/api-response";
import { reportUnhandledAPIError } from "../lib/server/api-error-report";
import {
  describeError,
  scrubBoundValuesFromSentryEvent,
} from "../lib/server/error-description";
import { serveHealth } from "../lib/server/health";
import { ServiceError } from "../lib/server/service-error";
import { AuthenticationError } from "../lib/server/cominavi-auth";
import { handleStreamedSnapshot } from "./streamed-snapshot";
import { publishCrawlerRealtimeSnapshotResponse } from "./routers/crawler-snapshots";
import { authenticateRequestWithBindings } from "../lib/server/authenticated-request-core";
import { assertPlanMember } from "../lib/server/shared-plans";
import {
  membershipGenerationHeader,
  parsePresentedMembershipGeneration,
} from "../lib/server/sync-protocol";
import {
  authenticateCrawlerRequest,
  parseCrawlerBatch,
} from "../lib/server/crawler-ingest";
import { maximumTagOverlayPublicationBytes } from "../lib/server/tag-overlays";
import {
  maximumCrawlerSnapshotAuthorityBytes,
  maximumCrawlerSnapshotPublicationBytes,
} from "../lib/server/crawler-snapshots";
import { authenticateCatalogPublisherRequest } from "../lib/server/catalog-publisher-auth";
import {
  reviewDemoCatalogDatabase,
  serveReviewDemoCatalogArtifact,
} from "../lib/server/review-demo-catalog";
import {
  eventLayerPathPattern,
  eventLayerPreflightResponse,
  serveEventLayer,
} from "../lib/event-layer/http";
import {
  ifNoneMatchMatches,
  realtimeUpdatesBrowserCacheControl,
  realtimeUpdatesCDNCacheControl,
  serveRealtimeReset,
  shouldReportRealtimeResetFailure,
} from "./realtime-reset";
import type {
  AuthenticatedCatalogPublisherRequest,
  AuthenticatedCrawlerRawRequest,
  AuthenticatedCrawlerRequest,
} from "./core";

export type AstroFetch = (
  request: Request,
  env: Cloudflare.Env,
  context: ExecutionContext,
) => Response | Promise<Response>;

const openAPIHandler = new OpenAPIHandler(apiRouter, {
  customErrorResponseBodyEncoder: canonicalErrorResponseBody,
  // oRPC turns every thrown error into a response. Without this, a defect in
  // a procedure is a bare 500 that no log and no Sentry issue explains.
  clientInterceptors: [onError(reportUnhandledAPIError)],
});

const realtimeUpdatesPathPattern =
  /^\/api\/v2\/events\/(?:[1-9]\d{0,3}|10000)\/updates$/;

// An analysis changes only when an import replaces the event's head, so it
// may stay in a cache longer than realtime updates. The stale window is kept
// short: the first import of an event must reach a reader whose "no analysis
// yet" answer is cached.
const shinagakiAnalysisPathPattern =
  /^\/api\/v2\/events\/(?:[1-9]\d{0,3}|10000)\/posts\/[1-9]\d{0,23}\/shinagaki-analysis$/;
const shinagakiAnalysisCacheControl =
  "public, max-age=300, stale-while-revalidate=300, stale-if-error=86400";

export const sentrySensitiveCrawlerRequestHeaders = [
  "x-cominavi-snapshot",
  "x-cominavi-signature",
  "x-cominavi-timestamp",
  "idempotency-key",
] as const;

const sentrySensitiveCrawlerRequestHeaderSet = new Set<string>(
  sentrySensitiveCrawlerRequestHeaders,
);
const sentrySensitiveCrawlerSpanAttributeSet = new Set(
  sentrySensitiveCrawlerRequestHeaders.map(
    (header) => `http.request.header.${header.replaceAll("-", "_")}`,
  ),
);

export function scrubSensitiveCrawlerHeadersFromSentryEvent<
  T extends {
    request?: { headers?: Record<string, string> };
    spans?: Array<{ data?: Record<string, unknown> }>;
  },
>(event: T): T {
  scrubCredentialsFromSentryEvent(event);
  const headers = event.request?.headers;
  if (headers) {
    for (const header of Object.keys(headers)) {
      if (sentrySensitiveCrawlerRequestHeaderSet.has(header.toLowerCase())) {
        delete headers[header];
      }
    }
  }
  for (const span of event.spans ?? []) {
    scrubSensitiveCrawlerHeadersFromSentrySpan(span);
  }
  return event;
}

export function scrubSensitiveCrawlerHeadersFromSentrySpan<
  T extends { data?: Record<string, unknown> },
>(span: T): T {
  scrubCredentialsFromSentrySpan(span);
  if (span.data) {
    for (const attribute of Object.keys(span.data)) {
      if (sentrySensitiveCrawlerSpanAttributeSet.has(attribute.toLowerCase())) {
        delete span.data[attribute];
      }
    }
  }
  return span;
}

// Both the sync endpoint and plan creation can return an entire Automerge save.
// Hono may already have replaced the ID with a route template.
function isSyncRequest(
  request?: { url?: string; method?: string },
  transaction?: string,
) {
  // The body hook has only a URL. With no method, protect the bootstrap.
  // A known GET lists plans and can retain its normal trace.
  const method = (
    request?.method ?? transaction?.match(/^([a-z]+) /i)?.[1]
  )?.toUpperCase();
  return [request?.url, transaction].some(
    (route) =>
      route &&
      (/plan-sync\.internal\//i.test(route) ||
        /\/api\/v2\/plans\/[^/?]+\/sync\/?(?:[?#]|$)/i.test(route) ||
        (method !== "GET" && /\/api\/v2\/plans\/?(?:[?#]|$)/i.test(route))),
  );
}

/** No form, profile, sync payload or signed stream is diagnostic data. */
export function ignoresSentryRequestBody(_url: string): boolean {
  return true;
}

export function isHealthyProbeTransaction(event: {
  transaction?: string;
  contexts?: { trace?: { data?: Record<string, unknown> } };
}): boolean {
  return (
    (event.transaction === "GET /api/v2/health" ||
      event.transaction === "HEAD /api/v2/health") &&
    event.contexts?.trace?.data?.["http.response.status_code"] === 200
  );
}

export function createHomepageSentryOptions(): Sentry.CloudflareOptions {
  return {
    dsn: serverSentryDSN,
    // Only a deployed build reports. The test suite and `astro dev` construct
    // this app too, and their requests must not count as production traffic.
    enabled: import.meta.env?.PROD === true,
    tracesSampleRate: 1.0,
    enableLogs: true,
    sendDefaultPii: false,
    tracePropagationTargets: [/^https:\/\/cominavi\.net\//],
    ...(import.meta.env?.PUBLIC_COMINAVI_RELEASE
      ? { release: import.meta.env.PUBLIC_COMINAVI_RELEASE }
      : {}),
    dataCollection: {
      userInfo: false,
      httpHeaders: {
        request: { deny: [...sentrySensitiveCrawlerRequestHeaders] },
      },
      httpBodies: [],
    },
    beforeSend: (event) =>
      event.logger === "shared_plan_sync" ||
      isSyncRequest(event.request, event.transaction)
        ? scrubPlanSyncEvent(event)
        : normalizeAPIEvent(
            scrubSensitiveCrawlerHeadersFromSentryEvent(
              scrubBoundValuesFromSentryEvent(event),
            ),
          ),
    // Keep sync and bootstrap traffic out even when HTTP capture is disabled.
    // A healthy probe of the health route is dropped too: a monitor sends one
    // each minute, and its trace says nothing.
    beforeSendTransaction: (event) =>
      isSyncRequest(event.request, event.transaction) ||
      isHealthyProbeTransaction(event)
        ? null
        : normalizeAPIEvent(scrubSensitiveCrawlerHeadersFromSentryEvent(event)),
    beforeSendSpan: (span) => {
      // A transport can emit child HTTP spans separately from transactions.
      const method = [
        span.data?.["http.request.method"],
        span.data?.["http.method"],
      ].find(
        (value): value is string =>
          typeof value === "string" && /^[a-z]+$/i.test(value),
      );
      const targets = [
        span.description,
        span.data?.["url.full"],
        span.data?.["http.url"],
        span.data?.["http.target"],
        span.data?.["url.path"],
      ];
      if (
        targets.some(
          (value) =>
            typeof value === "string" &&
            isSyncRequest({ url: value, method }, span.description),
        )
      ) {
        span.description = "Shared Plan sync";
        span.data = {};
      }
      return sanitizeTransport(
        scrubSensitiveCrawlerHeadersFromSentrySpan(span),
      );
    },
    integrations: (defaults) => [
      ...defaults.filter((integration) => integration.name !== "HttpServer"),
      Sentry.httpServerIntegration({
        // Sentry v10 captures request bodies independently of the
        // dataCollection list. Never tee or await the exact-byte signed
        // internal streams before their bounded authenticators run.
        ignoreRequestBody: ignoresSentryRequestBody,
      }),
    ],
  };
}

export interface HomepageAppOptions {
  /**
   * Serve complete-snapshot realtime responses from the rendered R2 object.
   * Tests turn it off to compare against the oRPC handler's own response.
   */
  streamRealtimeReset?: boolean;
}

export function createHomepageApp(
  astroFetch: AstroFetch,
  options: HomepageAppOptions = {},
) {
  const app = new Hono<{ Bindings: Cloudflare.Env }>();

  app.use(Sentry.sentry(app, createHomepageSentryOptions()));
  // Local `pnpm dev` only: print one line per request so app and agent runs
  // against a local server are observable. Production builds never run it,
  // and plain Node tests (no Vite env) skip it.
  if (import.meta.env?.DEV) {
    app.use(logger());
  }

  app.get("/api/openapi.json", async (context) => {
    return context.json(await generateOpenAPIDocument(), 200, {
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.on(
    ["GET", "HEAD"],
    "/api/v2/review-demo/catalogs/c104/v2/:database",
    async (context) => {
      const database = reviewDemoCatalogDatabase(context.req.param("database"));
      if (!database) {
        return context.json(
          { error: "not_found", message: "The demo catalog was not found." },
          404,
          { "Cache-Control": "private, no-store" },
        );
      }
      try {
        return await serveReviewDemoCatalogArtifact(
          context.req.raw,
          context.env.COMINAVI_CATALOG_DOWNLOADS,
          database,
        );
      } catch (error) {
        return apiErrorResponse(error);
      }
    },
  );

  // Public and uncached, for uptime monitors and the event watcher. See
  // lib/server/health.ts for what it reports and when it answers 503.
  app.on(["GET", "HEAD"], "/api/v2/health", (context) =>
    serveHealth(context.req.raw, context.env),
  );

  // Served outside the oRPC handler so the precomputed bytes keep their ETag
  // and public cache headers; the contract is in routers/event-layers.ts.
  app.on(["GET", "HEAD"], eventLayerPathPattern, (context) =>
    serveEventLayer(context.req.raw, context.req.param("comiketNo")),
  );
  app.options(eventLayerPathPattern, () => eventLayerPreflightResponse());

  app.post("/api/v2/internal/crawler/events", async (context) => {
    try {
      const authenticated = await authenticateCrawlerRequest(
        context.req.raw,
        context.env.COMINAVI_CRAWLER_WEBHOOK_SECRET,
      );
      return handleOpenAPIRequest(
        context,
        {
          authenticatedCrawlerRequest: {
            ...authenticated,
            batch: parseCrawlerBatch(authenticated.rawBody),
          },
        },
        crawlerJSONTransportRequest(context.req.raw, authenticated.rawBody),
      );
    } catch (error) {
      return apiErrorResponse(error);
    }
  });

  app.post("/api/v2/internal/crawler/tag-overlays", async (context) => {
    try {
      const authenticatedCrawlerRequest = await authenticateCrawlerRequest(
        context.req.raw,
        context.env.COMINAVI_CRAWLER_WEBHOOK_SECRET,
        Date.now(),
        maximumTagOverlayPublicationBytes,
      );
      return handleOpenAPIRequest(
        context,
        { authenticatedCrawlerRequest },
        crawlerJSONTransportRequest(
          context.req.raw,
          authenticatedCrawlerRequest.rawBody,
        ),
      );
    } catch (error) {
      return apiErrorResponse(error);
    }
  });

  for (const role of ["source", "rendered", "activate"] as const) {
    app.post(
      `/api/v2/internal/crawler/realtime-snapshots/${role}`,
      async (context) => {
        try {
          return await handleStreamedSnapshot(
            context.req.raw,
            context.env,
            role,
          );
        } catch (error) {
          return apiErrorResponse(error);
        }
      },
    );
  }

  app.post("/api/v2/internal/crawler/realtime-snapshots", async (context) => {
    try {
      const authenticatedCrawlerRequest = await authenticateCrawlerRequest(
        context.req.raw,
        context.env.COMINAVI_CRAWLER_SNAPSHOT_SECRET,
        Date.now(),
        maximumCrawlerSnapshotPublicationBytes,
      );
      return await publishCrawlerRealtimeSnapshotResponse(
        {
          env: context.env,
          waitUntil: (promise) => keepAlive(context, promise),
        },
        authenticatedCrawlerRequest,
      );
    } catch (error) {
      const procedure = "internal.crawler.realtimeSnapshots.publish";
      if (
        error instanceof ServiceError ||
        error instanceof AuthenticationError
      ) {
        if (error.status >= 500) {
          console.warn({
            event: "api_upstream_error",
            procedure,
            status: error.status,
            code: error.code,
          });
        }
      } else {
        reportUnhandledAPIError(error, { path: [procedure] });
      }
      return apiErrorResponse(error);
    }
  });

  for (const path of [
    "/api/v2/internal/crawler/realtime-snapshot-authority",
    "/api/v2/internal/crawler/catalog-source-main",
  ]) {
    app.post(path, async (context) => {
      try {
        const authenticatedCrawlerRequest = await authenticateCrawlerRequest(
          context.req.raw,
          context.env.COMINAVI_CRAWLER_SNAPSHOT_SECRET,
          Date.now(),
          maximumCrawlerSnapshotAuthorityBytes,
        );
        return handleOpenAPIRequest(
          context,
          { authenticatedCrawlerRequest },
          crawlerJSONTransportRequest(
            context.req.raw,
            authenticatedCrawlerRequest.rawBody,
          ),
        );
      } catch (error) {
        return apiErrorResponse(error);
      }
    });
  }

  for (const path of [
    "/api/v2/internal/catalog-publications",
    "/api/v2/internal/catalog-refresh-jobs",
    "/api/v2/internal/catalog-artifacts/multipart",
  ]) {
    app.post(path, (context) => handleCatalogControlRequest(context));
  }

  app.put(
    "/api/v2/internal/catalog-artifacts/multipart/:uploadID/:partNumber",
    (context) => handleCatalogControlRequest(context, 10 * 1024 * 1024),
  );

  app.get("/api/v2/plans/:planID/sync", async (context) => {
    if (context.req.header("Upgrade")?.toLowerCase() !== "websocket") {
      const response = await handleOpenAPIRequest(context);
      // A 503 is reported at its source, including snapshot decoding failures.
      if (response.status !== 503)
        reportSyncHTTPFailure("snapshot", response.status);
      return response;
    }
    // The membership generation that the device stored with its replica
    // (cominavi/cominavi#69). Optional until the rollout switch
    // COMINAVI_SYNC_REQUIRE_MEMBERSHIP_GENERATION is on; the Durable Object
    // binds a new replica only when it equals the member's current one.
    const presentedGeneration = context.req.header(membershipGenerationHeader);
    if (parsePresentedMembershipGeneration(presentedGeneration) === null) {
      planSyncHTTP.report(
        { stage: "upgrade", httpStatus: 400 },
        { code: "invalid_membership_generation", retryable: false },
      );
      return context.json({ error: "invalid_membership_generation" }, 400);
    }

    let stage: "upgrade_auth" | "upgrade_membership" | "upgrade_forward" =
      "upgrade_auth";
    try {
      const identity = await authenticateRequestWithBindings(
        context.req.raw,
        context.env,
      );
      const planID = context.req.param("planID");
      stage = "upgrade_membership";
      const membership = await assertPlanMember(
        context.env.COMINAVI_DB,
        identity.userID,
        planID,
      );
      stage = "upgrade_forward";
      const stub = context.env.COMINAVI_PLAN_SYNC.get(
        context.env.COMINAVI_PLAN_SYNC.idFromName(planID),
      );
      const response = await stub.fetch("https://plan-sync.internal/connect", {
        method: "GET",
        headers: {
          Upgrade: "websocket",
          "X-ComiNavi-User-ID": String(identity.userID),
          "X-ComiNavi-User-Public-ID": identity.subject,
          "X-ComiNavi-Auth-Version": String(identity.authVersion),
          "X-ComiNavi-Plan-ID": planID,
          "X-ComiNavi-Comiket-No": String(membership.comiketNo),
          ...(presentedGeneration === undefined
            ? {}
            : { [membershipGenerationHeader]: presentedGeneration }),
        },
      });
      // The Durable Object records capacity failures with session counts.
      if (response.status !== 409)
        reportSyncHTTPFailure(stage, response.status);
      return response;
    } catch (error) {
      const response = apiErrorResponse(error, { logUnhandled: false });
      reportSyncHTTPFailure(stage, response.status, error);
      return response;
    }
  });

  app.get("/api/v2/events/:eventNumber/updates", async (context) => {
    if (!isCacheableRealtimeUpdatesURL(new URL(context.req.url))) {
      const mentionsTagRevision = /(?:^\?|&)tagRevision(?:=|&|$)/.test(
        new URL(context.req.url).search,
      );
      return context.json(
        {
          error: "invalid_realtime_query",
          message: mentionsTagRevision
            ? "Realtime updates accept only canonical afterCursor and tagRevision values."
            : "Realtime updates accept only one canonical afterCursor value.",
        },
        400,
        {
          "Cache-Control": "private, no-store",
          "CDN-Cache-Control": "no-store",
          "Cloudflare-CDN-Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      );
    }
    if (
      options.streamRealtimeReset !== false &&
      realtimeUpdatesPathPattern.test(new URL(context.req.url).pathname)
    ) {
      // Any failure falls back to the general handler, which builds the same
      // response from the snapshot object itself.
      try {
        const response = await serveRealtimeReset(
          context.req.raw,
          context.env,
          (promise) => keepAlive(context, promise),
        );
        if (response) return response;
      } catch (error) {
        const response = await handleOpenAPIRequest(context);
        // A 5xx of the general handler has its own report of the same cause.
        if (response.status < 500) {
          console.error({
            event: "realtime_reset_fell_back",
            ...describeError(error),
          });
          if (
            !(error instanceof ServiceError) &&
            shouldReportRealtimeResetFailure()
          ) {
            Sentry.captureException(error);
          }
        }
        return response;
      }
    }
    return handleOpenAPIRequest(context);
  });

  app.all("/api/v2", (context) => handleOpenAPIRequest(context));
  app.all("/api/v2/*", (context) => handleOpenAPIRequest(context));

  app.notFound((context) =>
    astroFetch(
      context.req.raw,
      context.env,
      context.executionCtx as ExecutionContext,
    ),
  );

  return app;
}

function keepAlive(
  context: Context<{ Bindings: Cloudflare.Env }>,
  promise: Promise<unknown>,
): void {
  try {
    context.executionCtx.waitUntil(promise);
  } catch {
    // No execution context (plain Node tests): the promise runs unattended.
  }
}

async function handleOpenAPIRequest(
  context: Context<{ Bindings: Cloudflare.Env }>,
  authenticated?: {
    authenticatedCrawlerRequest?:
      AuthenticatedCrawlerRawRequest | AuthenticatedCrawlerRequest;
    authenticatedCatalogPublisherRequest?: AuthenticatedCatalogPublisherRequest;
  },
  transportRequest: Request = context.req.raw,
): Promise<Response> {
  const result = await openAPIHandler.handle(transportRequest, {
    context: {
      request: context.req.raw,
      env: context.env,
      waitUntil: (promise) => keepAlive(context, promise),
      ...authenticated,
    },
  });
  if (result.matched) {
    return withCanonicalJSONHeaders(result.response, context.req.raw);
  }
  return context.json(
    { error: "not_found", message: "The API route was not found." },
    404,
    { "Cache-Control": "private, no-store" },
  );
}

async function handleCatalogControlRequest(
  context: Context<{ Bindings: Cloudflare.Env }>,
  maximumBodyBytes?: number,
): Promise<Response> {
  try {
    const authenticatedCatalogPublisherRequest =
      await authenticateCatalogPublisherRequest(
        context.req.raw.clone() as unknown as Request,
        {
          manual: context.env.COMINAVI_CATALOG_PUBLISH_SECRET,
          scheduled: context.env.COMINAVI_CATALOG_SCHEDULED_PUBLISH_SECRET,
        },
        maximumBodyBytes,
      );
    return handleOpenAPIRequest(
      context,
      {
        authenticatedCatalogPublisherRequest,
      },
      maximumBodyBytes === undefined
        ? catalogJSONTransportRequest(context.req.raw)
        : context.req.raw,
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}

function catalogJSONTransportRequest(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.set("Content-Type", "application/json");
  headers.delete("Content-Length");
  return new Request(request.url, {
    method: request.method,
    headers,
    body: "{}",
  });
}

function crawlerJSONTransportRequest(
  request: Request,
  rawBody: Uint8Array,
): Request {
  const headers = new Headers(request.headers);
  headers.set("Content-Type", "application/json");
  headers.delete("Content-Length");
  return new Request(request.url, {
    method: request.method,
    headers,
    body: Uint8Array.from(rawBody).buffer,
  });
}

async function withCanonicalJSONHeaders(
  response: Response,
  request: Request,
): Promise<Response> {
  if (!response.headers.get("Content-Type")?.toLowerCase().includes("json")) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");

  const url = new URL(request.url);
  if (
    request.method === "GET" &&
    response.status === 200 &&
    realtimeUpdatesPathPattern.test(url.pathname) &&
    isCacheableRealtimeUpdatesURL(url)
  ) {
    const body = await response.arrayBuffer();
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set(
      "Access-Control-Expose-Headers",
      "Cache-Control, CDN-Cache-Control, ETag",
    );
    const tagOverlayIsTransientOrUncacheable =
      url.searchParams.has("tagRevision") &&
      new TextDecoder()
        .decode(body)
        .match(/"tagOverlayStatus":"(?:invalidated|unavailable)"/) !== null;
    if (tagOverlayIsTransientOrUncacheable) {
      headers.set("Cache-Control", "private, no-store");
      headers.set("CDN-Cache-Control", "no-store");
      headers.set("Cloudflare-CDN-Cache-Control", "no-store");
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    return publicConditionalResponse(
      body,
      response,
      request,
      headers,
      realtimeUpdatesBrowserCacheControl,
      realtimeUpdatesCDNCacheControl,
    );
  }

  // A query string would make one more cache entry per spelling, so only the
  // query-free URL is cacheable.
  if (
    request.method === "GET" &&
    response.status === 200 &&
    shinagakiAnalysisPathPattern.test(url.pathname) &&
    url.search.length === 0
  ) {
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set(
      "Access-Control-Expose-Headers",
      "Cache-Control, CDN-Cache-Control, ETag",
    );
    return publicConditionalResponse(
      await response.arrayBuffer(),
      response,
      request,
      headers,
      shinagakiAnalysisCacheControl,
      shinagakiAnalysisCacheControl,
    );
  }

  headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// A public JSON body with a strong ETag: 304 when the caller's copy is current.
async function publicConditionalResponse(
  body: ArrayBuffer,
  response: Response,
  request: Request,
  headers: Headers,
  browserCacheControl: string,
  cdnCacheControl: string,
): Promise<Response> {
  const etag = await responseETag(body);
  headers.set("Cache-Control", browserCacheControl);
  headers.set("CDN-Cache-Control", cdnCacheControl);
  headers.set("Cloudflare-CDN-Cache-Control", cdnCacheControl);
  headers.set("ETag", etag);

  if (ifNoneMatchMatches(request.headers.get("If-None-Match"), etag)) {
    headers.delete("Content-Length");
    return new Response(null, {
      status: 304,
      statusText: "Not Modified",
      headers,
    });
  }

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isCacheableRealtimeUpdatesURL(url: URL): boolean {
  if (url.search.length === 0) return true;
  const expectedOrder = ["afterCursor", "publicationRevision", "tagRevision"];
  const entries = Array.from(url.searchParams.entries());
  if (
    entries.length === 0 ||
    entries.length > expectedOrder.length ||
    new Set(entries.map(([key]) => key)).size !== entries.length
  ) {
    return false;
  }
  let lastIndex = -1;
  for (const [key, value] of entries) {
    const index = expectedOrder.indexOf(key);
    if (index <= lastIndex) return false;
    lastIndex = index;
    if (key === "afterCursor") {
      if (!/^(?:0|[1-9]\d*)$/.test(value)) return false;
      const cursor = Number(value);
      if (!Number.isSafeInteger(cursor) || cursor < 0) return false;
    } else if (!/^(?:none|[0-9a-f]{64})$/.test(value)) {
      return false;
    }
  }
  return true;
}

async function responseETag(body: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", body);
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `"sha256-${hex}"`;
}
