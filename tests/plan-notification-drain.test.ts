// The notification outbox drain runs in the plan Durable Object's serialized
// queue, the same queue that every sync frame waits in. These tests drive the
// real PlanSyncObject drain against a node:sqlite Durable Object storage and
// the migration schema in D1.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  maximumNotificationAudienceMembers,
  maximumNotificationFanoutPairsPerDrain,
  type SharedPlanOutboxEvent,
  type SharedPlanOutboxRecipient,
} from "../src/lib/server/plan-notifications";
import { SQLiteD1Database } from "./sqlite-d1";

// PlanSyncObject extends the Workers runtime base class. Only its constructor
// contract (ctx, env) matters here.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env;}}",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
const { PlanSyncObject } = await import("../src/lib/server/plan-sync-object");

const planID = "11111111-1111-4111-8111-111111111111";

test("one drain is shorter than one operation's fan-out to a full plan", () => {
  // Sync frames wait behind a drain. If one drain could cover a whole
  // audience, one operation on a full plan would hold every frame for its
  // complete fan-out (2 to 4 D1 round trips for each recipient).
  assert.ok(maximumNotificationFanoutPairsPerDrain >= 1);
  assert.ok(maximumNotificationFanoutPairsPerDrain <= 10);
  assert.ok(
    maximumNotificationFanoutPairsPerDrain < maximumNotificationAudienceMembers,
  );
});

test("a drain stops at the pair limit, lets queued work run, and alarms finish the fan-out exactly once", async () => {
  const members = 7;
  const eventCount = 3;
  const pairs = members * eventCount;
  assert.ok(pairs > 2 * maximumNotificationFanoutPairsPerDrain);
  const plan = drainFixture(members, eventCount);

  // Work that arrives while the first drain is in its first D1 batch, as a
  // sync frame would. It records how far the fan-out got when it ran.
  let pairsWhenQueuedWorkRan: number | null = null;
  let queuedWork: Promise<void> | undefined;
  plan.d1.beforeNextBatch = () => {
    queuedWork = plan.object.operations.run(async () => {
      pairsWhenQueuedWorkRan = plan.fannedOutPairs();
    });
  };

  await plan.object.alarm();
  assert.equal(plan.fannedOutPairs(), maximumNotificationFanoutPairsPerDrain);
  // The rest is not lost: the drain asked for another run.
  assert.notEqual(plan.takeAlarm(), null);
  assert.equal(plan.pendingBatches(), 1);

  await queuedWork;
  // The queued work ran after one bounded drain, not after the whole fan-out.
  assert.equal(pairsWhenQueuedWorkRan, maximumNotificationFanoutPairsPerDrain);

  let drains = 1;
  while (plan.pendingBatches() > 0) {
    assert.ok(drains < pairs, "The drain does not make progress.");
    assert.equal(plan.takeAlarm(), null);
    await plan.object.alarm();
    drains += 1;
    assert.equal(
      plan.fannedOutPairs(),
      Math.min(pairs, drains * maximumNotificationFanoutPairsPerDrain),
    );
    if (plan.pendingBatches() > 0) assert.notEqual(plan.takeAlarm(), null);
  }
  assert.equal(
    drains,
    Math.ceil(pairs / maximumNotificationFanoutPairsPerDrain),
  );
  // Nothing remains, so no further run is scheduled.
  assert.equal(plan.takeAlarm(), null);
  assert.deepEqual(
    plan.d1.rows(
      `SELECT count(*) AS recipients,
              count(DISTINCT event_id || ':' || user_id) AS distinct_pairs,
              (SELECT count(*) FROM shared_plan_events) AS events
       FROM shared_plan_event_recipients`,
    ),
    [{ recipients: pairs, distinct_pairs: pairs, events: eventCount }],
  );
  // Every member except the actor has one device and gets one delivery for
  // each event.
  assert.equal(plan.queuedDeliveries(), (members - 1) * eventCount);
});

function drainFixture(members: number, eventCount: number) {
  const d1 = new SQLiteD1Database(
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
  for (let userID = 1; userID <= members; userID += 1) {
    d1.native
      .prepare(
        `INSERT INTO users (
           id, public_id, display_name, profile_revision, auth_version,
           created_at, updated_at, last_authenticated_at
         ) VALUES (?, ?, ?, 1, 1, 1, 1, 1)`,
      )
      .run(userID, userID.toString(16).padStart(32, "0"), `Member ${userID}`);
    d1.native
      .prepare(
        `INSERT INTO push_devices (
           user_id, installation_id, token, token_sha256, apns_environment,
           bundle_id, enabled, created_at, updated_at, last_registered_at
         ) VALUES (?, ?, ?, ?, 'sandbox',
                   'llc.mikunet.cominavi.debug', 1, 1, 1, 1)`,
      )
      .run(
        userID,
        `installation-${userID}`,
        userID.toString(16).padStart(64, "0"),
        (userID + 100).toString(16).padStart(64, "0"),
      );
  }
  d1.native.exec(
    `INSERT INTO shared_plans (
       id, comiket_no, name, owner_user_id, revision, created_at, updated_at
     ) VALUES ('${planID}', 109, 'Drain', 1, 1, 1, 1)`,
  );
  for (let userID = 1; userID <= members; userID += 1) {
    d1.native
      .prepare(
        `INSERT INTO shared_plan_members (
           plan_id, user_id, role, joined_at, updated_at
         ) VALUES (?, ?, ?, 1, 1)`,
      )
      .run(planID, userID, userID === 1 ? "owner" : "editor");
  }

  const storage = new DatabaseSync(":memory:");
  let alarm: number | null = null;
  let queued = 0;
  const ctx = {
    storage: {
      sql: {
        exec(query: string, ...params: unknown[]) {
          const rows = storage.prepare(query).all(...(params as never[]));
          return {
            toArray: () => rows,
            one: () => {
              if (rows.length !== 1) throw new Error("Expected one row.");
              return rows[0];
            },
          };
        },
      },
      transactionSync<T>(operation: () => T): T {
        storage.exec("BEGIN");
        try {
          const result = operation();
          storage.exec("COMMIT");
          return result;
        } catch (error) {
          storage.exec("ROLLBACK");
          throw error;
        }
      },
      getAlarm: async () => alarm,
      setAlarm: async (time: number) => {
        alarm = time;
      },
      deleteAll: async () => {},
    },
    getWebSockets: () => [],
    acceptWebSocket: () => undefined,
    waitUntil: () => undefined,
  };
  const env = {
    COMINAVI_DB: d1.binding,
    COMINAVI_PUSH_QUEUE: {
      sendBatch: async (messages: readonly unknown[]) => {
        queued += messages.length;
      },
    },
  };
  const object = new PlanSyncObject(ctx as never, env as never) as unknown as {
    alarm(): Promise<void>;
    operations: { run<T>(operation: () => Promise<T>): Promise<T> };
  };

  // The local outbox, as a committed frame with `eventCount` operations by
  // member 1 leaves it.
  const recipients: SharedPlanOutboxRecipient[] = Array.from(
    { length: members },
    (_, index) => ({ userID: index + 1, membershipNotificationEpoch: 1 }),
  );
  const events: SharedPlanOutboxEvent[] = Array.from(
    { length: eventCount },
    (_, index) => ({
      eventID: (index + 1).toString(16).padStart(64, "0"),
      planID,
      sourceKind: "operation",
      sourceID: (index + 101).toString(16).padStart(64, "0"),
      actorUserID: 1,
      eventType: "shared_plan.circle.memo.splice.v1",
      i18nKey: "shared_plan.circle.memo.splice",
      payloadVersion: 1,
      payloadJSON: `{"event":${index + 1},"v":1}`,
      membershipEpoch: 1,
      planNotificationEpoch: 1,
      createdAt: 100 + index,
    }),
  );
  storage
    .prepare(
      `INSERT INTO local_notification_audiences_v2 (
         audience_id, recipients_json, recipient_count, created_at
       ) VALUES ('audience', ?, ?, 1)`,
    )
    .run(JSON.stringify(recipients), recipients.length);
  storage
    .prepare(
      `INSERT INTO local_notification_event_batches_v3 (
         audience_id, chunk_index, events_json, event_count,
         event_cursor, recipient_cursor, created_at
       ) VALUES ('audience', 0, ?, ?, 0, 0, 1)`,
    )
    .run(JSON.stringify(events), events.length);

  return {
    d1,
    object,
    fannedOutPairs: () =>
      d1.rows("SELECT count(*) AS count FROM shared_plan_event_recipients")[0]
        ?.count as number,
    pendingBatches: () =>
      (
        storage
          .prepare(
            "SELECT count(*) AS count FROM local_notification_event_batches_v3",
          )
          .get() as { count: number }
      ).count,
    queuedDeliveries: () => queued,
    /** Returns the requested alarm time and clears it. */
    takeAlarm(): number | null {
      const requested = alarm;
      alarm = null;
      return requested;
    },
  };
}
