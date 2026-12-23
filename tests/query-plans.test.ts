// Query-plan checks against the migration schema. The tables named in
// `growingTables` get one or more rows for each Shared Plan operation or
// realtime update and have no retention, so a statement on a request path
// must never read one of them from end to end.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import type { CominaviIdentity } from "../src/lib/server/cominavi-auth";
import { registerPushDevice } from "../src/lib/server/push-devices";
import {
  createSharedPlan,
  setPlanMemberRevoked,
  updateSharedPlan,
} from "../src/lib/server/shared-plans";
import { SQLiteD1Database } from "./sqlite-d1";

const growingTables = [
  "shared_plan_events",
  "shared_plan_event_recipients",
  "shared_plan_notification_deliveries",
  "notification_deliveries",
];

test("archiving a plan reads no growing table from end to end", async () => {
  const { database, statements } = recordingDatabase();
  const owner = identity(1);
  const plan = await seedPlanWithOpenDeliveries(database, owner);
  statements.length = 0;

  const archived = await updateSharedPlan(
    database.binding,
    owner,
    plan.id,
    { requestID: "query-plan-archive", baseRevision: 1, archived: true },
    2_000_000,
  );
  assert.equal(archived.plan.status, "archived");
  // The statement under test ran and did its work: both members' open
  // deliveries of this plan, and nothing of the other plan.
  assert.deepEqual(deliveryStates(database), {
    "this-plan": ["suppressed", "suppressed", "delivered"],
    "other-plan": ["pending"],
  });
  assert.ok(
    statements.some((statement) =>
      /UPDATE\s+"?shared_plan_notification_deliveries/.test(statement),
    ),
  );
  assertNoFullScan(database, statements);
});

test("removing a member reads no growing table from end to end", async () => {
  const { database, statements } = recordingDatabase();
  const owner = identity(1);
  const plan = await seedPlanWithOpenDeliveries(database, owner);
  statements.length = 0;

  await setPlanMemberRevoked(
    database.binding,
    owner,
    plan.id,
    identity(2).subject,
    { requestID: "query-plan-remove", baseRevision: 1 },
    true,
    2_000_000,
  );
  // Only the removed member's open deliveries of this plan change.
  assert.deepEqual(deliveryStates(database), {
    "this-plan": ["pending", "suppressed", "delivered"],
    "other-plan": ["pending"],
  });
  assert.ok(
    statements.some((statement) =>
      /UPDATE\s+"?shared_plan_notification_deliveries/.test(statement),
    ),
  );
  assertNoFullScan(database, statements);
});

test("registering a push device reads no growing table from end to end", async () => {
  const { database, statements } = recordingDatabase();
  seedUsers(database);
  const registration = {
    token: "ab".repeat(32),
    apnsEnvironment: "production" as const,
    bundleID: "llc.mikunet.cominavi",
    enabled: true,
  };
  // The same token moves from user 1 to user 2, as after a new sign-in on
  // one phone. The second registration deletes the first device row.
  await registerPushDevice(
    database.binding,
    identity(1),
    "installation-1",
    registration,
    1_000_000,
  );
  statements.length = 0;
  await registerPushDevice(
    database.binding,
    identity(2),
    "installation-2",
    registration,
    1_001_000,
  );
  assert.deepEqual(database.rows("SELECT user_id FROM push_devices"), [
    { user_id: 2 },
  ]);
  assertNoFullScan(database, statements);
});

test("a deleted parent row finds its dependent rows through an index", () => {
  const { database } = recordingDatabase();
  // SQLite looks up the child rows of a deleted or re-keyed parent by the
  // child's foreign-key columns. Without an index that starts with them it
  // reads the whole child table, and EXPLAIN QUERY PLAN of the parent
  // statement does not show that. Device rows are deleted on request paths
  // (a token that moves to another account or installation).
  const parents = ["push_devices", "shared_plan_events"];
  const unindexed: string[] = [];
  const tables = database.rows(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  );
  for (const { name: table } of tables as Array<{ name: string }>) {
    const keys = database.rows(
      `SELECT "table" AS parent, "from" AS child_column, on_delete
       FROM pragma_foreign_key_list('${table}')`,
    ) as Array<{ parent: string; child_column: string; on_delete: string }>;
    for (const key of keys) {
      if (!parents.includes(key.parent)) continue;
      const leading = database.rows(
        `SELECT info.name AS column_name
         FROM pragma_index_list('${table}') AS list,
              pragma_index_info(list.name) AS info
         WHERE info.seqno = 0 AND list.partial = 0`,
      ) as Array<{ column_name: string }>;
      if (!leading.some((index) => index.column_name === key.child_column))
        unindexed.push(`${table}.${key.child_column} -> ${key.parent}`);
    }
  }
  assert.deepEqual(unindexed, []);

  for (const table of [
    "notification_deliveries",
    "shared_plan_notification_deliveries",
  ]) {
    const plan = database.rows(
      `EXPLAIN QUERY PLAN DELETE FROM ${table} WHERE device_id = ?`,
    ) as Array<{ detail: string }>;
    assert.ok(
      plan.every((step) => step.detail.startsWith("SEARCH ")),
      `${table}: ${plan.map((step) => step.detail).join(" | ")}`,
    );
  }
});

function recordingDatabase(): {
  database: SQLiteD1Database;
  statements: string[];
} {
  const database = new SQLiteD1Database(
    readdirSync("migrations")
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map((name) => readFileSync(`migrations/${name}`, "utf8"))
      .join("\n"),
  );
  const statements: string[] = [];
  const prepare = database.binding.prepare.bind(database.binding);
  database.binding.prepare = (query: string) => {
    statements.push(query);
    return prepare(query);
  };
  return { database, statements };
}

/**
 * Fails when the plan of a recorded statement reads a growing table without
 * an index search. `SCAN <table>` is SQLite's wording for a full read; a
 * read through an index is `SEARCH <table> USING ...`.
 */
function assertNoFullScan(
  database: SQLiteD1Database,
  statements: readonly string[],
): void {
  assert.ok(statements.length > 0);
  const scans: string[] = [];
  for (const statement of statements) {
    const plan = database.native
      .prepare(`EXPLAIN QUERY PLAN ${statement}`)
      .all() as Array<{ detail: string }>;
    for (const step of plan) {
      const scanned = /^SCAN (\S+)/.exec(step.detail)?.[1];
      if (scanned && growingTables.includes(scanned)) {
        scans.push(
          `${step.detail} <- ${statement.replace(/\s+/g, " ").slice(0, 120)}`,
        );
      }
    }
  }
  assert.deepEqual(scans, []);
}

function identity(userID: number): CominaviIdentity {
  return {
    subject: userID.toString(16).padStart(32, "0"),
    userID,
    authVersion: 1,
  };
}

function seedUsers(database: SQLiteD1Database): void {
  for (const userID of [1, 2]) {
    database.native
      .prepare(
        `INSERT INTO users (
           id, public_id, display_name, profile_revision, auth_version,
           created_at, updated_at, last_authenticated_at
         ) VALUES (?, ?, ?, 1, 1, 1, 1, 1)`,
      )
      .run(userID, identity(userID).subject, `User ${userID}`);
  }
}

/**
 * A plan with an owner (1) and an editor (2). Each has one device with one
 * open delivery of this plan; the editor also has a delivered one, and an
 * open delivery of another plan.
 */
async function seedPlanWithOpenDeliveries(
  database: SQLiteD1Database,
  owner: CominaviIdentity,
): Promise<{ id: string }> {
  seedUsers(database);
  const created = await createSharedPlan(
    database.binding,
    owner,
    { requestID: "query-plan-create", name: "Query plans", comiketNo: 109 },
    1_000_000,
  );
  const other = await createSharedPlan(
    database.binding,
    owner,
    { requestID: "query-plan-other", name: "Other", comiketNo: 109 },
    1_000_000,
  );
  const planID = created.plan.id;
  database.native.exec(`
    INSERT INTO shared_plan_members (
      plan_id, user_id, role, joined_at, updated_at
    ) VALUES ('${planID}', 2, 'editor', 1000, 1000),
             ('${other.plan.id}', 2, 'editor', 1000, 1000);
    INSERT INTO push_devices (
      id, user_id, installation_id, token, token_sha256, apns_environment,
      bundle_id, enabled, created_at, updated_at, last_registered_at
    ) VALUES
      (1, 1, 'installation-1', '${"a".repeat(64)}', '${"b".repeat(64)}',
       'production', 'llc.mikunet.cominavi', 1, 1, 1, 1),
      (2, 2, 'installation-2', '${"c".repeat(64)}', '${"d".repeat(64)}',
       'production', 'llc.mikunet.cominavi', 1, 1, 1, 1);
  `);
  const event = database.native.prepare(
    `INSERT INTO shared_plan_events (
       id, plan_id, actor_user_id, event_type, i18n_key, payload_version,
       payload_json, created_at
     ) VALUES (?, ?, NULL, 'shared_plan.test.v1', 'shared_plan.test', 1,
               '{}', 1000)`,
  );
  event.run("this-plan", planID);
  event.run("this-plan-done", planID);
  event.run("other-plan", other.plan.id);
  const delivery = database.native.prepare(
    `INSERT INTO shared_plan_notification_deliveries (
       event_id, user_id, device_id, urgency, status, available_at,
       created_at, updated_at
     ) VALUES (?, ?, ?, 'routine', ?, 1000, 1000, 1000)`,
  );
  delivery.run("this-plan", 1, 1, "pending");
  delivery.run("this-plan", 2, 2, "retry");
  delivery.run("this-plan-done", 2, 2, "delivered");
  delivery.run("other-plan", 2, 2, "pending");
  return { id: planID };
}

function deliveryStates(database: SQLiteD1Database): Record<string, string[]> {
  const rows = database.rows(
    `SELECT CASE WHEN event_id = 'other-plan' THEN 'other-plan'
                 ELSE 'this-plan' END AS plan, status
     FROM shared_plan_notification_deliveries ORDER BY id`,
  ) as Array<{ plan: string; status: string }>;
  const states: Record<string, string[]> = {};
  for (const row of rows) (states[row.plan] ??= []).push(row.status);
  return states;
}
