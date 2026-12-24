import type { PushQueueMessage } from "./push-queue";
import { and, asc, eq, inArray, isNull, lte, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { createDatabase } from "../db/client";
import { runDrizzleBatch } from "../db/batch";
import {
  catalogCircles,
  catalogEvents,
  circleUpdateEvents,
  circleUpdateTargets,
  circles,
  notificationDeliveries,
  pushDevices,
  sharedPlanEvents,
  sharedPlanMembers,
  sharedPlanNotificationDeliveries,
  sharedPlans,
  socialPosts,
  userFavorites,
  users,
} from "../db/schema";
import { pushWindows } from "./plan-notifications";
import {
  circleUpdatePushText,
  pushLocale,
  sharedPlanPushText,
  type SharedPlanPushAlert,
  type SharedPlanPushEvent,
} from "./push-text";

interface APNsBindings {
  COMINAVI_DB: D1Database;
  COMINAVI_APNS_KEY_ID: string;
  COMINAVI_APNS_TEAM_ID: string;
  COMINAVI_APNS_PRIVATE_KEY: string;
}

interface DeliveryRow {
  id: number;
  attempt_count: number;
  token: string;
  apns_environment: "sandbox" | "production";
  bundle_id: string;
  state_kind: string;
  state_value: string;
  update_kind: string;
  comiket_no: number;
  wc_id: number;
  circle_name: string;
  author_handle: string;
  text: string;
  locale: string | null;
  subscribed: number;
}

interface SharedPlanDeliveryRow {
  token: string;
  apns_environment: "sandbox" | "production";
  bundle_id: string;
  event_id: string;
  plan_id: string;
  plan_name: string;
  event_type: string;
  payload_version: number;
  collapse_key: string | null;
  locale: string | null;
  recipient_public_id: string;
}

let cachedProviderToken:
  { key: string; token: string; issuedAt: number } | undefined;

export async function processPushQueueMessage(
  message: Message<PushQueueMessage>,
  bindings: APNsBindings,
  fetcher: typeof fetch = fetch,
  nowMilliseconds = Date.now(),
  beforeFinalAuthorityCheck?: () => void | Promise<void>,
): Promise<void> {
  if (message.body?.kind === "shared-plan") {
    await processSharedPlanPush(
      message,
      bindings,
      fetcher,
      nowMilliseconds,
      beforeFinalAuthorityCheck,
    );
    return;
  }
  const candidateDeliveryID =
    message.body && "deliveryID" in message.body
      ? message.body.deliveryID
      : undefined;
  if (
    typeof candidateDeliveryID !== "number" ||
    !Number.isSafeInteger(candidateDeliveryID) ||
    candidateDeliveryID <= 0
  ) {
    message.ack();
    return;
  }
  const deliveryID = candidateDeliveryID;
  const now = Math.floor(nowMilliseconds / 1_000);
  const db = createDatabase(bindings.COMINAVI_DB);
  const claimed = await db
    .update(notificationDeliveries)
    .set({
      status: "processing",
      attemptCount: sql`${notificationDeliveries.attemptCount} + 1`,
      leaseExpiresAt: now + 120,
      updatedAt: now,
    })
    .where(
      and(
        eq(notificationDeliveries.id, deliveryID),
        inArray(notificationDeliveries.status, ["pending", "retry"]),
        lte(notificationDeliveries.availableAt, now),
      ),
    )
    .returning({ id: notificationDeliveries.id })
    .get();
  if (!claimed) {
    message.ack();
    return;
  }

  const delivery = await loadDelivery(bindings.COMINAVI_DB, deliveryID);
  if (!delivery || delivery.subscribed !== 1) {
    await finishDelivery(
      bindings.COMINAVI_DB,
      deliveryID,
      "suppressed",
      now,
      "favorite_disabled",
    );
    message.ack();
    return;
  }

  try {
    const token = await providerToken(bindings, now);
    const request = makeAPNsRequest(delivery, token);
    await beforeFinalAuthorityCheck?.();
    const stillAuthorized = await db
      .select({ authorized: notificationDeliveries.id })
      .from(notificationDeliveries)
      .innerJoin(
        pushDevices,
        eq(pushDevices.id, notificationDeliveries.deviceID),
      )
      .innerJoin(users, eq(users.id, notificationDeliveries.userID))
      .where(
        and(
          eq(notificationDeliveries.id, deliveryID),
          eq(notificationDeliveries.status, "processing"),
          eq(pushDevices.enabled, 1),
          isNull(users.deletionPendingAt),
        ),
      )
      .get();
    if (!stillAuthorized) {
      await finishDelivery(
        bindings.COMINAVI_DB,
        deliveryID,
        "suppressed",
        now,
        "account_disabled",
      );
      message.ack();
      return;
    }
    const response = await fetcher(request);
    const apnsID = response.headers.get("apns-id");
    if (response.ok) {
      await db
        .update(notificationDeliveries)
        .set({
          status: "delivered",
          deliveredAt: now,
          apnsID,
          leaseExpiresAt: null,
          lastError: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(notificationDeliveries.id, deliveryID),
            eq(notificationDeliveries.status, "processing"),
          ),
        )
        .run();
      message.ack();
      return;
    }

    const reason = await apnsReason(response);
    if (
      response.status === 410 ||
      reason === "BadDeviceToken" ||
      reason === "DeviceTokenNotForTopic" ||
      reason === "Unregistered"
    ) {
      await runDrizzleBatch(bindings.COMINAVI_DB, [
        sql`
          UPDATE ${pushDevices}
           SET enabled = 0, invalidated_at = ${now}, updated_at = ${now}
           WHERE id = (
             SELECT device_id FROM ${notificationDeliveries}
             WHERE id = ${deliveryID}
           )`,
        sql`
          UPDATE ${notificationDeliveries}
          SET status = 'dead', apns_id = ${apnsID}, last_error = ${reason},
              lease_expires_at = NULL, updated_at = ${now}
          WHERE id = ${deliveryID}`,
      ]);
      message.ack();
      return;
    }

    if (response.status >= 500 || response.status === 429) {
      await retryDelivery(message, bindings.COMINAVI_DB, delivery, reason, now);
      return;
    }
    await finishDelivery(bindings.COMINAVI_DB, deliveryID, "dead", now, reason);
    message.ack();
  } catch (error) {
    await retryDelivery(
      message,
      bindings.COMINAVI_DB,
      delivery,
      error instanceof Error ? error.message : "push_transport_error",
      now,
    );
  }
}

/**
 * Sends one alert for all open changes of one plan, device and importance.
 * Every change has its own delivery and queue message. The message that finds
 * the plan quiet claims the whole group; the others find nothing to do.
 */
async function processSharedPlanPush(
  message: Message<PushQueueMessage>,
  bindings: APNsBindings,
  fetcher: typeof fetch,
  nowMilliseconds: number,
  beforeFinalAuthorityCheck?: () => void | Promise<void>,
): Promise<void> {
  if (message.body?.kind !== "shared-plan") return;
  const deliveryID = message.body.sharedPlanDeliveryID;
  if (!Number.isSafeInteger(deliveryID) || deliveryID < 1) {
    message.ack();
    return;
  }
  const now = Math.floor(nowMilliseconds / 1_000);
  const database = bindings.COMINAVI_DB;
  const db = createDatabase(database);
  const group = await loadOpenSharedPlanGroup(database, deliveryID, now);
  if (!group) {
    message.ack();
    return;
  }
  const { maximum } = pushWindows[group.importance];
  if (now < group.quietAt && now < group.firstCreatedAt + maximum) {
    // Newer changes wait too. Their messages, or the scheduled scan, send all.
    message.ack();
    return;
  }
  const claimed = await claimSharedPlanGroup(database, group, now);
  const leader = claimed.at(-1);
  if (!leader) {
    message.ack();
    return;
  }
  const ids = claimed.map((row) => row.id);
  const attempts = Math.max(...claimed.map((row) => row.attemptCount));
  const delivery = await loadSharedPlanDelivery(database, leader.id);
  if (!delivery) {
    await finishSharedPlanDeliveries(
      database,
      ids,
      "suppressed",
      now,
      "plan_authority_changed",
    );
    message.ack();
    return;
  }
  try {
    const alert = await loadSharedPlanAlert(
      database,
      delivery,
      group.importance,
      ids,
    );
    const token = await providerToken(bindings, now);
    const request = makeSharedPlanAPNsRequest(delivery, alert, token);
    await beforeFinalAuthorityCheck?.();
    const authorized = await db
      .select({ authorized: sharedPlanNotificationDeliveries.id })
      .from(sharedPlanNotificationDeliveries)
      .innerJoin(
        sharedPlanEvents,
        eq(sharedPlanEvents.id, sharedPlanNotificationDeliveries.eventID),
      )
      .innerJoin(sharedPlans, eq(sharedPlans.id, sharedPlanEvents.planID))
      .innerJoin(
        sharedPlanMembers,
        and(
          eq(sharedPlanMembers.planID, sharedPlans.id),
          eq(sharedPlanMembers.userID, sharedPlanNotificationDeliveries.userID),
        ),
      )
      .innerJoin(
        pushDevices,
        eq(pushDevices.id, sharedPlanNotificationDeliveries.deviceID),
      )
      .innerJoin(users, eq(users.id, sharedPlanNotificationDeliveries.userID))
      .where(
        and(
          eq(sharedPlanNotificationDeliveries.id, leader.id),
          eq(sharedPlanNotificationDeliveries.status, "processing"),
          isNull(sharedPlanMembers.revokedAt),
          isNull(sharedPlans.archivedAt),
          eq(
            sharedPlanNotificationDeliveries.planNotificationEpoch,
            sharedPlans.notificationEpoch,
          ),
          eq(
            sharedPlanNotificationDeliveries.planNotificationEpoch,
            sharedPlanEvents.planNotificationEpoch,
          ),
          eq(
            sharedPlanNotificationDeliveries.membershipNotificationEpoch,
            sharedPlanMembers.notificationEpoch,
          ),
          eq(pushDevices.enabled, 1),
          isNull(users.deletionPendingAt),
        ),
      )
      .get();
    if (!authorized) {
      await finishSharedPlanDeliveries(
        database,
        ids,
        "suppressed",
        now,
        "plan_authority_changed",
      );
      message.ack();
      return;
    }
    const response = await fetcher(request);
    const apnsID = response.headers.get("apns-id");
    if (response.ok) {
      await db
        .update(sharedPlanNotificationDeliveries)
        .set({
          status: "delivered",
          deliveredAt: now,
          apnsID,
          leaseExpiresAt: null,
          lastError: null,
          updatedAt: now,
        })
        .where(
          and(
            inDeliveries(ids),
            eq(sharedPlanNotificationDeliveries.status, "processing"),
          ),
        )
        .run();
      message.ack();
      return;
    }
    const reason = await apnsReason(response);
    if (
      response.status === 410 ||
      reason === "BadDeviceToken" ||
      reason === "DeviceTokenNotForTopic" ||
      reason === "Unregistered"
    ) {
      await runDrizzleBatch(database, [
        sql`
          UPDATE ${pushDevices}
           SET enabled = 0, invalidated_at = ${now}, updated_at = ${now}
           WHERE id = (
             SELECT device_id FROM ${sharedPlanNotificationDeliveries}
             WHERE id = ${leader.id}
           )`,
        sql`
          UPDATE ${sharedPlanNotificationDeliveries}
          SET status = 'dead', apns_id = ${apnsID}, last_error = ${reason},
              lease_expires_at = NULL, updated_at = ${now}
          WHERE ${inDeliveries(ids)}`,
      ]);
      message.ack();
      return;
    }
    if (response.status >= 500 || response.status === 429) {
      await retrySharedPlanDeliveries(
        message,
        database,
        ids,
        attempts,
        reason,
        now,
      );
      return;
    }
    await finishSharedPlanDeliveries(database, ids, "dead", now, reason);
    message.ack();
  } catch (error) {
    await retrySharedPlanDeliveries(
      message,
      database,
      ids,
      attempts,
      error instanceof Error ? error.message : "push_transport_error",
      now,
    );
  }
}

interface SharedPlanGroup {
  deviceID: number;
  userID: number;
  planID: string;
  urgency: "routine" | "conflict";
  personal: number;
  planNotificationEpoch: number;
  membershipNotificationEpoch: number;
  importance: SharedPlanPushAlert["importance"];
  firstCreatedAt: number;
  /** When the newest change has waited long enough. */
  quietAt: number;
}

async function loadOpenSharedPlanGroup(
  database: D1Database,
  deliveryID: number,
  now: number,
): Promise<SharedPlanGroup | null> {
  const db = createDatabase(database);
  const row = await db
    .select({
      deviceID: sharedPlanNotificationDeliveries.deviceID,
      userID: sharedPlanNotificationDeliveries.userID,
      planID: sharedPlanEvents.planID,
      urgency: sharedPlanNotificationDeliveries.urgency,
      personal: sharedPlanNotificationDeliveries.personal,
      planNotificationEpoch:
        sharedPlanNotificationDeliveries.planNotificationEpoch,
      membershipNotificationEpoch:
        sharedPlanNotificationDeliveries.membershipNotificationEpoch,
    })
    .from(sharedPlanNotificationDeliveries)
    .innerJoin(
      sharedPlanEvents,
      eq(sharedPlanEvents.id, sharedPlanNotificationDeliveries.eventID),
    )
    .where(
      and(
        eq(sharedPlanNotificationDeliveries.id, deliveryID),
        inArray(sharedPlanNotificationDeliveries.status, ["pending", "retry"]),
        lte(sharedPlanNotificationDeliveries.availableAt, now),
      ),
    )
    .get();
  if (!row) return null;
  const times = await db
    .select({
      firstCreatedAt: sql<number>`min(${sharedPlanNotificationDeliveries.createdAt})`,
      quietAt: sql<number>`max(${sharedPlanNotificationDeliveries.availableAt})`,
    })
    .from(sharedPlanNotificationDeliveries)
    .where(openInGroup(row))
    .get();
  return {
    ...row,
    importance:
      row.urgency === "conflict"
        ? "conflict"
        : row.personal === 1
          ? "personal"
          : "routine",
    firstCreatedAt: times?.firstCreatedAt ?? now,
    quietAt: times?.quietAt ?? now,
  };
}

function openInGroup(
  group: Omit<SharedPlanGroup, "importance" | "firstCreatedAt" | "quietAt">,
): SQL | undefined {
  return and(
    eq(sharedPlanNotificationDeliveries.deviceID, group.deviceID),
    eq(sharedPlanNotificationDeliveries.userID, group.userID),
    inArray(sharedPlanNotificationDeliveries.status, ["pending", "retry"]),
    eq(sharedPlanNotificationDeliveries.urgency, group.urgency),
    eq(sharedPlanNotificationDeliveries.personal, group.personal),
    eq(
      sharedPlanNotificationDeliveries.planNotificationEpoch,
      group.planNotificationEpoch,
    ),
    eq(
      sharedPlanNotificationDeliveries.membershipNotificationEpoch,
      group.membershipNotificationEpoch,
    ),
    sql`(
      SELECT grouped.plan_id FROM ${sharedPlanEvents} AS grouped
      WHERE grouped.id = ${sharedPlanNotificationDeliveries.eventID}
    ) = ${group.planID}`,
  );
}

/** Claims the open group in one statement; oldest change first. */
async function claimSharedPlanGroup(
  database: D1Database,
  group: SharedPlanGroup,
  now: number,
): Promise<Array<{ id: number; attemptCount: number }>> {
  const rows = await createDatabase(database)
    .update(sharedPlanNotificationDeliveries)
    .set({
      status: "processing",
      attemptCount: sql`${sharedPlanNotificationDeliveries.attemptCount} + 1`,
      leaseExpiresAt: now + 120,
      updatedAt: now,
    })
    .where(openInGroup(group))
    .returning({
      id: sharedPlanNotificationDeliveries.id,
      attemptCount: sharedPlanNotificationDeliveries.attemptCount,
    });
  return rows.sort((left, right) => left.id - right.id);
}

/** One bound value for any number of deliveries: D1 allows 100 per query. */
function inDeliveries(ids: readonly number[]): SQL {
  return sql`${sharedPlanNotificationDeliveries.id} IN (
    SELECT value FROM json_each(${JSON.stringify(ids)})
  )`;
}

async function loadSharedPlanDelivery(
  database: D1Database,
  deliveryID: number,
): Promise<SharedPlanDeliveryRow | null> {
  const row = await createDatabase(database)
    .select({
      token: pushDevices.token,
      apnsEnvironment: pushDevices.apnsEnvironment,
      bundleID: pushDevices.bundleID,
      eventID: sql<string>`${sharedPlanEvents.id}`.as("event_id"),
      planID: sharedPlanEvents.planID,
      planName: sharedPlans.name,
      eventType: sharedPlanEvents.eventType,
      payloadVersion: sharedPlanEvents.payloadVersion,
      collapseKey: sharedPlanNotificationDeliveries.collapseKey,
      locale: pushDevices.locale,
      recipientPublicID: users.publicID,
    })
    .from(sharedPlanNotificationDeliveries)
    .innerJoin(
      sharedPlanEvents,
      eq(sharedPlanEvents.id, sharedPlanNotificationDeliveries.eventID),
    )
    .innerJoin(sharedPlans, eq(sharedPlans.id, sharedPlanEvents.planID))
    .innerJoin(
      sharedPlanMembers,
      and(
        eq(sharedPlanMembers.planID, sharedPlans.id),
        eq(sharedPlanMembers.userID, sharedPlanNotificationDeliveries.userID),
      ),
    )
    .innerJoin(
      pushDevices,
      eq(pushDevices.id, sharedPlanNotificationDeliveries.deviceID),
    )
    .innerJoin(users, eq(users.id, sharedPlanNotificationDeliveries.userID))
    .where(
      and(
        eq(sharedPlanNotificationDeliveries.id, deliveryID),
        eq(sharedPlanNotificationDeliveries.status, "processing"),
        isNull(sharedPlanMembers.revokedAt),
        isNull(sharedPlans.archivedAt),
        eq(
          sharedPlanNotificationDeliveries.planNotificationEpoch,
          sharedPlans.notificationEpoch,
        ),
        eq(
          sharedPlanNotificationDeliveries.planNotificationEpoch,
          sharedPlanEvents.planNotificationEpoch,
        ),
        eq(
          sharedPlanNotificationDeliveries.membershipNotificationEpoch,
          sharedPlanMembers.notificationEpoch,
        ),
        eq(pushDevices.enabled, 1),
        isNull(users.deletionPendingAt),
      ),
    )
    .get();
  return row
    ? {
        token: row.token,
        apns_environment: row.apnsEnvironment,
        bundle_id: row.bundleID,
        event_id: row.eventID,
        plan_id: row.planID,
        plan_name: row.planName,
        event_type: row.eventType,
        payload_version: row.payloadVersion,
        collapse_key: row.collapseKey,
        locale: row.locale,
        recipient_public_id: row.recipientPublicID,
      }
    : null;
}

async function loadSharedPlanAlert(
  database: D1Database,
  delivery: SharedPlanDeliveryRow,
  importance: SharedPlanPushAlert["importance"],
  ids: readonly number[],
): Promise<SharedPlanPushAlert> {
  const db = createDatabase(database);
  const summary = await db
    .select({
      actors: sql<number>`count(DISTINCT coalesce(${sharedPlanEvents.actorUserID}, 0))`,
      actorName: sql<string | null>`max(${users.displayName})`,
      assignments: sql<number>`coalesce(sum(
        ${sharedPlanEvents.eventType} = 'shared_plan.need.buyer_allocation.v1'
      ), 0)`,
    })
    .from(sharedPlanNotificationDeliveries)
    .innerJoin(
      sharedPlanEvents,
      eq(sharedPlanEvents.id, sharedPlanNotificationDeliveries.eventID),
    )
    .leftJoin(users, eq(users.id, sharedPlanEvents.actorUserID))
    .where(inDeliveries(ids))
    .get();
  return {
    planName: delivery.plan_name,
    recipientPublicID: delivery.recipient_public_id,
    importance,
    count: ids.length,
    soleActorName: summary?.actors === 1 ? summary.actorName : undefined,
    allAssignments: summary?.assignments === ids.length,
    events: ids.length <= 2 ? await loadSharedPlanPushEvents(db, ids) : [],
  };
}

async function loadSharedPlanPushEvents(
  db: ReturnType<typeof createDatabase>,
  ids: readonly number[],
): Promise<SharedPlanPushEvent[]> {
  const actor = alias(users, "actor");
  const buyer = alias(users, "buyer");
  const wcID = sql`CASE ${sharedPlanEvents.sourceKind}
    WHEN 'conflict' THEN CAST(
      json_extract(${sharedPlanEvents.payloadJSON}, '$.path[1]') AS INTEGER)
    ELSE json_extract(${sharedPlanEvents.payloadJSON}, '$.payload.wcID') END`;
  // The operation names its purchase by ID only. The item's name and the
  // member who asked for it are in the event that added it.
  const added = (field: string, required: SQL) => sql<string | null>`(
    SELECT json_extract(added.payload_json, ${`$.payload.${field}`})
    FROM ${sharedPlanEvents} AS added
    WHERE added.plan_id = ${sharedPlanEvents.planID}
      AND added.source_kind = 'operation' AND added.source_id IS NOT NULL
      AND added.event_type = 'shared_plan.need.create.v1'
      AND json_extract(added.payload_json, '$.payload.needID')
        = json_extract(${sharedPlanEvents.payloadJSON}, '$.payload.needID')
      AND ${required}
    ORDER BY added.created_at DESC LIMIT 1
  )`;
  const rows = await db
    .select({
      eventType: sharedPlanEvents.eventType,
      payloadJSON: sharedPlanEvents.payloadJSON,
      // Aliased: D1 drops one of two result columns with the same name.
      actorPublicID: sql<string | null>`${actor.publicID}`.as(
        "actor_public_id",
      ),
      actorName: sql<string | null>`${actor.displayName}`.as("actor_name"),
      buyerName: sql<string | null>`${buyer.displayName}`.as("buyer_name"),
      // The published catalog names the circles; `circles` is the older seed.
      circleName: sql<string | null>`coalesce((
        SELECT ${catalogCircles.name} FROM ${catalogCircles}
        JOIN ${catalogEvents}
          ON ${catalogEvents.activeVersionID} = ${catalogCircles.versionID}
        WHERE ${catalogEvents.comiketNo} = ${sharedPlans.comiketNo}
          AND ${catalogCircles.wcID} = ${wcID}
      ), ${circles.circleName})`,
      itemName: added(
        "itemName",
        sql`json_extract(added.payload_json, '$.payload.itemName') IS NOT NULL`,
      ),
      requesterPublicID: added("requesterUserID", sql`1`),
    })
    .from(sharedPlanNotificationDeliveries)
    .innerJoin(
      sharedPlanEvents,
      eq(sharedPlanEvents.id, sharedPlanNotificationDeliveries.eventID),
    )
    .innerJoin(sharedPlans, eq(sharedPlans.id, sharedPlanEvents.planID))
    .leftJoin(actor, eq(actor.id, sharedPlanEvents.actorUserID))
    .leftJoin(
      buyer,
      eq(
        buyer.publicID,
        sql`json_extract(${sharedPlanEvents.payloadJSON}, '$.payload.buyerUserID')`,
      ),
    )
    .leftJoin(
      circles,
      and(eq(circles.comiketNo, sharedPlans.comiketNo), eq(circles.wcID, wcID)),
    )
    .where(inDeliveries(ids))
    .orderBy(asc(sharedPlanNotificationDeliveries.id));
  return rows.map(({ payloadJSON, ...row }) => {
    const { payload } = JSON.parse(payloadJSON) as {
      payload?: Record<string, unknown>;
    };
    return { ...row, payload: payload ?? {} };
  });
}

function makeSharedPlanAPNsRequest(
  delivery: SharedPlanDeliveryRow,
  alert: SharedPlanPushAlert,
  providerJWT: string,
): Request {
  const isRoutine = alert.importance === "routine";
  const host =
    delivery.apns_environment === "production"
      ? "https://api.push.apple.com"
      : "https://api.sandbox.push.apple.com";
  const headers: Record<string, string> = {
    Authorization: `bearer ${providerJWT}`,
    "Content-Type": "application/json",
    "apns-topic": delivery.bundle_id,
    "apns-push-type": "alert",
    // 5 lets the device deliver a silent alert when it suits its battery.
    "apns-priority": isRoutine ? "5" : "10",
    "apns-expiration": String(Math.floor(Date.now() / 1_000) + 21_600),
  };
  if (delivery.collapse_key)
    headers["apns-collapse-id"] = delivery.collapse_key;
  return new Request(`${host}/3/device/${delivery.token}`, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers,
    body: JSON.stringify({
      aps: {
        alert: sharedPlanPushText(pushLocale(delivery.locale), alert),
        ...(isRoutine ? {} : { sound: "default" }),
        category: "shared-plan",
        "thread-id": `shared-plan-${delivery.plan_id}`,
        "interruption-level": isRoutine ? "passive" : "active",
      },
      cominavi: {
        version: 1,
        kind: "sharedPlanEvent",
        eventID: delivery.event_id,
        planID: delivery.plan_id,
        eventType: delivery.event_type,
        payloadVersion: delivery.payload_version,
      },
    }),
  });
}

async function loadDelivery(
  database: D1Database,
  deliveryID: number,
): Promise<DeliveryRow | null> {
  const subscribed = sql<number>`CASE WHEN EXISTS (
    SELECT 1 FROM ${circleUpdateTargets} AS subscribed_target
    JOIN ${userFavorites} AS favorite
      ON favorite.comiket_no = subscribed_target.comiket_no
     AND favorite.wc_id = subscribed_target.wc_id
     AND favorite.user_id = ${notificationDeliveries.userID}
     AND favorite.active = 1 AND favorite.notifications_enabled = 1
    WHERE subscribed_target.update_event_id = ${circleUpdateEvents.id}
  ) THEN 1 ELSE 0 END`;
  const row = await createDatabase(database)
    .select({
      id: notificationDeliveries.id,
      attemptCount: notificationDeliveries.attemptCount,
      token: pushDevices.token,
      apnsEnvironment: pushDevices.apnsEnvironment,
      bundleID: pushDevices.bundleID,
      stateKind: circleUpdateEvents.stateKind,
      stateValue: circleUpdateEvents.stateValue,
      updateKind: circleUpdateEvents.updateKind,
      comiketNo: circleUpdateTargets.comiketNo,
      wcID: circleUpdateTargets.wcID,
      circleName: sql<string>`coalesce(${circles.circleName}, '')`,
      authorHandle: socialPosts.authorHandle,
      text: socialPosts.text,
      locale: pushDevices.locale,
      subscribed,
    })
    .from(notificationDeliveries)
    .innerJoin(pushDevices, eq(pushDevices.id, notificationDeliveries.deviceID))
    .innerJoin(users, eq(users.id, notificationDeliveries.userID))
    .innerJoin(
      circleUpdateEvents,
      eq(circleUpdateEvents.id, notificationDeliveries.updateEventID),
    )
    .innerJoin(socialPosts, eq(socialPosts.postID, circleUpdateEvents.postID))
    .innerJoin(
      circleUpdateTargets,
      eq(circleUpdateTargets.updateEventID, circleUpdateEvents.id),
    )
    .innerJoin(
      circles,
      and(
        eq(circles.comiketNo, circleUpdateTargets.comiketNo),
        eq(circles.wcID, circleUpdateTargets.wcID),
      ),
    )
    .where(
      and(
        eq(notificationDeliveries.id, deliveryID),
        eq(pushDevices.enabled, 1),
        isNull(users.deletionPendingAt),
      ),
    )
    .orderBy(circleUpdateTargets.wcID)
    .limit(1)
    .get();
  return row
    ? {
        id: row.id,
        attempt_count: row.attemptCount,
        token: row.token,
        apns_environment: row.apnsEnvironment,
        bundle_id: row.bundleID,
        state_kind: row.stateKind,
        state_value: row.stateValue,
        update_kind: row.updateKind,
        comiket_no: row.comiketNo,
        wc_id: row.wcID,
        circle_name: row.circleName,
        author_handle: row.authorHandle,
        text: row.text,
        locale: row.locale,
        subscribed: row.subscribed,
      }
    : null;
}

function makeAPNsRequest(delivery: DeliveryRow, providerJWT: string): Request {
  const host =
    delivery.apns_environment === "production"
      ? "https://api.push.apple.com"
      : "https://api.sandbox.push.apple.com";
  const timeSensitive = ["attendance", "inventory", "presence"].includes(
    delivery.state_kind,
  );
  return new Request(`${host}/3/device/${delivery.token}`, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `bearer ${providerJWT}`,
      "Content-Type": "application/json",
      "apns-topic": delivery.bundle_id,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": String(Math.floor(Date.now() / 1_000) + 21_600),
      "apns-collapse-id":
        `c${delivery.comiket_no}-${delivery.wc_id}-${delivery.state_kind}`.slice(
          0,
          64,
        ),
    },
    body: JSON.stringify({
      aps: {
        alert: circleUpdatePushText(pushLocale(delivery.locale), {
          updateKind: delivery.update_kind,
          circleName: delivery.circle_name,
          authorHandle: delivery.author_handle,
          postText: delivery.text,
        }),
        sound: "default",
        "thread-id": `c${delivery.comiket_no}-circle-${delivery.wc_id}`,
        "interruption-level": timeSensitive ? "time-sensitive" : "active",
      },
      cominavi: {
        version: 1,
        eventNumber: delivery.comiket_no,
        updateKind: delivery.update_kind,
        stateKind: delivery.state_kind,
        stateValue: delivery.state_value,
        wcID: delivery.wc_id,
      },
    }),
  });
}

async function providerToken(
  bindings: APNsBindings,
  nowSeconds: number,
): Promise<string> {
  const cacheKey = `${bindings.COMINAVI_APNS_TEAM_ID}:${bindings.COMINAVI_APNS_KEY_ID}`;
  if (
    cachedProviderToken?.key === cacheKey &&
    nowSeconds - cachedProviderToken.issuedAt < 50 * 60
  ) {
    return cachedProviderToken.token;
  }
  const header = base64URL(
    new TextEncoder().encode(
      JSON.stringify({ alg: "ES256", kid: bindings.COMINAVI_APNS_KEY_ID }),
    ),
  );
  const payload = base64URL(
    new TextEncoder().encode(
      JSON.stringify({ iss: bindings.COMINAVI_APNS_TEAM_ID, iat: nowSeconds }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemBytes(bindings.COMINAVI_APNS_PRIVATE_KEY),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      new TextEncoder().encode(signingInput),
    ),
  );
  const token = `${signingInput}.${base64URL(signature)}`;
  cachedProviderToken = { key: cacheKey, token, issuedAt: nowSeconds };
  return token;
}

function pemBytes(pem: string): ArrayBuffer {
  const value = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer;
}

function base64URL(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function apnsReason(response: Response): Promise<string> {
  try {
    const value = (await response.json()) as { reason?: unknown };
    return typeof value.reason === "string"
      ? value.reason.slice(0, 500)
      : `apns_http_${response.status}`;
  } catch {
    return `apns_http_${response.status}`;
  }
}

async function retryDelivery(
  message: Message<PushQueueMessage>,
  database: D1Database,
  delivery: DeliveryRow,
  reason: string,
  now: number,
): Promise<void> {
  if (delivery.attempt_count >= 8) {
    await finishDelivery(database, delivery.id, "dead", now, reason);
    message.ack();
    return;
  }
  logPushFailure("circle_update", "retry", reason);
  const delay = Math.min(3_600, 15 * 2 ** Math.min(delivery.attempt_count, 8));
  await createDatabase(database)
    .update(notificationDeliveries)
    .set({
      status: "retry",
      availableAt: now + delay,
      leaseExpiresAt: null,
      lastError: reason.slice(0, 1_000),
      updatedAt: now,
    })
    .where(eq(notificationDeliveries.id, delivery.id))
    .run();
  message.retry({ delaySeconds: delay });
}

/**
 * One line for Workers Logs. The consumer handles every APNs failure itself,
 * so without this an APNs outage is visible only in the delivery rows.
 */
function logPushFailure(
  kind: "circle_update" | "shared_plan",
  outcome: "retry" | "dead",
  reason: string,
  deliveries = 1,
): void {
  console.warn({
    event: "push_delivery_failed",
    kind,
    outcome,
    deliveries,
    // APNs reasons and the codes of this file are short identifiers. Any
    // other text is the message of an error that was thrown (transport, key
    // import, D1) and is not logged.
    reason: /^[\w.-]{1,64}$/.test(reason) ? reason : "unclassified_error",
  });
}

async function finishDelivery(
  database: D1Database,
  deliveryID: number,
  status: "dead" | "suppressed",
  now: number,
  reason: string,
): Promise<void> {
  if (status === "dead") logPushFailure("circle_update", "dead", reason);
  await createDatabase(database)
    .update(notificationDeliveries)
    .set({
      status,
      lastError: reason.slice(0, 1_000),
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(eq(notificationDeliveries.id, deliveryID))
    .run();
}

async function retrySharedPlanDeliveries(
  message: Message<PushQueueMessage>,
  database: D1Database,
  ids: readonly number[],
  attempts: number,
  reason: string,
  now: number,
): Promise<void> {
  if (attempts >= 8) {
    await finishSharedPlanDeliveries(database, ids, "dead", now, reason);
    message.ack();
    return;
  }
  logPushFailure("shared_plan", "retry", reason, ids.length);
  const delay = Math.min(3_600, 15 * 2 ** Math.min(attempts, 8));
  await createDatabase(database)
    .update(sharedPlanNotificationDeliveries)
    .set({
      status: "retry",
      availableAt: now + delay,
      leaseExpiresAt: null,
      lastError: reason.slice(0, 1_000),
      updatedAt: now,
    })
    .where(inDeliveries(ids))
    .run();
  message.retry({ delaySeconds: delay });
}

async function finishSharedPlanDeliveries(
  database: D1Database,
  ids: readonly number[],
  status: "dead" | "suppressed",
  now: number,
  reason: string,
): Promise<void> {
  if (status === "dead") {
    logPushFailure("shared_plan", "dead", reason, ids.length);
  }
  await createDatabase(database)
    .update(sharedPlanNotificationDeliveries)
    .set({
      status,
      lastError: reason.slice(0, 1_000),
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(inDeliveries(ids))
    .run();
}
