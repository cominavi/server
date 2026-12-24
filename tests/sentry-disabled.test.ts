import assert from "node:assert/strict";
import test from "node:test";
import { createHomepageApp } from "../src/api/app";

// The suite runs requests through the real app, which has the DSN of the
// production Sentry project. Nothing of that may leave the machine: test
// events look like production errors and trip the alerts.
test("a failing request sends nothing to Sentry in the test suite", async (t) => {
  const outgoing: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    outgoing.push(input instanceof Request ? input.url : String(input));
    return new Response("{}");
  });
  t.mock.method(console, "error", () => {});
  const pending: Promise<unknown>[] = [];
  const context = {
    waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext;
  const app = createHomepageApp(() => new Response("astro"));

  // Without bindings this procedure throws, which is a defect that the app
  // reports. With Sentry on, an error event and a transaction would leave.
  const response = await app.fetch(
    new Request("https://cominavi.net/api/v2/events/109/updates"),
    {} as Cloudflare.Env,
    context,
  );
  assert.equal(response.status, 500);
  // The SDK ends its span, and flushes, only when the body was read.
  await response.text();
  assert.ok(pending.length > 0, "the Sentry middleware did not run");
  for (let index = 0; index < pending.length; index += 1) await pending[index];

  assert.deepEqual(outgoing, []);
});
