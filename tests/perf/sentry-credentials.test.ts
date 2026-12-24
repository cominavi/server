import assert from "node:assert/strict";
import test from "node:test";
import { scrubCredentialsFromSentryEvent } from "../../src/lib/server/sentry-credentials";

// Opt-in wall-clock budget (`pnpm test:perf`, serial). Anybody can send these
// URLs, and the scrub runs for each request.
test("the scrub is linear on long hostile paths", () => {
  for (const path of [
    "/".repeat(100_000),
    `/join${"/".repeat(100_000)}`,
    "/join/".repeat(20_000),
    `/api${"/".repeat(100_000)}`,
    `/api/v2${"/".repeat(100_000)}`,
    "/api//".repeat(20_000),
  ]) {
    const url = `https://cominavi.invalid${path}`;
    const started = performance.now();
    scrubCredentialsFromSentryEvent({
      request: { url, headers: { Referer: url } },
    });
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 250, `${path.slice(0, 12)}: ${elapsed.toFixed(1)}ms`);
  }
});
