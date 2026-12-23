import assert from "node:assert/strict";
import test from "node:test";
import { ORPCError, ValidationError } from "@orpc/server";
import { createHomepageApp, createHomepageSentryOptions } from "../src/api/app";
import { reportUnhandledAPIError } from "../src/lib/server/api-error-report";

const executionContext = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
  exports: {},
  tracing: {},
} as unknown as ExecutionContext;

test("only a deployed build sends to Sentry", () => {
  // The suite constructs the same app as production. Without this guard its
  // requests are recorded in the production Sentry project.
  assert.equal(createHomepageSentryOptions().enabled, false);
});

test("a defect in a procedure keeps its canonical 500 and is logged without its message", async () => {
  const lines = await capturingConsole(async () => {
    const app = createHomepageApp(() => new Response("astro"));
    // No database binding: the public realtime procedure fails unexpectedly.
    const response = await app.fetch(
      new Request("https://cominavi.net/api/v2/events/109/updates"),
      {} as Cloudflare.Env,
      executionContext,
    );
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      error: "internal_server_error",
      message: "Internal server error",
    });
  });
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.level, "error");
  assert.deepEqual(Object.keys(lines[0]!.value as object).sort(), [
    "errorType",
    "event",
    "procedure",
  ]);
  assert.equal(
    (lines[0]!.value as { event: string }).event,
    "api_unhandled_error",
  );
});

test("an expected client error is not reported, and a typed 5xx is one warning", async () => {
  const lines = await capturingConsole(async () => {
    const app = createHomepageApp(() => new Response("astro"));
    const unauthorized = await app.fetch(
      new Request("https://cominavi.net/api/v2/me"),
      {} as Cloudflare.Env,
      executionContext,
    );
    assert.equal(unauthorized.status, 401);

    reportUnhandledAPIError(new ORPCError("NOT_FOUND", { status: 404 }));
    reportUnhandledAPIError(
      new ORPCError("SERVICE_UNAVAILABLE", { status: 503 }),
      { path: ["catalogs", "list"] },
    );
  });
  assert.deepEqual(lines, [
    {
      level: "warn",
      value: {
        event: "api_upstream_error",
        procedure: "catalogs.list",
        status: 503,
        code: "SERVICE_UNAVAILABLE",
      },
    },
  ]);
});

test("a request that oRPC rejects before the procedure creates no report", async () => {
  // Anyone can send a malformed body. It must not become a Sentry event.
  const lines = await capturingConsole(async () => {
    const app = createHomepageApp(() => new Response("astro"));
    const malformed = await app.fetch(
      new Request("https://cominavi.net/api/v2/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: '{"refreshToken": "abc',
      }),
      {} as Cloudflare.Env,
      executionContext,
    );
    assert.equal(malformed.status, 400);
  });
  assert.deepEqual(lines, []);
});

test("a response that fails its output schema is reported as a defect", async () => {
  const lines = await capturingConsole(async () => {
    reportUnhandledAPIError(
      new ORPCError("INTERNAL_SERVER_ERROR", {
        message: "Output validation failed",
        cause: new ValidationError({
          message: "Output validation failed",
          issues: [{ message: "Invalid input", path: ["items", 0, "id"] }],
          data: { items: [{ id: "content that must not be logged" }] },
        }),
      }),
      { path: ["catalogs", "list"] },
    );
  });
  assert.deepEqual(lines, [
    {
      level: "error",
      value: {
        event: "api_output_invalid",
        procedure: "catalogs.list",
        errorType: "Error",
      },
    },
  ]);
});

async function capturingConsole(
  run: () => Promise<void>,
): Promise<Array<{ level: string; value: unknown }>> {
  const lines: Array<{ level: string; value: unknown }> = [];
  const original = { error: console.error, warn: console.warn };
  console.error = (value: unknown) => lines.push({ level: "error", value });
  console.warn = (value: unknown) => lines.push({ level: "warn", value });
  try {
    await run();
  } finally {
    console.error = original.error;
    console.warn = original.warn;
  }
  return lines;
}
