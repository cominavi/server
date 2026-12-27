import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createHomepageApp } from "../src/api/app";

import {
  createSession,
  logoutSession,
  parseLogoutRequest,
  refreshRecoveryPolicy,
  rotateSession,
  sha256Hex,
  type RefreshAuditEvent,
  type RefreshRecoveryPolicy,
} from "../src/lib/server/auth-sessions";
import {
  verifyCominaviJWT,
  type CominaviIdentity,
} from "../src/lib/server/cominavi-auth";
import { SQLiteD1Database } from "./sqlite-d1";

const jwtSecret = "test-jwt-secret-that-is-at-least-thirty-two-bytes";
const receiptKey = Buffer.from(new Uint8Array(32).fill(7)).toString(
  "base64url",
);
const identity: CominaviIdentity = {
  subject: "00000000000000000000000000000001",
  userID: 1,
  authVersion: 1,
};
const recovery: RefreshRecoveryPolicy = { windowSeconds: 600 };
const signInAt = 1_000_000_000;
const rotatedAt = signInAt + 900_000;
const rotatedAtSeconds = rotatedAt / 1_000;

test("a refresh whose response was lost is recovered with the same token", async () => {
  const { database, initial, events, rotate } = await signedIn();

  // The server commits this rotation. The response never reaches the phone.
  const lost = await rotate(initial.refreshToken, rotatedAt);
  const recovered = await rotate(initial.refreshToken, rotatedAt + 45_000);

  assert.notEqual(recovered.refreshToken, lost.refreshToken);
  assert.notEqual(recovered.refreshToken, initial.refreshToken);
  assert.equal(recovered.authVersion, 1);
  assert.equal(recovered.user.id, identity.subject);
  assert.equal(
    recovered.refreshExpiresAt,
    new Date(rotatedAt + 45_000 + 30 * 24 * 60 * 60 * 1_000).toISOString(),
  );
  assert.equal(
    (
      await verifyCominaviJWT(
        recovered.accessToken,
        jwtSecret,
        rotatedAt + 45_000,
      )
    ).subject,
    identity.subject,
  );
  // One family, one usable token: the family did not fork.
  assert.deepEqual(await family(database), [
    { token: await sha256Hex(initial.refreshToken), usable: 0, successor: 1 },
    { token: await sha256Hex(lost.refreshToken), usable: 0, successor: 0 },
    { token: await sha256Hex(recovered.refreshToken), usable: 1, successor: 0 },
  ]);
  assert.deepEqual(
    database.rows(
      `SELECT replaced_by_hash FROM auth_refresh_tokens
       WHERE token_hash = '${await sha256Hex(initial.refreshToken)}'`,
    ),
    [{ replaced_by_hash: await sha256Hex(recovered.refreshToken) }],
  );
  assert.deepEqual(events, [
    {
      event: "auth_refresh_recovered",
      userID: 1,
      secondsSinceRotation: 45,
      windowSeconds: 600,
    },
  ]);

  // The recovered token is an ordinary token from here on.
  const next = await rotate(recovered.refreshToken, rotatedAt + 945_000);
  assert.equal(await usableTokens(database), 1);
  assert.notEqual(next.refreshToken, recovered.refreshToken);
});

test("recovery repeats while every response is lost, inside the window of the first rotation", async () => {
  const { database, initial, rotate } = await signedIn();

  await rotate(initial.refreshToken, rotatedAt);
  await rotate(initial.refreshToken, rotatedAt + 30_000);
  await rotate(initial.refreshToken, rotatedAt + 300_000);
  const last = await rotate(initial.refreshToken, rotatedAt + 600_000);

  assert.equal(await usableTokens(database), 1);
  assert.deepEqual(
    database.rows(
      `SELECT count(*) AS tokens FROM auth_refresh_tokens
       WHERE consumed_at IS NULL
         AND token_hash = '${await sha256Hex(last.refreshToken)}'`,
    ),
    [{ tokens: 1 }],
  );
  // The window starts at the first rotation. A recovery does not extend it.
  await assert.rejects(
    () => rotate(initial.refreshToken, rotatedAt + 601_000),
    isInvalidRefreshToken,
  );
  assert.equal(await usableTokens(database), 0);
});

test("a superseded successor is a dead end: its use revokes the family", async () => {
  const { database, initial, events, rotate } = await signedIn();

  const lost = await rotate(initial.refreshToken, rotatedAt);
  const recovered = await rotate(initial.refreshToken, rotatedAt + 10_000);
  events.length = 0;

  // Two parties hold tokens of one family. This is real reuse.
  await assert.rejects(
    () => rotate(lost.refreshToken, rotatedAt + 20_000),
    isInvalidRefreshToken,
  );
  assert.equal(await usableTokens(database), 0);
  await assert.rejects(
    () => rotate(recovered.refreshToken, rotatedAt + 30_000),
    isInvalidRefreshToken,
  );
  await assert.rejects(
    () => rotate(initial.refreshToken, rotatedAt + 40_000),
    isInvalidRefreshToken,
  );
  assert.deepEqual(
    events.map((event) => [event.event, "reason" in event && event.reason]),
    [
      ["auth_refresh_family_revoked", "no_successor"],
      ["auth_refresh_family_revoked", "no_successor"],
      ["auth_refresh_family_revoked", "successor_revoked"],
    ],
  );
});

test("a replay after the successor was used revokes the family as before", async () => {
  const { database, initial, events, rotate } = await signedIn();

  const second = await rotate(initial.refreshToken, rotatedAt);
  const third = await rotate(second.refreshToken, rotatedAt + 5_000);
  events.length = 0;

  await assert.rejects(
    () => rotate(initial.refreshToken, rotatedAt + 10_000),
    isInvalidRefreshToken,
  );
  assert.equal(await usableTokens(database), 0);
  await assert.rejects(
    () => rotate(third.refreshToken, rotatedAt + 15_000),
    isInvalidRefreshToken,
  );
  assert.deepEqual(events[0], {
    event: "auth_refresh_family_revoked",
    userID: 1,
    reason: "successor_used",
    secondsSinceRotation: 10,
  });
});

test("a replay outside the window revokes the family as before", async () => {
  const { database, initial, events, rotate } = await signedIn();

  const lost = await rotate(initial.refreshToken, rotatedAt);
  await assert.rejects(
    () => rotate(initial.refreshToken, rotatedAt + 601_000),
    isInvalidRefreshToken,
  );
  assert.equal(await usableTokens(database), 0);
  await assert.rejects(
    () => rotate(lost.refreshToken, rotatedAt + 602_000),
    isInvalidRefreshToken,
  );
  assert.deepEqual(events[0], {
    event: "auth_refresh_family_revoked",
    userID: 1,
    reason: "outside_window",
    secondsSinceRotation: 601,
  });
});

test("recovery refuses a token from before the user's current auth epoch", async () => {
  const { database, initial, events, rotate } = await signedIn();

  await rotate(initial.refreshToken, rotatedAt);
  // An epoch change that leaves the successor unconsumed is the worst case.
  database.native.exec("UPDATE users SET auth_version = 2 WHERE id = 1");

  await assert.rejects(
    () => rotate(initial.refreshToken, rotatedAt + 10_000),
    isInvalidRefreshToken,
  );
  assert.equal(await usableTokens(database), 0);
  assert.equal(events[0]?.event, "auth_refresh_family_revoked");
  assert.equal("reason" in events[0]! && events[0].reason, "stale_auth_epoch");
});

test("the recovery statement itself refuses a stale epoch and a pending deletion", async () => {
  for (const fence of [
    "UPDATE users SET auth_version = 2 WHERE id = 1",
    "UPDATE users SET deletion_pending_at = 1 WHERE id = 1",
  ]) {
    const { database, initial, rotate } = await signedIn();
    await rotate(initial.refreshToken, rotatedAt);
    // The fence lands after the request read its row and before its batch.
    database.beforeNextBatch = () => database.native.exec(fence);

    await assert.rejects(
      () => rotate(initial.refreshToken, rotatedAt + 10_000),
      isInvalidRefreshToken,
      fence,
    );
    assert.equal(await usableTokens(database), 0, fence);
    assert.equal(
      database.rows("SELECT count(*) AS tokens FROM auth_refresh_tokens")[0]
        ?.tokens,
      2,
      fence,
    );
  }
});

test("the recovery statement itself enforces the window and the expiry", async () => {
  // Artificial: the row changes after the request read it, so only the
  // conditions of the statement can stop the write.
  const aged = await signedIn();
  await aged.rotate(aged.initial.refreshToken, rotatedAt);
  aged.database.beforeNextBatch = () =>
    aged.database.native.exec(
      `UPDATE auth_refresh_tokens SET consumed_at = consumed_at - 601,
              created_at = created_at - 601
       WHERE replaced_by_hash IS NOT NULL`,
    );
  aged.events.length = 0;
  await assert.rejects(
    () => aged.rotate(aged.initial.refreshToken, rotatedAt + 10_000),
    isInvalidRefreshToken,
  );
  assert.equal(await usableTokens(aged.database), 0);
  assert.equal(
    "reason" in aged.events[0]! && aged.events[0].reason,
    "outside_window",
  );

  const expired = await signedIn();
  await expired.rotate(expired.initial.refreshToken, rotatedAt);
  expired.database.beforeNextBatch = () =>
    expired.database.native.exec(
      `UPDATE auth_refresh_tokens SET expires_at = ${rotatedAtSeconds + 10}
       WHERE replaced_by_hash IS NOT NULL`,
    );
  expired.events.length = 0;
  await assert.rejects(
    () => expired.rotate(expired.initial.refreshToken, rotatedAt + 10_000),
    isInvalidRefreshToken,
  );
  // An expired token is refused without a family change, as before.
  assert.deepEqual(expired.events, []);
  assert.equal(
    expired.database.rows(
      "SELECT count(*) AS tokens FROM auth_refresh_tokens",
    )[0]?.tokens,
    2,
  );
});

test("logout ends a family that has a lost rotation", async () => {
  const { database, initial, rotate } = await signedIn();

  const lost = await rotate(initial.refreshToken, rotatedAt);
  await logoutSession(
    database.binding,
    { subject: identity.subject, authVersion: 1 },
    parseLogoutRequest({
      requestId: "11111111-1111-4111-8111-111111111111",
      refreshToken: initial.refreshToken,
    }),
    receiptKey,
    true,
    rotatedAt + 5_000,
  );

  for (const token of [initial.refreshToken, lost.refreshToken]) {
    await assert.rejects(
      () => rotate(token, rotatedAt + 10_000),
      isInvalidRefreshToken,
    );
  }
  assert.equal(await usableTokens(database), 0);
});

test("logout also ends a family after a recovery", async () => {
  const { database, initial, rotate } = await signedIn();

  await rotate(initial.refreshToken, rotatedAt);
  const recovered = await rotate(initial.refreshToken, rotatedAt + 5_000);
  await logoutSession(
    database.binding,
    { subject: identity.subject, authVersion: 1 },
    parseLogoutRequest({
      requestId: "22222222-2222-4222-8222-222222222222",
      refreshToken: recovered.refreshToken,
    }),
    receiptKey,
    false,
    rotatedAt + 6_000,
  );

  for (const token of [initial.refreshToken, recovered.refreshToken]) {
    await assert.rejects(
      () => rotate(token, rotatedAt + 10_000),
      isInvalidRefreshToken,
    );
  }
  assert.equal(await usableTokens(database), 0);
});

test("a refused logout ends the family of its rotated refresh token", async () => {
  const day = 24 * 60 * 60 * 1_000;
  const audited: RefreshAuditEvent[] = [];
  const logout = (database: SQLiteD1Database, refreshToken: string) =>
    assert.rejects(
      () =>
        logoutSession(
          database.binding,
          identity,
          parseLogoutRequest({
            requestId: "00000000-0000-4000-8000-000000000009",
            refreshToken,
          }),
          receiptKey,
          // The access token has expired.
          false,
          rotatedAt + 300_000,
          (event) => audited.push(event),
        ),
      { code: "invalid_logout_credentials", status: 401 },
    );

  // The response of the last rotation was lost: the user holds a rotated token.
  const lost = await signedIn();
  await lost.rotate(lost.initial.refreshToken, rotatedAt);
  await logout(lost.database, lost.initial.refreshToken);
  assert.equal(await usableTokens(lost.database), 0);
  // The client repeats the command. The second one ends nothing.
  await logout(lost.database, lost.initial.refreshToken);
  assert.deepEqual(audited, [
    {
      event: "auth_refresh_family_revoked",
      userID: 1,
      reason: "refused_logout",
    },
  ]);
  await assert.rejects(
    () => lost.rotate(lost.initial.refreshToken, rotatedAt + 310_000),
    isInvalidRefreshToken,
  );

  // Another party recovered the predecessor: the user holds a superseded token.
  const taken = await signedIn();
  const owner = await taken.rotate(taken.initial.refreshToken, rotatedAt);
  const other = await taken.rotate(
    taken.initial.refreshToken,
    rotatedAt + 60_000,
  );
  await logout(taken.database, owner.refreshToken);
  await assert.rejects(
    () => taken.rotate(other.refreshToken, rotatedAt + day),
    isInvalidRefreshToken,
  );

  // An unknown token ends nothing.
  const intact = await signedIn();
  await logout(intact.database, "A".repeat(43));
  assert.equal(await usableTokens(intact.database), 1);
  assert.equal(audited.length, 2);
});

test("parallel recoveries of one token are serialized: one usable token, never a fork", async () => {
  const { database, initial, events, rotate } = await signedIn();

  await rotate(initial.refreshToken, rotatedAt);
  events.length = 0;
  // Both requests read the same family state before either one writes.
  const attempts = await Promise.all([
    rotate(initial.refreshToken, rotatedAt + 10_000),
    rotate(initial.refreshToken, rotatedAt + 10_000),
  ]);

  // The request that commits last supersedes the other request's token.
  assert.notEqual(attempts[0].refreshToken, attempts[1].refreshToken);
  const usable = database.rows(
    `SELECT token_hash FROM auth_refresh_tokens WHERE consumed_at IS NULL`,
  );
  assert.equal(usable.length, 1);
  const hashes = await Promise.all(
    attempts.map((attempt) => sha256Hex(attempt.refreshToken)),
  );
  const winner = hashes.indexOf(String(usable[0]?.token_hash));
  assert.notEqual(winner, -1);
  assert.deepEqual(
    events.map((event) => event.event),
    ["auth_refresh_recovered", "auth_refresh_recovered"],
  );

  // The superseded answer is a dead end, like every lost successor.
  await assert.rejects(
    () => rotate(attempts[1 - winner]!.refreshToken, rotatedAt + 20_000),
    isInvalidRefreshToken,
  );
  assert.equal(await usableTokens(database), 0);
});

test("parallel first uses of one token with recovery on leave one usable token", async () => {
  const { database, initial, events, rotate } = await signedIn();

  // A stalled connection delivers the abandoned request and its retry
  // together: both read the token before either one consumes it.
  const attempts = await Promise.all([
    rotate(initial.refreshToken, rotatedAt),
    rotate(initial.refreshToken, rotatedAt),
  ]);

  assert.notEqual(attempts[0].refreshToken, attempts[1].refreshToken);
  const usable = database.rows(
    `SELECT token_hash FROM auth_refresh_tokens WHERE consumed_at IS NULL`,
  );
  assert.equal(usable.length, 1);
  assert.ok(
    (
      await Promise.all(
        attempts.map((attempt) => sha256Hex(attempt.refreshToken)),
      )
    ).includes(String(usable[0]?.token_hash)),
  );
  assert.equal(
    database.rows("SELECT count(*) AS tokens FROM auth_refresh_tokens")[0]
      ?.tokens,
    3,
  );
  assert.deepEqual(events, [
    {
      event: "auth_refresh_recovered",
      userID: 1,
      secondsSinceRotation: 0,
      windowSeconds: 600,
    },
  ]);
});

test("a request that loses every attempt revokes the family", async () => {
  const { database, initial, events, rotate } = await signedIn();

  await rotate(initial.refreshToken, rotatedAt);
  events.length = 0;
  const attempts = await Promise.allSettled(
    Array.from({ length: 8 }, () =>
      rotate(initial.refreshToken, rotatedAt + 10_000),
    ),
  );

  assert.ok(attempts.some((attempt) => attempt.status === "rejected"));
  assert.equal(await usableTokens(database), 0);
  assert.ok(
    events.some(
      (event) =>
        event.event === "auth_refresh_family_revoked" &&
        event.reason === "lost_race",
    ),
  );
  for (const attempt of attempts) {
    if (attempt.status !== "fulfilled") continue;
    await assert.rejects(
      () => rotate(attempt.value.refreshToken, rotatedAt + 20_000),
      isInvalidRefreshToken,
    );
  }
});

test("a recovery that races the successor's own rotation revokes the family", async () => {
  const { database, initial, rotate } = await signedIn();

  const second = await rotate(initial.refreshToken, rotatedAt);
  const attempts = await Promise.allSettled([
    rotate(second.refreshToken, rotatedAt + 10_000),
    rotate(initial.refreshToken, rotatedAt + 10_000),
  ]);
  const reversed = await signedIn();
  const reversedSecond = await reversed.rotate(
    reversed.initial.refreshToken,
    rotatedAt,
  );
  const reversedAttempts = await Promise.allSettled([
    reversed.rotate(reversed.initial.refreshToken, rotatedAt + 10_000),
    reversed.rotate(reversedSecond.refreshToken, rotatedAt + 10_000),
  ]);

  for (const [db, results] of [
    [database, attempts],
    [reversed.database, reversedAttempts],
  ] as const) {
    assert.equal(
      results.filter((result) => result.status === "fulfilled").length,
      1,
    );
    assert.equal(await usableTokens(db), 0);
  }
});

test("with recovery off a lost refresh response revokes the family: the behaviour before this change", async () => {
  for (const policy of [undefined, null]) {
    const { database, initial, events } = await signedIn();
    const options =
      policy === undefined
        ? undefined
        : {
            recovery: policy,
            audit: (event: RefreshAuditEvent) => events.push(event),
          };

    const lost = await rotateSession(
      database.binding,
      initial.refreshToken,
      jwtSecret,
      rotatedAt,
      options,
    );
    await assert.rejects(
      () =>
        rotateSession(
          database.binding,
          initial.refreshToken,
          jwtSecret,
          rotatedAt + 1_000,
          options,
        ),
      isInvalidRefreshToken,
    );

    assert.deepEqual(await family(database), [
      { token: await sha256Hex(initial.refreshToken), usable: 0, successor: 1 },
      { token: await sha256Hex(lost.refreshToken), usable: 0, successor: 0 },
    ]);
    assert.deepEqual(
      database.rows(
        `SELECT consumed_at FROM auth_refresh_tokens ORDER BY created_at`,
      ),
      [
        { consumed_at: rotatedAtSeconds },
        { consumed_at: rotatedAtSeconds + 1 },
      ],
    );
    await assert.rejects(
      () =>
        rotateSession(
          database.binding,
          lost.refreshToken,
          jwtSecret,
          rotatedAt + 2_000,
          options,
        ),
      isInvalidRefreshToken,
    );
  }
});

test("an expired token is refused without recovery and without a family change", async () => {
  const { database, initial, rotate } = await signedIn();

  await rotate(
    initial.refreshToken,
    signInAt + 30 * 24 * 60 * 60 * 1_000 - 1_000,
  );
  await assert.rejects(
    () => rotate(initial.refreshToken, signInAt + 30 * 24 * 60 * 60 * 1_000),
    isInvalidRefreshToken,
  );
  assert.equal(await usableTokens(database), 1);
});

test("audit events contain no token, no token hash and no family identifier", async () => {
  const { database, initial, events, rotate } = await signedIn();

  const lost = await rotate(initial.refreshToken, rotatedAt);
  const recovered = await rotate(initial.refreshToken, rotatedAt + 10_000);
  await assert.rejects(
    () => rotate(lost.refreshToken, rotatedAt + 20_000),
    isInvalidRefreshToken,
  );

  const secrets = [
    initial.refreshToken,
    lost.refreshToken,
    recovered.refreshToken,
    initial.accessToken,
    recovered.accessToken,
  ];
  const forbidden = [
    ...secrets,
    ...(await Promise.all(secrets.map((secret) => sha256Hex(secret)))),
    ...database
      .rows("SELECT DISTINCT family_id FROM auth_refresh_tokens")
      .map((row) => String(row.family_id)),
  ].flatMap((value) => [value, value.slice(0, 6), value.slice(-6)]);
  const serialized = JSON.stringify(events);
  assert.equal(events.length, 2);
  for (const value of forbidden) {
    assert.ok(!serialized.includes(value), "audit event leaks a credential");
  }
  for (const event of events) {
    assert.deepEqual(
      Object.keys(event).filter(
        (key) =>
          ![
            "event",
            "userID",
            "reason",
            "secondsSinceRotation",
            "windowSeconds",
          ].includes(key),
      ),
      [],
    );
  }
});

test("a replay with an older clock than the last rotation recovers or revokes", async () => {
  // Two isolates can disagree by a second, and a rotation can commit while a
  // slower request still holds its earlier `now`.
  const recovered = await signedIn();
  await recovered.rotate(recovered.initial.refreshToken, rotatedAt);
  await recovered.rotate(recovered.initial.refreshToken, rotatedAt - 1_000);
  assert.equal(await usableTokens(recovered.database), 1);

  const revoked = await signedIn();
  const first = await revoked.rotate(revoked.initial.refreshToken, rotatedAt);
  await revoked.rotate(first.refreshToken, rotatedAt + 1_000);
  await assert.rejects(
    () => revoked.rotate(revoked.initial.refreshToken, rotatedAt),
    isInvalidRefreshToken,
  );
  assert.equal(await usableTokens(revoked.database), 0);
});

test("recovery is on only for the exact switch and a window inside the limits", () => {
  const policy = (enabled?: string, window?: string) =>
    refreshRecoveryPolicy({
      COMINAVI_REFRESH_RECOVERY_ENABLED: enabled,
      COMINAVI_REFRESH_RECOVERY_WINDOW_SECONDS: window,
    });
  assert.deepEqual(policy("true", "600"), { windowSeconds: 600 });
  assert.deepEqual(policy("true", "604800"), { windowSeconds: 604_800 });
  for (const off of [undefined, "", "false", "TRUE", " true", "1", "on"]) {
    assert.equal(policy(off, "600"), null, String(off));
  }
  for (const invalid of [
    ...[undefined, "", "0", "-1", "1.5", "10m", "1e3", " 600", "0x10"],
    // One zero too many must not give a longer window than intended.
    ...["604801", "864000", "99999999999999"],
  ]) {
    assert.equal(policy("true", invalid), null, String(invalid));
  }
});

// Not a pin of the present values: the deploy runs this suite, so an operator
// must be able to switch recovery off or change the window in one commit.
test("the recovery variables in wrangler.jsonc are a valid operator setting", () => {
  const configuration = readFileSync(
    new URL("../wrangler.jsonc", import.meta.url),
    "utf8",
  );
  const variable = (name: string) =>
    new RegExp(`^\\s*"${name}": "([^"]*)",$`, "m").exec(configuration)?.[1];
  const enabled = variable("COMINAVI_REFRESH_RECOVERY_ENABLED");
  assert.ok(enabled === "true" || enabled === "false", String(enabled));
  assert.ok(
    refreshRecoveryPolicy({
      COMINAVI_REFRESH_RECOVERY_ENABLED: "true",
      COMINAVI_REFRESH_RECOVERY_WINDOW_SECONDS: variable(
        "COMINAVI_REFRESH_RECOVERY_WINDOW_SECONDS",
      ),
    }),
  );
});

test("POST /api/v2/auth/refresh obeys the recovery switch", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "warn", (line: unknown) => {
    lines.push(String(line));
  });
  const app = createHomepageApp(() => new Response("astro"));
  const refresh = async (
    database: SQLiteD1Database,
    variables: Record<string, string>,
    refreshToken: string,
  ) => {
    const response = await app.fetch(
      new Request("https://cominavi.net/api/v2/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
      }),
      {
        COMINAVI_DB: database.binding,
        COMINAVI_JWT_SECRET: jwtSecret,
        ...variables,
      } as unknown as Cloudflare.Env,
      {
        waitUntil() {},
        passThroughOnException() {},
        props: {},
        exports: {},
        tracing: {},
      } as unknown as ExecutionContext,
    );
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  };
  const signIn = async () => {
    const database = new SQLiteD1Database(schema);
    const session = await createSession(
      database.binding,
      identity,
      jwtSecret,
      Date.now() - 900_000,
    );
    return { database, session };
  };
  const tokens: string[] = [];

  {
    const variables = {
      COMINAVI_REFRESH_RECOVERY_ENABLED: "true",
      COMINAVI_REFRESH_RECOVERY_WINDOW_SECONDS: "86400",
    };
    const { database, session } = await signIn();
    const lost = await refresh(database, variables, session.refreshToken);
    const recovered = await refresh(database, variables, session.refreshToken);
    assert.equal(lost.status, 200);
    assert.equal(recovered.status, 200);
    assert.deepEqual(Object.keys(recovered.body), Object.keys(lost.body));
    assert.notEqual(recovered.body.refreshToken, lost.body.refreshToken);
    assert.equal(await usableTokens(database), 1);
    tokens.push(
      session.refreshToken,
      String(lost.body.refreshToken),
      String(recovered.body.refreshToken),
    );
    // The lost successor is real reuse.
    const reuse = await refresh(
      database,
      variables,
      String(lost.body.refreshToken),
    );
    assert.equal(reuse.status, 401);
    assert.equal(await usableTokens(database), 0);
  }
  assert.deepEqual(
    lines.map((line) => JSON.parse(line).event),
    ["auth_refresh_recovered", "auth_refresh_family_revoked"],
  );

  // Recovery off: the answer and the rows are those of the old behaviour.
  const off: Record<string, string>[] = [
    {},
    {
      COMINAVI_REFRESH_RECOVERY_ENABLED: "false",
      COMINAVI_REFRESH_RECOVERY_WINDOW_SECONDS: "86400",
    },
  ];
  for (const variables of off) {
    const { database, session } = await signIn();
    const lost = await refresh(database, variables, session.refreshToken);
    const replay = await refresh(database, variables, session.refreshToken);
    assert.equal(lost.status, 200);
    assert.deepEqual(replay, {
      status: 401,
      body: {
        error: "invalid_refresh_token",
        message:
          "The ComiNavi refresh token is invalid or has already been used.",
      },
    });
    assert.equal(await usableTokens(database), 0);
    assert.equal(
      database.rows("SELECT count(*) AS tokens FROM auth_refresh_tokens")[0]
        ?.tokens,
      2,
    );
    tokens.push(session.refreshToken, String(lost.body.refreshToken));
  }
  assert.equal(lines.length, 4);
  const { secondsSinceRotation, ...revoked } = JSON.parse(lines[3]!);
  assert.deepEqual(revoked, {
    event: "auth_refresh_family_revoked",
    reason: "reused",
  });
  assert.ok(Number.isInteger(secondsSinceRotation));

  // No log line contains a token, a part of a token or a token hash.
  const logged = lines.join("\n");
  assert.doesNotMatch(logged, /userID/);
  for (const token of tokens) {
    const hash = await sha256Hex(token);
    for (const secret of [token, token.slice(0, 6), hash, hash.slice(0, 6)]) {
      assert.ok(!logged.includes(secret), "a log line leaks a credential");
    }
  }
});

async function signedIn() {
  const database = new SQLiteD1Database(schema);
  const initial = await createSession(
    database.binding,
    identity,
    jwtSecret,
    signInAt,
  );
  const events: RefreshAuditEvent[] = [];
  const rotate = (refreshToken: string, nowMilliseconds: number) =>
    rotateSession(database.binding, refreshToken, jwtSecret, nowMilliseconds, {
      recovery,
      audit: (event) => events.push(event),
    });
  return { database, initial, events, rotate };
}

async function usableTokens(database: SQLiteD1Database): Promise<number> {
  return Number(
    database.rows(
      `SELECT count(*) AS usable FROM auth_refresh_tokens
       WHERE consumed_at IS NULL`,
    )[0]?.usable,
  );
}

async function family(database: SQLiteD1Database) {
  return database.rows(
    `SELECT token_hash AS token, consumed_at IS NULL AS usable,
            replaced_by_hash IS NOT NULL AS successor
     FROM auth_refresh_tokens ORDER BY rowid`,
  );
}

function isInvalidRefreshToken(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: unknown }).code === "invalid_refresh_token" &&
    "status" in error &&
    (error as { status: unknown }).status === 401
  );
}

// The refresh-token table has the production constraints of
// migrations/0003_accounts_shared_plans.sql, except WITHOUT ROWID, so that
// rowid gives the insertion order.
const schema = `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    public_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    avatar_provider_url TEXT,
    avatar_object_key TEXT,
    profile_revision INTEGER NOT NULL,
    auth_version INTEGER NOT NULL,
    deletion_pending_at INTEGER,
    last_auth_fenced_at INTEGER,
    last_auth_fence_request_id TEXT,
    last_auth_fence_payload_hash TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE user_identities (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    provider TEXT NOT NULL,
    provider_environment TEXT NOT NULL,
    provider_user_id INTEGER,
    provider_email TEXT
  );
  CREATE TABLE auth_refresh_tokens (
    token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    family_id TEXT NOT NULL,
    auth_version INTEGER NOT NULL CHECK (auth_version > 0),
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER,
    replaced_by_hash TEXT,
    created_at INTEGER NOT NULL,
    CHECK (consumed_at IS NULL OR consumed_at >= created_at)
  ) STRICT;
  CREATE INDEX auth_refresh_tokens_user
    ON auth_refresh_tokens (user_id, expires_at);
  CREATE INDEX auth_refresh_tokens_family
    ON auth_refresh_tokens (family_id, created_at);
  CREATE TABLE auth_logout_receipts (
    request_id TEXT PRIMARY KEY,
    payload_hash TEXT NOT NULL,
    subject_digest TEXT NOT NULL,
    original_auth_version INTEGER NOT NULL,
    result_auth_version INTEGER NOT NULL,
    refresh_token_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE auth_logout_atomic_assertions (
    request_id TEXT PRIMARY KEY
      REFERENCES auth_logout_receipts(request_id) ON DELETE CASCADE,
    committed INTEGER NOT NULL CHECK (committed = 1),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE push_devices (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    enabled INTEGER NOT NULL,
    invalidated_at INTEGER,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE notification_deliveries (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    status TEXT NOT NULL,
    lease_expires_at INTEGER,
    last_error TEXT,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE shared_plan_notification_deliveries (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    status TEXT NOT NULL,
    lease_expires_at INTEGER,
    last_error TEXT,
    updated_at INTEGER NOT NULL
  );
  INSERT INTO users (
    id, public_id, display_name, profile_revision, auth_version, updated_at
  ) VALUES (1, '${identity.subject}', 'User', 1, 1, 1000);
`;
