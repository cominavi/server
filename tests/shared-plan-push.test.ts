import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";

import { processPushQueueMessage } from "../src/lib/server/apns";
import {
  coalescePurchaseEdits,
  fanoutSharedPlanOutboxEvent,
  pushWindows,
  type SharedPlanOutboxEvent,
} from "../src/lib/server/plan-notifications";
import {
  enqueuePendingPushDeliveries,
  type PushQueueMessage,
} from "../src/lib/server/push-queue";
import {
  circleUpdatePushText,
  pushLocale,
  pushLocales,
} from "../src/lib/server/push-text";
import { SQLiteD1Database } from "./sqlite-d1";

const planID = "11111111-1111-4111-8111-111111111111";
const needID = "22222222-2222-4222-8222-222222222222";
const wcID = 9001;
const me = { id: 1, publicID: "1".repeat(32) };
const ren = { id: 2, publicID: "2".repeat(32) };
const sora = { id: 3, publicID: "3".repeat(32) };
const start = 1_000_000;
const fixturePath = "tests/fixtures/shared-plan-push-alerts.json";

type Edit = { type: string; payload: Record<string, unknown> };

const edits: Record<string, Edit> = {
  "circle added": operation("circle.presence", { state: "active" }),
  "circle removed": operation("circle.presence", { state: "removed" }),
  "circle chosen": operation("circle.resolve_parent", { state: "active" }),
  "circle memo": operation("circle.memo.splice", { index: 0, deleteCount: 0 }),
  "circle status": operation("circle.communication.set", {
    key: "so1.abc",
    value: true,
  }),
  "purchase added": operation("need.create", {
    needID,
    requesterUserID: ren.publicID,
    wantedQuantity: 1,
    itemName: "アクスタ",
    unitPrice: null,
  }),
  "purchase added without a name": operation("need.create", {
    needID,
    requesterUserID: ren.publicID,
    wantedQuantity: 1,
  }),
  "purchase removed": operation("need.delete", { needID }),
  "purchase chosen": operation("need.resolve_parent", {
    needID,
    state: "active",
  }),
  "wanted quantity": operation("need.wanted_quantity", {
    needID,
    wantedQuantity: 3,
  }),
  "buyer is the recipient": allocation(me.publicID, 2),
  "buyer is the actor": allocation(ren.publicID, 2),
  "buyer is someone else": allocation(sora.publicID, 2),
  "buyer is unknown": allocation("f".repeat(32), 2),
  "recipient no longer buys": allocation(me.publicID, 0),
  "actor no longer buys": allocation(ren.publicID, 0),
  "someone else no longer buys": allocation(sora.publicID, 0),
  bought: operation("need.fulfilled_quantity", {
    needID,
    fulfilledQuantity: 2,
  }),
  "not bought": operation("need.fulfilled_quantity", {
    needID,
    fulfilledQuantity: 0,
  }),
  conflict: { type: "shared_plan.conflict.v1", payload: {} },
};

test("every event type is a readable alert in every app language", async () => {
  const alerts: Record<string, Record<string, unknown>> = {};
  for (const locale of pushLocales) {
    alerts[locale] = {};
    for (const [name, edit] of Object.entries(edits)) {
      const plan = setup({ locale });
      await plan.seedItem();
      const { push } = await plan.single(edit);
      assert.equal("loc-key" in push.aps.alert, false);
      assert.equal(push.aps.alert.title, "冬コミ C109");
      assert.equal(push.aps.alert.subtitle, "さくら工房");
      assert.doesNotMatch(
        push.aps.alert.body,
        /shared_plan|[{}]|undefined|NaN|null/,
      );
      alerts[locale][name] = push.aps.alert;
    }
  }
  if (process.env.UPDATE_PUSH_FIXTURE)
    writeFileSync(fixturePath, `${JSON.stringify(alerts, null, 2)}\n`);
  assert.deepEqual(alerts, JSON.parse(readFileSync(fixturePath, "utf8")));
  assert.deepEqual(alerts.ja?.["buyer is unknown"], {
    title: "冬コミ C109",
    subtitle: "さくら工房",
    body: "Renさんが「新刊セット」の担当を変更しました",
  });
});

test("the fixture covers every operation type of the plan document", () => {
  const source = readFileSync("src/lib/server/plan-document.ts", "utf8");
  const union = source.slice(
    source.indexOf("export type PlanOperationType"),
    source.indexOf("export interface PlanActorAuthority"),
  );
  const types = Array.from(
    union.matchAll(/"(shared_plan\.[^"]+)"/g),
    (m) => m[1],
  );
  assert.equal(types.length, 10);
  const covered = new Set(Object.values(edits).map((edit) => edit.type));
  assert.deepEqual(
    types.filter((type) => !covered.has(type!)),
    [],
  );
});

test("the language is the app's, and Japanese only when there is none", () => {
  const expected: Record<string, string> = {
    ja: "ja",
    ja_JP: "ja",
    en: "en",
    en_JP: "en",
    "en_US@rg=jpzzzz": "en",
    "en-GB": "en",
    ko_KR: "ko",
    "zh-Hans": "zh-Hans",
    "zh-Hans_JP": "zh-Hans",
    "zh-Hans_HK": "zh-Hans",
    zh_CN: "zh-Hans",
    "zh-Hant": "zh-Hant",
    "zh-Hant_JP": "zh-Hant",
    zh_TW: "zh-Hant",
    zh_HK: "zh-Hant",
    fr_FR: "ja",
    "": "ja",
  };
  for (const [identifier, locale] of Object.entries(expected))
    assert.equal(pushLocale(identifier), locale, identifier);
  assert.equal(pushLocale(null), "ja");
});

test("a routine change is silent and waits for the plan to be quiet", async () => {
  const plan = setup();
  await plan.seedItem();
  await plan.edit(edits["wanted quantity"]!, { at: start });
  assert.equal(plan.queued[0]?.delaySeconds, pushWindows.routine.quiet + 1);
  assert.equal(await plan.deliver(0, start + 10), undefined);
  const sent = await plan.deliver(0, start + pushWindows.routine.quiet);
  assert.equal(sent?.push.aps["interruption-level"], "passive");
  assert.equal("sound" in sent!.push.aps, false);
  assert.equal(sent?.headers.get("apns-priority"), "5");
  assert.equal(sent?.headers.get("apns-collapse-id"), `shared-plan:${planID}`);
  assert.equal(sent?.push.aps["thread-id"], `shared-plan-${planID}`);
});

test("routine changes to one plan become one summary", async () => {
  const plan = setup();
  await plan.seedItem();
  await plan.edit(edits["wanted quantity"]!, { at: start });
  await plan.edit(edits["bought"]!, { at: start + 30 });
  await plan.edit(edits["circle memo"]!, { at: start + 50 });
  // The first two messages arrive while newer changes still wait.
  assert.equal(await plan.deliver(0, start + 61), undefined);
  assert.equal(await plan.deliver(1, start + 91), undefined);
  const sent = await plan.deliver(2, start + 111);
  assert.deepEqual(sent?.push.aps.alert, {
    title: "冬コミ C109",
    body: "Renさんによる3件の変更",
  });
  assert.equal(await plan.deliver(0, start + 120), undefined);
  assert.deepEqual(plan.statuses(), ["delivered", "delivered", "delivered"]);
});

test("a summary of several people names nobody", async () => {
  const plan = setup();
  await plan.seedItem();
  await plan.edit(edits["wanted quantity"]!, { at: start });
  await plan.edit(edits["bought"]!, { at: start, by: sora });
  await plan.edit(edits["circle memo"]!, { at: start });
  const sent = await plan.deliver(2, start + 61);
  assert.equal(sent?.push.aps.alert.body, "3件の変更");
});

test("steady editing cannot hold an alert back for more than the maximum", async () => {
  const plan = setup();
  await plan.seedItem();
  const { maximum } = pushWindows.routine;
  for (let at = 0; at <= maximum; at += 30)
    await plan.edit(
      operation("need.wanted_quantity", { needID, wantedQuantity: 1 + at }),
      { at: start + at },
    );
  assert.equal(await plan.deliver(0, start + maximum - 1), undefined);
  const sent = await plan.deliver(1, start + maximum);
  assert.equal(sent?.push.aps.alert.body, "Renさんによる11件の変更");
});

test("the requester gets an alert naming the member who added their purchase", async () => {
  const plan = setup({ locale: "en" });
  const { push } = await plan.single(
    operation("need.create", {
      needID,
      requesterUserID: me.publicID,
      wantedQuantity: 1,
      itemName: "Book",
      unitPrice: 500,
    }),
  );
  assert.equal(push.aps.alert.body, "Ren added “Book”");
  assert.deepEqual(
    plan.database.rows(
      "SELECT user_id FROM shared_plan_event_recipients ORDER BY user_id",
    ),
    [{ user_id: me.id }, { user_id: ren.id }, { user_id: sora.id }],
  );
});

test("a new circle with its purchase reads as one change, as in the inbox", async () => {
  const plan = setup();
  await plan.edit(edits["circle added"]!, { at: start });
  await plan.edit(edits["purchase added"]!, { at: start });
  const sent = await plan.deliver(1, start + 61);
  assert.deepEqual(sent?.push.aps.alert, {
    title: "冬コミ C109",
    subtitle: "さくら工房",
    body: "Renさんがサークルと購入物を追加しました",
  });
});

test("the published catalog names a circle that the seed lacks", async () => {
  const plan = setup();
  plan.database.native.exec(`
    DELETE FROM circles;
    PRAGMA foreign_keys = OFF;
    INSERT INTO catalog_events (
      comiket_no, name, active_version_id, created_at, updated_at
    ) VALUES (109, 'C109', 'current', 1, 1);
    INSERT INTO catalog_circles (
      version_id, comiket_no, wc_id, day, name, kana, pen_name, book_name,
      description
    ) VALUES ('old', 109, ${wcID}, 1, '旧名', '', '', '', ''),
             ('current', 109, ${wcID}, 1, 'すみれ堂', '', '', '', '');
  `);
  const { push } = await plan.single(edits["circle added"]!);
  assert.equal(push.aps.alert.subtitle, "すみれ堂");
});

test("becoming a buyer rings, apart from the routine changes around it", async () => {
  const plan = setup();
  await plan.seedItem();
  await plan.edit(edits["wanted quantity"]!, { at: start });
  await plan.edit(edits["buyer is the recipient"]!, { at: start });
  const sent = await plan.deliver(1, start + pushWindows.personal.quiet);
  assert.equal(
    sent?.push.aps.alert.body,
    "Renさんがあなたに「新刊セット」2点を割り当てました",
  );
  assert.equal(sent?.push.aps["interruption-level"], "active");
  assert.equal(sent?.push.aps.sound, "default");
  assert.equal(sent?.headers.get("apns-priority"), "10");
  assert.equal(sent?.headers.get("apns-collapse-id"), null);
  assert.deepEqual(plan.statuses(), ["pending", "delivered"]);
});

test("several assignments ring once", async () => {
  const plan = setup();
  await plan.seedItem();
  for (let count = 1; count <= 3; count += 1)
    await plan.edit(allocation(me.publicID, count), { at: start + count });
  const sent = await plan.deliver(2, start + 18);
  assert.equal(
    sent?.push.aps.alert.body,
    "Renさんが3件の購入をあなたに割り当てました",
  );
});

test("a correction keeps both inbox events and sends one update to the requester", async () => {
  const plan = setup({ locale: "en" });
  await plan.seedItem();
  const revised = operation("need.create", {
    needID,
    requesterUserID: me.publicID,
    wantedQuantity: 1,
    itemName: "Revised Book",
    unitPrice: 1_200,
  });
  await plan.edit([edits["purchase removed"]!, revised], { at: start });
  assert.deepEqual(
    plan.database.rows(`
      SELECT event.event_type, event.actor_user_id,
             json_extract(event.payload_json, '$.payload.requesterUserID') AS requester
      FROM shared_plan_events AS event
      JOIN shared_plan_event_recipients AS recipient ON recipient.event_id = event.id
      WHERE recipient.user_id = ${me.id} AND event.created_at = ${start}
      ORDER BY event.event_type`),
    [
      {
        event_type: revised.type,
        actor_user_id: ren.id,
        requester: me.publicID,
      },
      {
        event_type: "shared_plan.need.delete.v1",
        actor_user_id: ren.id,
        requester: null,
      },
    ],
  );
  assert.equal(plan.queued.length, 1);
  assert.equal(
    await plan.deliver(0, start + pushWindows.personal.quiet),
    undefined,
  );
  const sent = await plan.deliver(0, start + pushWindows.routine.quiet);
  assert.equal(sent?.push.aps.alert.body, "Ren updated “Revised Book”");
  assert.deepEqual(plan.statuses(), ["delivered"]);
});

test("adding a different purchase in the same frame preserves the removal alert", async () => {
  const plan = setup({ locale: "en" });
  await plan.seedItem();
  const other = operation("need.create", {
    needID: "33333333-3333-4333-8333-333333333333",
    requesterUserID: me.publicID,
    wantedQuantity: 1,
    itemName: "Book",
    unitPrice: 500,
  });
  await plan.edit([edits["purchase removed"]!, other], { at: start });
  const removal = await plan.deliver(0, start + pushWindows.personal.quiet);
  assert.equal(removal?.push.aps.alert.body, "Ren removed your “新刊セット”");
  const addition = await plan.deliver(1, start + pushWindows.routine.quiet);
  assert.equal(addition?.push.aps.alert.body, "Ren added “Book”");
});

test("only the removal of the recipient's own item rings", async () => {
  for (const [requester, level, body] of [
    [me, "active", "Renさんがあなたの「新刊セット」を削除しました"],
    [sora, "passive", "Renさんが「新刊セット」を削除しました"],
  ] as const) {
    const plan = setup();
    await plan.seedItem(requester.publicID);
    const { push } = await plan.single(edits["purchase removed"]!);
    assert.equal(push.aps["interruption-level"], level);
    assert.equal(push.aps.alert.body, body);
  }
});

test("a conflict rings at once, and several at once ring once", async () => {
  const plan = setup();
  await plan.edit(edits["conflict"]!, { at: start });
  assert.equal(plan.queued[0]?.delaySeconds, undefined);
  await plan.edit(edits["conflict"]!, { at: start });
  const sent = await plan.deliver(0, start);
  assert.equal(
    sent?.push.aps.alert.body,
    "このプランの変更2件に確認が必要です",
  );
  assert.equal(sent?.push.aps["interruption-level"], "active");
  assert.equal(await plan.deliver(1, start), undefined);
});

test("the person who made a change gets no alert", async () => {
  const plan = setup();
  await plan.seedItem();
  for (const edit of Object.values(edits))
    await plan.edit(edit, { at: start, by: me });
  assert.deepEqual(plan.queued, []);
  assert.deepEqual(plan.statuses(), []);
});

test("a failed summary retries as a whole", async () => {
  const plan = setup();
  await plan.seedItem();
  await plan.edit(edits["wanted quantity"]!, { at: start });
  await plan.edit(edits["bought"]!, { at: start });
  assert.equal(await plan.deliver(0, start + 61, 500), "retried");
  assert.deepEqual(plan.statuses(), ["retry", "retry"]);
  const sent = await plan.deliver(0, start + 61 + 30);
  assert.equal(sent?.push.aps.alert.body, "Renさんによる2件の変更");
  assert.deepEqual(plan.statuses(), ["delivered", "delivered"]);
});

test("the scheduled scan recovers a summary whose messages were lost", async () => {
  const plan = setup();
  await plan.seedItem();
  await plan.edit(edits["wanted quantity"]!, { at: start });
  await plan.edit(edits["bought"]!, { at: start + 5 });
  plan.queued.length = 0;
  await enqueuePendingPushDeliveries(
    plan.database.binding,
    plan.queue,
    (start + 70) * 1_000,
  );
  assert.equal(plan.queued.length, 2);
  const sent = await plan.deliver(0, start + 70);
  assert.equal(sent?.push.aps.alert.body, "Renさんによる2件の変更");
});

test("favorite circle updates use the app language too", () => {
  const titles = pushLocales.map(
    (locale) =>
      circleUpdatePushText(locale, {
        updateKind: "inventory_sold_out",
        circleName: "さくら工房",
        authorHandle: "sakura",
        postText: "",
      }).title,
  );
  assert.deepEqual(titles, [
    "さくら工房 は完売しました",
    "さくら工房 sold out",
    "さくら工房 서클이 완판되었습니다",
    "さくら工房 已售罄",
    "さくら工房 已售罄",
  ]);
  assert.deepEqual(
    circleUpdatePushText("en", {
      updateKind: "something_new",
      circleName: "",
      authorHandle: "sakura",
      postText: "  新刊\nあります ",
    }),
    { title: "New update from @sakura", body: "新刊 あります" },
  );
});

// --- harness ----------------------------------------------------------------

interface Push {
  aps: {
    alert: { title: string; subtitle?: string; body: string };
    sound?: string;
    "thread-id": string;
    "interruption-level": string;
  };
}

function operation(type: string, payload: Record<string, unknown>): Edit {
  return {
    type: `shared_plan.${type}.v1`,
    payload: { v: 1, wcID, ...payload },
  };
}

function allocation(buyerUserID: string, quantity: number): Edit {
  return operation("need.buyer_allocation", { needID, buyerUserID, quantity });
}

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const apnsKey = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

function setup(options: { locale?: string | null } = {}) {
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
  const members = [
    [me, "Mika"],
    [ren, "Ren"],
    [sora, "Sora"],
  ] as const;
  for (const [user, name] of members)
    database.native
      .prepare(
        `INSERT INTO users (
           id, public_id, display_name, profile_revision, auth_version,
           created_at, updated_at, last_authenticated_at
         ) VALUES (?, ?, ?, 1, 1, 1, 1, 1)`,
      )
      .run(user.id, user.publicID, name);
  database.native.exec(`
    INSERT INTO circles (comiket_no, wc_id, circle_name, created_at, updated_at)
      VALUES (109, ${wcID}, 'さくら工房', 1, 1);
    INSERT INTO shared_plans (
      id, comiket_no, name, owner_user_id, revision, created_at, updated_at
    ) VALUES ('${planID}', 109, '冬コミ C109', 1, 1, 1, 1);
    INSERT INTO shared_plan_members (plan_id, user_id, role, joined_at, updated_at)
      VALUES ('${planID}', 1, 'owner', 1, 1), ('${planID}', 2, 'editor', 1, 1),
             ('${planID}', 3, 'editor', 1, 1);
  `);
  database.native
    .prepare(
      `INSERT INTO push_devices (
         id, user_id, installation_id, token, token_sha256, apns_environment,
         bundle_id, locale, enabled, created_at, updated_at, last_registered_at
       ) VALUES (1, 1, 'installation-1', ?, ?, 'sandbox',
                 'llc.mikunet.cominavi.debug', ?, 1, 1, 1, 1)`,
    )
    .run("a".repeat(64), "b".repeat(64), options.locale ?? "ja_JP");

  const queued: Array<{ id: number; delaySeconds?: number }> = [];
  const queue = {
    sendBatch: async (messages: MessageSendRequest<PushQueueMessage>[]) => {
      for (const { body, delaySeconds } of messages)
        if (body.kind === "shared-plan")
          queued.push({
            id: body.sharedPlanDeliveryID,
            ...(delaySeconds === undefined ? {} : { delaySeconds }),
          });
    },
  } as unknown as Queue<PushQueueMessage>;
  let sequence = 0;

  async function edit(
    changes: Edit | Edit[],
    { at, by = ren }: { at: number; by?: typeof me },
  ): Promise<void> {
    const events: SharedPlanOutboxEvent[] = [];
    for (const { type, payload } of Array.isArray(changes)
      ? changes
      : [changes]) {
      sequence += 1;
      const isConflict = type === "shared_plan.conflict.v1";
      events.push({
        eventID: sequence.toString(16).padStart(64, "0"),
        planID,
        sourceKind: isConflict ? "conflict" : "operation",
        sourceID: `source-${sequence}`,
        actorUserID: by.id,
        eventType: type,
        i18nKey: type.replace(/\.v1$/, ""),
        payloadVersion: 1,
        payloadJSON: JSON.stringify(
          isConflict
            ? { v: 1, planID, path: ["circles", String(wcID), "memo"] }
            : { v: 1, planID, actorUserID: by.publicID, payload },
        ),
        membershipEpoch: 1,
        planNotificationEpoch: 1,
        createdAt: at,
      });
    }
    coalescePurchaseEdits(events);
    for (const event of events)
      for (const recipient of [me, ren, sora])
        await fanoutSharedPlanOutboxEvent(
          database.binding,
          queue,
          event,
          { userID: recipient.id, membershipNotificationEpoch: 1 },
          at * 1_000,
        );
  }

  async function deliver(
    index: number,
    at: number,
  ): Promise<{ push: Push; headers: Headers } | undefined>;
  async function deliver(
    index: number,
    at: number,
    status: 500,
  ): Promise<"retried">;
  async function deliver(index: number, at: number, status = 200) {
    let sent: { push: Push; headers: Headers } | undefined;
    let retried = false;
    await processPushQueueMessage(
      {
        body: { kind: "shared-plan", sharedPlanDeliveryID: queued[index]!.id },
        ack: () => undefined,
        retry: () => {
          retried = true;
        },
      } as unknown as Message<PushQueueMessage>,
      {
        COMINAVI_DB: database.binding,
        COMINAVI_APNS_KEY_ID: "KEYID",
        COMINAVI_APNS_TEAM_ID: "TEAMID",
        COMINAVI_APNS_PRIVATE_KEY: apnsKey,
      },
      async (input) => {
        const request = input as Request;
        assert.equal(sent, undefined);
        sent = { push: await request.json(), headers: request.headers };
        return new Response(null, { status });
      },
      at * 1_000,
    );
    return retried ? ("retried" as const) : sent;
  }

  return {
    database,
    queue,
    queued,
    edit,
    deliver,
    /** An item that the recipient's own edit, or Sora's, added earlier. */
    async seedItem(requesterUserID = me.publicID) {
      await edit(
        operation("need.create", {
          needID,
          requesterUserID,
          wantedQuantity: 1,
          itemName: "新刊セット",
          unitPrice: 1_000,
        }),
        { at: start - 1_000, by: me },
      );
    },
    async single(change: Edit) {
      await edit(change, { at: start });
      const sent = await deliver(0, start + pushWindows.routine.quiet);
      assert.ok(sent, `${change.type} sent nothing`);
      return sent;
    },
    statuses: () =>
      database
        .rows(
          "SELECT status FROM shared_plan_notification_deliveries ORDER BY id",
        )
        .map((row) => row.status),
  };
}
