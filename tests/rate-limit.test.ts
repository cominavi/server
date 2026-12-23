import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { createHomepageApp } from "../src/api/app";
import { issueCominaviJWT } from "../src/lib/server/cominavi-auth";
import {
  allowedByRateLimiter,
  clientRateLimitKey,
  userRateLimitKey,
} from "../src/lib/server/rate-limit";
import { handleEntryPageGET } from "../src/lib/server/sign-in-entry-page";
import { SQLiteD1Database } from "./sqlite-d1";

const executionContext = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
  exports: {},
  tracing: {},
} as unknown as ExecutionContext;

const jwtSecret = "rate-limit-test-secret-at-least-32-bytes";
const inviteSecret = "rate-limit-invite-secret-at-least-32-bytes";
const sharedAddress = "203.0.113.7";

function migratedDatabase(): SQLiteD1Database {
  const database = new SQLiteD1Database(
    readdirSync("migrations")
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map((name) => readFileSync(`migrations/${name}`, "utf8"))
      .join("\n"),
  );
  database.native.exec(`
    INSERT INTO users (
      id, public_id, display_name, display_name_edited, avatar_edited,
      avatar_removed, profile_revision, auth_version, created_at,
      updated_at, last_authenticated_at
    ) VALUES
      (1, '${"1".repeat(32)}', 'first', 0, 0, 0, 1, 1, 1, 1, 1),
      (2, '${"2".repeat(32)}', 'second', 0, 0, 0, 1, 1, 1, 1, 1);
  `);
  return database;
}

async function bearer(userID: number): Promise<string> {
  const issued = await issueCominaviJWT(
    { subject: String(userID).repeat(32), userID, authVersion: 1 },
    jwtSecret,
  );
  return `Bearer ${issued.token}`;
}

function acceptRequest(authorization: string): Request {
  return new Request(
    "https://cominavi.net/api/v2/invitations/AQEBAQEBAQEB/accept",
    {
      method: "POST",
      headers: {
        Authorization: authorization,
        "CF-Connecting-IP": sharedAddress,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-111111111111",
      }),
    },
  );
}

test("the limiter helper returns the binding's decision", async () => {
  const keys: string[] = [];
  const limiter = (success: boolean) => ({
    limit: async ({ key }: { key: string }) => {
      keys.push(key);
      return { success };
    },
  });
  assert.equal(await allowedByRateLimiter(limiter(true), "a", "test"), true);
  assert.equal(await allowedByRateLimiter(limiter(false), "b", "test"), false);
  assert.deepEqual(keys, ["a", "b"]);
});

test("a limiter that throws or rejects admits the request and logs once", async (t) => {
  const logged = t.mock.method(console, "error", () => undefined);
  assert.equal(
    await allowedByRateLimiter(
      {
        limit: async () => {
          throw new Error("limiter backend unavailable");
        },
      },
      sharedAddress,
      "invitation_preview",
    ),
    true,
  );
  assert.equal(
    await allowedByRateLimiter(
      {
        limit: () => {
          throw new TypeError("binding missing");
        },
      },
      sharedAddress,
      "invitation_preview",
    ),
    true,
  );
  assert.equal(logged.mock.callCount(), 2);
  const line = logged.mock.calls[0]?.arguments[0] as Record<string, unknown>;
  assert.equal(line.event, "rate_limiter_unavailable");
  assert.equal(line.scope, "invitation_preview");
  assert.equal(line.message, "limiter backend unavailable");
  // The key is an IP address or a user ID. It does not belong in a log line.
  assert.doesNotMatch(JSON.stringify(logged.mock.calls), /203\.0\.113\.7/);
});

test("limiter keys separate anonymous clients from signed-in users", () => {
  assert.equal(
    clientRateLimitKey(
      new Request("https://cominavi.net/", {
        headers: { "CF-Connecting-IP": sharedAddress },
      }),
    ),
    sharedAddress,
  );
  assert.equal(
    clientRateLimitKey(new Request("https://cominavi.net/")),
    "local",
  );
  assert.equal(userRateLimitKey(42), "u:42");
  // No IPv4 or IPv6 address text can equal a user key.
  assert.doesNotMatch(sharedAddress, /^u:/);
});

test("invitation acceptance is limited per user, so friends on one shared address do not block each other", async () => {
  const database = migratedDatabase();
  const keys: string[] = [];
  // The shared address has used up its anonymous budget. Only user 1 has
  // used up their own.
  const exhausted = new Set([sharedAddress, "u:1"]);
  const env = {
    COMINAVI_DB: database.binding,
    COMINAVI_JWT_SECRET: jwtSecret,
    COMINAVI_INVITE_TOKEN_SECRET: inviteSecret,
    COMINAVI_INVITE_RATE_LIMITER: {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: !exhausted.has(key) };
      },
    },
  } as unknown as Cloudflare.Env;
  const app = createHomepageApp(() => new Response("astro"));

  const first = await app.fetch(
    acceptRequest(await bearer(1)),
    env,
    executionContext,
  );
  assert.equal(first.status, 429);
  assert.deepEqual(await first.json(), {
    error: "rate_limited",
    message: "Too many invitation attempts.",
  });

  const second = await app.fetch(
    acceptRequest(await bearer(2)),
    env,
    executionContext,
  );
  // The limiter admits user 2; the unknown token then gets the normal answer.
  assert.equal(second.status, 404);
  assert.deepEqual(await second.json(), {
    error: "invitation_unavailable",
    message: "This invitation is invalid or no longer available.",
  });

  assert.deepEqual(keys, ["u:1", "u:2"]);
});

test("a limiter failure never becomes a 500 on the invitation endpoints", async (t) => {
  const logged = t.mock.method(console, "error", () => undefined);
  const database = migratedDatabase();
  const env = {
    COMINAVI_DB: database.binding,
    COMINAVI_JWT_SECRET: jwtSecret,
    COMINAVI_INVITE_TOKEN_SECRET: inviteSecret,
    COMINAVI_INVITE_RATE_LIMITER: {
      limit: async () => {
        throw new Error("limiter backend unavailable");
      },
    },
  } as unknown as Cloudflare.Env;
  const app = createHomepageApp(() => new Response("astro"));

  const preview = await app.fetch(
    new Request("https://cominavi.net/api/v2/invitations/AQEBAQEBAQEB", {
      headers: { "CF-Connecting-IP": sharedAddress },
    }),
    env,
    executionContext,
  );
  assert.equal(preview.status, 404);
  assert.equal(
    ((await preview.json()) as { error: string }).error,
    "invitation_unavailable",
  );

  const accept = await app.fetch(
    acceptRequest(await bearer(2)),
    env,
    executionContext,
  );
  assert.equal(accept.status, 404);

  const scopes = logged.mock.calls.map(
    (call) => (call.arguments[0] as { scope?: string }).scope,
  );
  assert.deepEqual(scopes, ["invitation_preview", "invitation_accept"]);
});

test("a limiter failure never blocks the sign-in entry page", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const database = migratedDatabase();
  const response = await handleEntryPageGET(
    "google",
    new Request(`https://cominavi.net/auth/google?nonce=${"a".repeat(43)}`),
    {
      COMINAVI_DB: database.binding,
      COMINAVI_INVITE_RATE_LIMITER: {
        limit: async () => {
          throw new Error("limiter backend unavailable");
        },
      },
    },
  );
  // A rejection redirects to "/"; the form is served with 200.
  assert.equal(response.status, 200);
});

test("the anonymous limit admits a group that joins from one address", () => {
  const config = JSON.parse(
    readFileSync("wrangler.jsonc", "utf8")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,(\s*[}\]])/g, "$1"),
  ) as {
    ratelimits: Array<{
      name: string;
      simple: { limit: number; period: number };
    }>;
  };
  const limiter = config.ratelimits.find(
    (entry) => entry.name === "COMINAVI_INVITE_RATE_LIMITER",
  );
  assert.ok(limiter);
  // The binding accepts a period of 10 or 60 seconds only.
  assert.equal(limiter.simple.period, 60);
  // One new member spends up to 6 anonymous units (page, avatar, preview,
  // entry page GET and POST, entry grant or sign-in start). 50 members is
  // the plan cap.
  assert.ok(limiter.simple.limit >= 6 * 50);
});
