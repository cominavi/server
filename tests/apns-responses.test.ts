// What the push consumer does with each kind of APNs answer, for both kinds
// of push (a favorite circle's update, a Shared Plan alert). Reason strings
// and status codes are those of Apple's "Handling notification responses
// from APNs" table.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

import { processPushQueueMessage } from "../src/lib/server/apns";
import type { PushQueueMessage } from "../src/lib/server/push-queue";
import { SQLiteD1Database } from "./sqlite-d1";

const kinds = ["circle-update", "shared-plan"] as const;
type Kind = (typeof kinds)[number];

const deviceToken = "b".repeat(64);
const productionHost = "api.push.apple.com";
const sandboxHost = "api.sandbox.push.apple.com";
const privateKey = generateKeyPairSync("ec", { namedCurve: "P-256" })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

// The provider token is cached for each (team, key) in the module. A key ID
// of its own keeps one test's token out of the next test.
let keyNumber = 0;
function freshKeyID(): string {
  keyNumber += 1;
  return `KEY${keyNumber}`;
}

interface Sent {
  host: string;
  authorization: string;
}

interface Attempt {
  acked: number;
  retried: number;
  sent: Sent[];
  row: {
    status: string;
    last_error: string | null;
    attempt_count: number;
    apns_id: string | null;
  };
  deviceEnabled: number;
}

/**
 * Runs one queue message of `kind` against a new database whose device is
 * registered for the production environment.
 */
async function attempt(
  kind: Kind,
  keyID: string,
  answer: (sent: Sent, index: number) => Response | Promise<Response>,
  nowMilliseconds = 1_001_000,
  database = seededDatabase(),
  signingKey = privateKey,
  deliveryID = 1,
): Promise<Attempt> {
  const sent: Sent[] = [];
  let acked = 0;
  let retried = 0;
  await processPushQueueMessage(
    {
      body:
        kind === "shared-plan"
          ? { kind: "shared-plan", sharedPlanDeliveryID: deliveryID }
          : { deliveryID },
      ack: () => {
        acked += 1;
      },
      retry: () => {
        retried += 1;
      },
    } as unknown as Message<PushQueueMessage>,
    {
      COMINAVI_DB: database.binding,
      COMINAVI_APNS_KEY_ID: keyID,
      COMINAVI_APNS_TEAM_ID: "TEAMID",
      COMINAVI_APNS_PRIVATE_KEY: signingKey,
    },
    (async (input: RequestInfo | URL) => {
      const request = input as Request;
      const entry = {
        host: new URL(request.url).host,
        authorization: request.headers.get("Authorization") ?? "",
      };
      sent.push(entry);
      return answer(entry, sent.length - 1);
    }) as typeof fetch,
    nowMilliseconds,
  );
  const table =
    kind === "shared-plan"
      ? "shared_plan_notification_deliveries"
      : "notification_deliveries";
  return {
    acked,
    retried,
    sent,
    row: database.rows(
      `SELECT status, last_error, attempt_count, apns_id
       FROM ${table} WHERE id = 1`,
    )[0] as Attempt["row"],
    deviceEnabled: database.rows(
      "SELECT enabled FROM push_devices WHERE id = 1",
    )[0]?.enabled as number,
  };
}

function rejection(status: number, reason: string): Response {
  return Response.json({ reason }, { status });
}

function accepted(): Response {
  return new Response(null, { status: 200, headers: { "apns-id": "APNS-ID" } });
}

/** Fills the provider token cache: the token of `keyID` is issued at `at`. */
async function issueProviderToken(keyID: string, at: number): Promise<void> {
  await attempt("circle-update", keyID, accepted, at);
}

/** Silences and records the consumer's log lines. */
function recordLogs(t: TestContext): () => Array<Record<string, unknown>> {
  const warn = t.mock.method(console, "warn", () => undefined);
  const error = t.mock.method(console, "error", () => undefined);
  return () =>
    [...warn.mock.calls, ...error.mock.calls].map(
      (call) => call.arguments[0] as Record<string, unknown>,
    );
}

for (const kind of kinds) {
  test(`${kind}: a stale provider token is replaced once and the push is sent`, async (t) => {
    const logs = recordLogs(t);
    const keyID = freshKeyID();
    await issueProviderToken(keyID, 1_001_000);
    const result = await attempt(
      kind,
      keyID,
      (_, index) =>
        index === 0 ? rejection(403, "ExpiredProviderToken") : accepted(),
      1_001_000 + 1_200_000,
    );
    assert.equal(result.sent.length, 2);
    assert.deepEqual(
      result.sent.map((entry) => entry.host),
      [productionHost, productionHost],
    );
    assert.notEqual(
      result.sent[0]!.authorization,
      result.sent[1]!.authorization,
    );
    assert.deepEqual([result.acked, result.retried], [1, 0]);
    assert.equal(result.row.status, "delivered");
    assert.equal(result.deviceEnabled, 1);
    assert.ok(
      logs().some(
        (line) =>
          line.event === "apns_response" &&
          line.status === 403 &&
          line.reason === "ExpiredProviderToken",
      ),
    );
  });

  test(`${kind}: a provider token that APNs keeps rejecting leaves the push to retry, and changes at most once in 20 minutes`, async (t) => {
    const logs = recordLogs(t);
    const keyID = freshKeyID();
    const issuedAt = 1_001_000;
    const always = () => rejection(403, "InvalidProviderToken");
    const minutes = async (after: number) =>
      attempt(kind, keyID, always, issuedAt + after * 60_000);

    // A new token is rejected at once. It is not replaced.
    const first = await minutes(0);
    assert.equal(first.sent.length, 1);
    // The push is not lost: the provider's credentials are not its fault.
    assert.deepEqual([first.acked, first.retried], [0, 1]);
    assert.equal(first.row.status, "retry");
    assert.equal(first.row.last_error, "InvalidProviderToken");
    assert.equal(first.deviceEnabled, 1);

    const second = await minutes(19);
    assert.equal(second.sent.length, 1);
    assert.equal(second.sent[0]!.authorization, first.sent[0]!.authorization);
    assert.equal(second.row.status, "retry");

    const third = await minutes(20);
    assert.equal(third.sent.length, 2);
    assert.equal(third.sent[0]!.authorization, first.sent[0]!.authorization);
    assert.notEqual(third.sent[1]!.authorization, first.sent[0]!.authorization);
    assert.equal(third.row.status, "retry");

    // The replacement has the same minimum age.
    const fourth = await minutes(39);
    assert.equal(fourth.sent.length, 1);
    assert.equal(fourth.sent[0]!.authorization, third.sent[1]!.authorization);
    const fifth = await minutes(40);
    assert.equal(fifth.sent.length, 2);

    const actions = logs()
      .filter((line) => line.event === "apns_response")
      .map((line) => line.action);
    assert.ok(actions.includes("provider_token_replaced"));
    assert.ok(actions.includes("retry"));
  });

  test(`${kind}: any other 403 leaves the push to retry without a new token`, async (t) => {
    recordLogs(t);
    const result = await attempt(kind, freshKeyID(), () =>
      rejection(403, "BadEnvironmentKeyIdInToken"),
    );
    assert.equal(result.sent.length, 1);
    assert.deepEqual([result.acked, result.retried], [0, 1]);
    assert.equal(result.row.status, "retry");
    assert.equal(result.row.last_error, "BadEnvironmentKeyIdInToken");
    assert.equal(result.deviceEnabled, 1);
  });

  test(`${kind}: a token of the other environment is delivered there and the device stays enabled`, async (t) => {
    const logs = recordLogs(t);
    const result = await attempt(kind, freshKeyID(), (sent) =>
      sent.host === productionHost
        ? rejection(400, "BadDeviceToken")
        : accepted(),
    );
    assert.deepEqual(
      result.sent.map((entry) => entry.host),
      [productionHost, sandboxHost],
    );
    assert.equal(result.sent[1]!.authorization, result.sent[0]!.authorization);
    assert.deepEqual([result.acked, result.retried], [1, 0]);
    assert.equal(result.row.status, "delivered");
    assert.equal(result.row.apns_id, "APNS-ID");
    assert.equal(result.deviceEnabled, 1);
    assert.ok(
      logs().some(
        (line) =>
          line.event === "apns_response" &&
          line.reason === "BadDeviceToken" &&
          line.action === "other_environment_accepted",
      ),
    );
  });

  test(`${kind}: a token that both environments reject disables the device`, async (t) => {
    recordLogs(t);
    const result = await attempt(kind, freshKeyID(), () =>
      rejection(400, "BadDeviceToken"),
    );
    assert.deepEqual(
      result.sent.map((entry) => entry.host),
      [productionHost, sandboxHost],
    );
    assert.deepEqual([result.acked, result.retried], [1, 0]);
    assert.equal(result.row.status, "dead");
    assert.equal(result.row.last_error, "BadDeviceToken");
    assert.equal(result.deviceEnabled, 0);
  });

  for (const [name, answer] of [
    ["an unclear answer", () => rejection(503, "ServiceUnavailable")],
    ["a refused provider token", () => rejection(403, "InvalidProviderToken")],
    [
      "no answer",
      () => {
        throw new TypeError(`cannot load https://host/3/device/${deviceToken}`);
      },
    ],
  ] as const) {
    test(`${kind}: ${name} from the other environment ends the delivery and keeps the device`, async (t) => {
      const logs = recordLogs(t);
      const result = await attempt(kind, freshKeyID(), (sent) =>
        sent.host === productionHost
          ? rejection(400, "BadDeviceToken")
          : answer(),
      );
      assert.deepEqual(
        result.sent.map((entry) => entry.host),
        [productionHost, sandboxHost],
      );
      // Never a retry: that would send to the refused token again.
      assert.deepEqual([result.acked, result.retried], [1, 0]);
      assert.equal(result.row.status, "dead");
      assert.equal(result.row.last_error, "BadDeviceToken");
      assert.equal(result.deviceEnabled, 1);
      assert.ok(
        logs().some(
          (line) =>
            line.event === "apns_response" &&
            line.reason === "BadDeviceToken" &&
            line.environment === "production" &&
            line.action === "dead",
        ),
      );
      assert.ok(
        logs().some(
          (line) =>
            (line.event === "apns_response" &&
              line.environment === "sandbox") ||
            line.event === "push_attempt_error",
        ),
      );
      assert.ok(!JSON.stringify(logs()).includes(deviceToken));
    });
  }

  test(`${kind}: a signing key that the other environment refuses leaves the first answer, and the device is disabled`, async (t) => {
    recordLogs(t);
    const result = await attempt(kind, freshKeyID(), (sent) =>
      sent.host === productionHost
        ? rejection(400, "BadDeviceToken")
        : rejection(403, "BadEnvironmentKeyIdInToken"),
    );
    assert.equal(result.sent.length, 2);
    assert.deepEqual([result.acked, result.retried], [1, 0]);
    assert.equal(result.row.status, "dead");
    assert.equal(result.row.last_error, "BadDeviceToken");
    assert.equal(result.deviceEnabled, 0);
  });

  test(`${kind}: an unregistered token disables the device without a second request`, async (t) => {
    const logs = recordLogs(t);
    const result = await attempt(kind, freshKeyID(), () =>
      rejection(410, "Unregistered"),
    );
    assert.equal(result.sent.length, 1);
    assert.deepEqual([result.acked, result.retried], [1, 0]);
    assert.equal(result.row.status, "dead");
    assert.equal(result.row.last_error, "Unregistered");
    assert.equal(result.deviceEnabled, 0);
    assert.ok(
      logs().some(
        (line) =>
          line.event === "apns_response" &&
          line.status === 410 &&
          line.reason === "Unregistered" &&
          line.action === "device_disabled",
      ),
    );
  });

  test(`${kind}: every rejection is logged with its status and reason, without the device token or the provider token`, async (t) => {
    const logs = recordLogs(t);
    const result = await attempt(kind, freshKeyID(), () =>
      rejection(400, "PayloadEmpty"),
    );
    assert.equal(result.sent.length, 1);
    assert.deepEqual([result.acked, result.retried], [1, 0]);
    assert.equal(result.row.status, "dead");
    assert.equal(result.row.last_error, "PayloadEmpty");
    assert.equal(result.deviceEnabled, 1);

    const lines = logs().filter((line) => line.event === "apns_response");
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!.kind, kind.replace("-", "_"));
    assert.equal(lines[0]!.status, 400);
    assert.equal(lines[0]!.reason, "PayloadEmpty");
    assert.equal(lines[0]!.environment, "production");
    assert.equal(lines[0]!.action, "dead");
    const text = JSON.stringify(logs());
    assert.ok(!text.includes(deviceToken));
    const jwt = result.sent[0]!.authorization.replace(/^bearer /, "");
    assert.ok(jwt.length > 40);
    assert.ok(!text.includes(jwt));
  });

  test(`${kind}: a request that fails in transport is logged and retried`, async (t) => {
    const logs = recordLogs(t);
    const result = await attempt(kind, freshKeyID(), () => {
      throw new TypeError("network connection lost");
    });
    assert.deepEqual([result.acked, result.retried], [0, 1]);
    assert.equal(result.row.status, "retry");
    assert.equal(result.deviceEnabled, 1);
    assert.ok(
      logs().some(
        (line) =>
          line.event === "push_attempt_error" &&
          line.kind === kind.replace("-", "_") &&
          line.message === "network connection lost",
      ),
    );
  });
  for (const [status, reason] of [
    [410, "ExpiredToken"],
    [400, "DeviceTokenNotForTopic"],
  ] as const) {
    test(`${kind}: ${status} ${reason} disables the device after one request`, async (t) => {
      recordLogs(t);
      const result = await attempt(kind, freshKeyID(), () =>
        rejection(status, reason),
      );
      assert.equal(result.sent.length, 1);
      assert.deepEqual([result.acked, result.retried], [1, 0]);
      assert.equal(result.row.status, "dead");
      assert.equal(result.deviceEnabled, 0);
    });
  }

  for (const [status, reason] of [
    [429, "TooManyRequests"],
    [429, "TooManyProviderTokenUpdates"],
    [500, "InternalServerError"],
  ] as const) {
    test(`${kind}: ${status} ${reason} is logged and retried`, async (t) => {
      const logs = recordLogs(t);
      const result = await attempt(kind, freshKeyID(), () =>
        rejection(status, reason),
      );
      assert.equal(result.sent.length, 1);
      assert.deepEqual([result.acked, result.retried], [0, 1]);
      assert.equal(result.row.status, "retry");
      assert.equal(result.deviceEnabled, 1);
      assert.deepEqual(
        logs()
          .filter((line) => line.event === "apns_response")
          .map((line) => [line.status, line.reason, line.action]),
        [[status, reason, "retry"]],
      );
    });
  }

  test(`${kind}: 403 Forbidden ends the delivery and keeps the device`, async (t) => {
    recordLogs(t);
    const result = await attempt(kind, freshKeyID(), () =>
      rejection(403, "Forbidden"),
    );
    // Apple says not to retry after this reason.
    assert.equal(result.sent.length, 1);
    assert.deepEqual([result.acked, result.retried], [1, 0]);
    assert.equal(result.row.status, "dead");
    assert.equal(result.deviceEnabled, 1);
  });

  test(`${kind}: a token that the app registers during the request stays enabled`, async (t) => {
    recordLogs(t);
    const database = seededDatabase();
    const result = await attempt(
      kind,
      freshKeyID(),
      () => {
        database.native.exec(
          `UPDATE push_devices SET token = '${"d".repeat(64)}' WHERE id = 1`,
        );
        return rejection(410, "Unregistered");
      },
      1_001_000,
      database,
    );
    assert.equal(result.row.status, "dead");
    assert.equal(result.deviceEnabled, 1);
  });

  test(`${kind}: the row and the log of a failed attempt contain no device token`, async (t) => {
    const logs = recordLogs(t);
    const result = await attempt(kind, freshKeyID(), () => {
      throw new TypeError(
        `cannot load /3/device/${deviceToken}\nparams: bound-value`,
      );
    });
    assert.equal(result.row.status, "retry");
    assert.equal(result.row.last_error, "cannot load /3/device/[token]");
    assert.doesNotMatch(JSON.stringify(logs()), /b{64}|bound-value/);
  });
}

test("a provider token is used for less than 50 minutes", async (t) => {
  recordLogs(t);
  const keyID = freshKeyID();
  const tokenAt = async (minutes: number) =>
    (
      await attempt(
        "circle-update",
        keyID,
        accepted,
        1_001_000 + minutes * 60_000,
      )
    ).sent[0]!.authorization;
  const first = await tokenAt(0);
  assert.equal(await tokenAt(49), first);
  assert.notEqual(await tokenAt(50), first);
});

test("a batch in a new isolate signs one provider token", async (t) => {
  recordLogs(t);
  const keyID = freshKeyID();
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      attempt(kinds[index % 2]!, keyID, accepted),
    ),
  );
  assert.equal(
    new Set(results.map((result) => result.sent[0]!.authorization)).size,
    1,
  );
});

test("a rejection of the older token uses the token that replaced it", async (t) => {
  recordLogs(t);
  const keyID = freshKeyID();
  const minutes = (value: number) => 1_001_000 + value * 60_000;
  await issueProviderToken(keyID, minutes(0));
  let replacement = "";
  const result = await attempt(
    "circle-update",
    keyID,
    async (_, index) => {
      if (index > 0) return accepted();
      // The cache gets a new token while this answer is under way.
      const other = await attempt("shared-plan", keyID, accepted, minutes(50));
      replacement = other.sent[0]!.authorization;
      return rejection(403, "ExpiredProviderToken");
    },
    minutes(49),
  );
  assert.equal(result.sent.length, 2);
  assert.equal(result.sent[1]!.authorization, replacement);
  assert.equal(result.row.status, "delivered");
});

test("a signing that fails does not stay for the next push", async (t) => {
  recordLogs(t);
  const keyID = freshKeyID();
  const failed = await attempt(
    "circle-update",
    keyID,
    accepted,
    1_001_000,
    seededDatabase(),
    "not a key",
  );
  assert.equal(failed.sent.length, 0);
  assert.equal(failed.row.status, "retry");
  const next = await attempt("circle-update", keyID, accepted);
  assert.equal(next.row.status, "delivered");
});

test("a change with attempts left survives the older changes of its group", async (t) => {
  recordLogs(t);
  const database = seededDatabase();
  const event = "d".repeat(64);
  database.native.exec(`
    UPDATE shared_plan_notification_deliveries SET attempt_count = 7;
    INSERT INTO shared_plan_events (
      id, plan_id, actor_user_id, event_type, i18n_key, payload_version,
      payload_json, created_at, source_kind, source_id, membership_epoch
    ) SELECT '${event}', plan_id, NULL, event_type, i18n_key, 1,
             payload_json, 1, 'conflict', '${event}', 1
      FROM shared_plan_events;
    INSERT INTO shared_plan_notification_deliveries (
      id, event_id, user_id, device_id, urgency, status, attempt_count,
      available_at, created_at, updated_at
    ) VALUES (2, '${event}', 1, 1, 'conflict', 'pending', 0, 1, 1, 1);
  `);
  const result = await attempt(
    "shared-plan",
    freshKeyID(),
    () => rejection(403, "InvalidProviderToken"),
    1_001_000,
    database,
  );
  assert.equal(result.sent.length, 1);
  assert.deepEqual([result.acked, result.retried], [0, 1]);
  assert.deepEqual(
    database.rows(
      `SELECT id, status, attempt_count, available_at
       FROM shared_plan_notification_deliveries ORDER BY id`,
    ),
    [
      { id: 1, status: "dead", attempt_count: 8, available_at: 1 },
      { id: 2, status: "retry", attempt_count: 1, available_at: 1_001 + 30 },
    ],
  );
});

test("a change that waits for its backoff loses no attempt to a newer change", async (t) => {
  recordLogs(t);
  const database = seededDatabase();
  const addChange = (id: number) =>
    database.native.exec(`
      INSERT INTO shared_plan_events (
        id, plan_id, actor_user_id, event_type, i18n_key, payload_version,
        payload_json, created_at, source_kind, source_id, membership_epoch
      ) SELECT 'change-${id}', plan_id, NULL, event_type, i18n_key, 1,
               payload_json, 1, 'conflict', 'change-${id}', 1
        FROM shared_plan_events LIMIT 1;
      INSERT INTO shared_plan_notification_deliveries (
        id, event_id, user_id, device_id, urgency, status, attempt_count,
        available_at, created_at, updated_at
      ) VALUES (${id}, 'change-${id}', 1, 1, 'conflict', 'pending', 0, 1, 1, 1);
    `);
  const attempts = () =>
    database
      .rows(
        `SELECT attempt_count, status
         FROM shared_plan_notification_deliveries ORDER BY id`,
      )
      .map((row) => [row.attempt_count, row.status]);
  const send = (deliveryID: number, seconds: number, status: number) =>
    attempt(
      "shared-plan",
      "BACKOFF-KEY",
      () => (status === 200 ? accepted() : rejection(status, "Shutdown")),
      1_001_000 + seconds * 1_000,
      database,
      privateKey,
      deliveryID,
    );

  await send(1, 0, 503);
  assert.deepEqual(attempts(), [[1, "retry"]]);
  // Ten seconds later the first change still waits (30 s).
  addChange(2);
  await send(2, 10, 503);
  assert.deepEqual(attempts(), [
    [1, "retry"],
    [1, "retry"],
  ]);
  // Both are due again, so both count.
  await send(2, 40, 503);
  assert.deepEqual(attempts(), [
    [2, "retry"],
    [2, "retry"],
  ]);
  // A newer change still takes the waiting ones with it.
  addChange(3);
  const last = await send(3, 50, 200);
  assert.equal(last.sent.length, 1);
  assert.deepEqual(attempts(), [
    [2, "delivered"],
    [2, "delivered"],
    [1, "delivered"],
  ]);
});

for (const kind of kinds) {
  test(`${kind}: the eighth failed attempt ends the delivery`, async (t) => {
    recordLogs(t);
    const database = seededDatabase();
    database.native.exec(`
      UPDATE shared_plan_notification_deliveries SET attempt_count = 7;
      UPDATE notification_deliveries SET attempt_count = 7;
    `);
    const result = await attempt(
      kind,
      freshKeyID(),
      () => rejection(503, "Shutdown"),
      1_001_000,
      database,
    );
    assert.deepEqual([result.acked, result.retried], [1, 0]);
    assert.equal(result.row.status, "dead");
    assert.equal(result.row.attempt_count, 8);
    assert.equal(result.deviceEnabled, 1);
  });

  test(`${kind}: an environment that the app corrects during the request stays enabled`, async (t) => {
    recordLogs(t);
    const database = seededDatabase();
    const result = await attempt(
      kind,
      freshKeyID(),
      () => {
        database.native.exec(
          "UPDATE push_devices SET apns_environment = 'sandbox' WHERE id = 1",
        );
        return rejection(410, "Unregistered");
      },
      1_001_000,
      database,
    );
    assert.equal(result.row.status, "dead");
    assert.equal(result.deviceEnabled, 1);
  });
}

test("messages that run at once share one provider token, and one replacement after a rejection", async (t) => {
  recordLogs(t);
  const keyID = freshKeyID();
  await issueProviderToken(keyID, 1_001_000);
  let first: string | undefined;
  // One queue batch: several messages in one isolate at the same time. APNs
  // rejects the first token that it sees and accepts any other.
  const results = await Promise.all(
    [...kinds, ...kinds, ...kinds].map((kind) =>
      attempt(
        kind,
        keyID,
        (sent) => {
          first ??= sent.authorization;
          return sent.authorization === first
            ? rejection(403, "ExpiredProviderToken")
            : accepted();
        },
        1_001_000 + 1_200_000,
      ),
    ),
  );
  for (const result of results) {
    assert.equal(result.row.status, "delivered");
    assert.equal(result.sent.length, 2);
  }
  // APNs limits how often the provider token may change, so the messages
  // must not sign one each: one token at the start, one replacement.
  assert.equal(
    new Set(results.map((result) => result.sent[0]!.authorization)).size,
    1,
  );
  assert.equal(
    new Set(results.map((result) => result.sent[1]!.authorization)).size,
    1,
  );
});

function seededDatabase(): SQLiteD1Database {
  const database = new SQLiteD1Database(
    [
      "migrations/0001_following_imports.sql",
      "migrations/0002_realtime_service.sql",
      "migrations/0003_accounts_shared_plans.sql",
      "migrations/0004_sanitized_catalog.sql",
      "migrations/0005_shared_plan_crdt_notifications.sql",
      "migrations/0006_notification_inbox.sql",
      "migrations/0015_shared_plan_push_importance.sql",
    ]
      .map((path) => readFileSync(path, "utf8"))
      .join("\n"),
  );
  const planID = "11111111-1111-4111-8111-111111111111";
  const eventID = "e".repeat(64);
  database.native.exec(`
    INSERT INTO users (
      id, public_id, display_name, profile_revision, auth_version,
      created_at, updated_at, last_authenticated_at
    ) VALUES (1, '${"1".repeat(32)}', 'Push User', 1, 1, 1, 1, 1);
    INSERT INTO push_devices (
      id, user_id, installation_id, token, token_sha256, apns_environment,
      bundle_id, enabled, created_at, updated_at, last_registered_at
    ) VALUES (1, 1, 'installation-1', '${deviceToken}', '${"c".repeat(64)}',
              'production', 'llc.mikunet.cominavi', 1, 1, 1, 1);

    INSERT INTO circles (
      comiket_no, wc_id, circle_name, created_at, updated_at
    ) VALUES (109, 101, 'Circle', 1, 1);
    INSERT INTO ingest_batches (
      id, source, idempotency_key, payload_sha256, schema_version,
      observed_at, received_at, raw_payload_json
    ) VALUES (1, 'fixture', 'fixture', '${"a".repeat(64)}', 1, 1, 1, '{}');
    INSERT INTO social_posts (
      post_id, author_handle, text, occurred_at, latest_observed_at,
      raw_post_json
    ) VALUES ('post-1', 'circle', 'Update', 1, 1, '{}');
    INSERT INTO circle_update_events (
      id, event_key, ingest_batch_id, source, source_revision, post_id,
      update_kind, state_kind, state_value, confidence, occurred_at,
      notifiable, evidence_json, created_at
    ) VALUES (1, 'event-1', 1, 'fixture', 1, 'post-1',
              'presence_present', 'presence', 'present', 'high', 1, 1, '{}', 1);
    INSERT INTO circle_update_targets (update_event_id, comiket_no, wc_id)
      VALUES (1, 109, 101);
    INSERT INTO favorite_sets (user_id, comiket_no, revision, updated_at)
      VALUES (1, 109, 1, 1);
    INSERT INTO user_favorites (
      user_id, comiket_no, wc_id, color, notifications_enabled, active,
      snapshot_revision, created_at, updated_at
    ) VALUES (1, 109, 101, 1, 1, 1, 1, 1, 1);
    INSERT INTO notification_deliveries (
      id, update_event_id, user_id, device_id, status, attempt_count,
      available_at, created_at, updated_at
    ) VALUES (1, 1, 1, 1, 'pending', 0, 1, 1, 1);

    INSERT INTO shared_plans (
      id, comiket_no, name, owner_user_id, revision, created_at, updated_at
    ) VALUES ('${planID}', 109, 'Plan', 1, 1, 1, 1);
    INSERT INTO shared_plan_members (
      plan_id, user_id, role, joined_at, updated_at
    ) VALUES ('${planID}', 1, 'owner', 1, 1);
    INSERT INTO shared_plan_events (
      id, plan_id, actor_user_id, event_type, i18n_key, payload_version,
      payload_json, created_at, source_kind, source_id, membership_epoch
    ) VALUES (
      '${eventID}', '${planID}', NULL, 'shared_plan.conflict.v1',
      'shared_plan.conflict', 1, '{"v":1}', 1, 'conflict',
      '${"f".repeat(64)}', 1
    );
    INSERT INTO shared_plan_notification_deliveries (
      id, event_id, user_id, device_id, urgency, status, attempt_count,
      available_at, created_at, updated_at
    ) VALUES (1, '${eventID}', 1, 1, 'conflict', 'pending', 0, 1, 1, 1);
  `);
  return database;
}
