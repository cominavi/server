import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  AuthenticationError,
  authenticateCirclems,
  issueCominaviJWT,
  verifyCominaviJWT,
  type CirclemsIdentity,
  type CominaviAuthBindings,
  type CominaviIdentity,
} from "../src/lib/server/cominavi-auth";

const secret = "a-development-only-secret-that-is-long-enough";
const identity: CominaviIdentity = {
  subject: "0123456789abcdef0123456789abcdef",
  userID: 7,
  authVersion: 1,
};

test("ComiNavi JWT carries only provider-neutral public identity and auth epoch", async () => {
  const issued = await issueCominaviJWT(identity, secret, 1_000_000);
  const verified = await verifyCominaviJWT(issued.token, secret, 1_001_000);
  assert.deepEqual(verified, {
    subject: identity.subject,
    authVersion: identity.authVersion,
  });
  const claims = JSON.parse(
    Buffer.from(issued.token.split(".")[1] ?? "", "base64url").toString("utf8"),
  ) as Record<string, unknown>;
  assert.equal(claims.sub, identity.subject);
  assert.equal("user_id" in claims, false);
  assert.equal(
    issued.expiresAt,
    new Date((1_000 + 15 * 60) * 1_000).toISOString(),
  );
});

test("ComiNavi JWT rejects tampering and expiration", async () => {
  const issued = await issueCominaviJWT(identity, secret, 1_000_000);
  await assert.rejects(
    verifyCominaviJWT(`${issued.token.slice(0, -1)}x`, secret, 1_001_000),
    (error: unknown) =>
      error instanceof AuthenticationError && error.code === "invalid_token",
  );
  await assert.rejects(
    verifyCominaviJWT(issued.token, secret, 1_901_000),
    (error: unknown) =>
      error instanceof AuthenticationError && error.code === "expired_token",
  );
});

test("Circle.ms authentication validates the bearer token against User Info", async () => {
  const bindings: CominaviAuthBindings = {
    COMINAVI_CIRCLEMS_PRODUCTION_API_ORIGIN: "https://api1.circle.ms",
    COMINAVI_CIRCLEMS_SANDBOX_API_ORIGIN: "https://api1-sandbox.circle.ms",
    COMINAVI_JWT_SECRET: secret,
  };
  let request: Request | undefined;
  const fetcher: typeof fetch = async (input, init) => {
    request = new Request(input, init);
    return Response.json({
      status: "success",
      response: { pid: "42", nickname: "Galvin" },
    });
  };

  const result = await authenticateCirclems(
    "circle-token",
    "production",
    bindings,
    fetcher,
  );
  assert.equal(request?.url, "https://api1.circle.ms/User/Info");
  assert.equal(request?.headers.get("Authorization"), "Bearer circle-token");
  assert.deepEqual(result, {
    subject: "circlems:production:42",
    circlemsEnvironment: "production",
    circlemsUserID: 42,
    nickname: "Galvin",
  });
});

const circlemsBindings: CominaviAuthBindings = {
  COMINAVI_CIRCLEMS_PRODUCTION_API_ORIGIN: "https://api1.circle.ms",
  COMINAVI_CIRCLEMS_SANDBOX_API_ORIGIN: "https://api1-sandbox.circle.ms",
  COMINAVI_JWT_SECRET: secret,
};

/** Runs one sign-in check against scripted Circle.ms answers, without waits. */
async function userInfo(t: TestContext, answers: (() => Response)[]) {
  const waits: number[] = [];
  const timeouts: number[] = [];
  const lines: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "setTimeout", (run: () => void, wait: number) => {
    waits.push(wait);
    queueMicrotask(run);
  });
  t.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    timeouts.push(milliseconds);
    return new AbortController().signal;
  });
  t.mock.method(console, "warn", (line: Record<string, unknown>) => {
    lines.push(line);
  });
  let requests = 0;
  const result = await authenticateCirclems(
    "circle-token",
    "production",
    circlemsBindings,
    async () => answers[requests++]!(),
  ).catch((error: unknown) => error);
  t.mock.restoreAll();
  assert.doesNotMatch(JSON.stringify(lines), /circle-token/);
  return { result, requests, waits, timeouts, lines };
}

const profile = () =>
  Response.json({ status: "success", response: { pid: 42 } });
const networkError = () => {
  throw new TypeError("network failure with circle-token");
};
const cutOff = () =>
  new Response(
    new ReadableStream({
      start: (controller) => controller.error(new Error("connection lost")),
    }),
  );

test("a transient Circle.ms profile failure is repeated", async (t) => {
  for (const failure of [
    networkError,
    cutOff,
    () => new Response("busy", { status: 503 }),
    () => new Response("slow down", { status: 429 }),
  ]) {
    const run = await userInfo(t, [failure, failure, profile]);
    assert.equal((run.result as CirclemsIdentity).circlemsUserID, 42);
    assert.equal(run.requests, 3);
    assert.deepEqual(
      run.lines.map(({ event, attempt }) => [event, attempt]),
      [
        ["circlems_request_failed", 1],
        ["circlems_request_failed", 2],
      ],
    );
  }
});

test("Circle.ms profile attempts end after three, inside the time of a browser", async (t) => {
  const run = await userInfo(t, [networkError, networkError, networkError]);
  assert.ok(run.result instanceof AuthenticationError);
  assert.equal(run.result.code, "authentication_unavailable");
  assert.equal(run.requests, 3);
  const total = [...run.waits, ...run.timeouts].reduce((sum, ms) => sum + ms);
  // The token request before it can take 15 s.
  assert.ok(total + 15_000 <= 45_000, String(total));
});

test("a Circle.ms answer that refuses the token is final", async (t) => {
  for (const answer of [
    () => new Response("no", { status: 401 }),
    () => new Response("not JSON"),
    () => Response.json({ status: "error" }),
  ]) {
    const run = await userInfo(t, [answer]);
    assert.ok(run.result instanceof AuthenticationError);
    assert.equal(run.result.code, "invalid_circlems_token");
    assert.equal(run.requests, 1);
    assert.deepEqual(run.lines, []);
  }
});

test("the body of a Circle.ms error answer is not read", async (t) => {
  const endless = (status: number) => () =>
    new Response(new ReadableStream({ start() {} }), { status });
  const recovered = await userInfo(t, [endless(503), profile]);
  assert.equal((recovered.result as CirclemsIdentity).circlemsUserID, 42);
  const refused = await userInfo(t, [endless(401)]);
  assert.ok(refused.result instanceof AuthenticationError);
  assert.equal(refused.result.code, "invalid_circlems_token");
  assert.equal(refused.requests, 1);
});
