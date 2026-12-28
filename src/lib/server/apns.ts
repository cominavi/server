import { diagnosticLog } from "./diagnostic-log";
import * as Sentry from "@sentry/cloudflare";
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
import { describeError } from "./error-description";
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

type APNsEnvironment = "sandbox" | "production";
/** The `kind` of every push log line, also of `push_delivery_failed`. */
type PushKind = "circle_update" | "shared_plan";

let cachedProviderToken:
  { key: string; token: string; issuedAt: number } | undefined;

/**
 * Apple allows a new provider token at most once in 20 minutes (429
 * TooManyProviderTokenUpdates), so a rejected token that is younger than
 * this stays. The backoff of a delivery (8 attempts, about 1 hour) outlasts
 * the wait.
 */
const minimumProviderTokenReplacementSeconds = 20 * 60;
/**
 * The signing of a provider token that is under way. One queue batch runs up
 * to 20 messages at once in one isolate; without this each of them would
 * sign a token of its own, and APNs limits how often the token may change.
 */
let providerTokenInFlight: { key: string; token: Promise<string> } | undefined;
let lastProviderAuthReportAt = Number.NEGATIVE_INFINITY;

/** What the consumer does with the deliveries after the APNs exchange. */
type APNsOutcome =
  | { action: "delivered"; apnsID: string | null }
  /** The token is not valid for this app anywhere: disable the device. */
  | { action: "device_disabled"; apnsID: string | null; reason: string }
  /** Not the push's fault, or not yet known: try again with backoff. */
  | { action: "retry"; reason: string }
  /** APNs refused this notification for good. */
  | { action: "dead"; reason: string };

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
    const outcome = await sendToAPNs(
      (environment, providerJWT) =>
        makeAPNsRequest(delivery, environment, providerJWT),
      delivery.apns_environment,
      bindings,
      fetcher,
      now,
      { kind: "circle_update", deliveryID, deliveries: 1 },
    );
    diagnosticLog("apns_result", { outcome: outcome.action });
    if (outcome.action === "delivered") {
      await db
        .update(notificationDeliveries)
        .set({
          status: "delivered",
          deliveredAt: now,
          apnsID: outcome.apnsID,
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

    const { reason } = outcome;
    if (outcome.action === "device_disabled") {
      const { apnsID } = outcome;
      await runDrizzleBatch(bindings.COMINAVI_DB, [
        sql`
          UPDATE ${pushDevices}
           SET enabled = 0, invalidated_at = ${now}, updated_at = ${now}
           WHERE id = (
             SELECT device_id FROM ${notificationDeliveries}
             WHERE id = ${deliveryID}
           ) AND ${refusedRegistration(delivery)}`,
        sql`
          UPDATE ${notificationDeliveries}
          SET status = 'dead', apns_id = ${apnsID}, last_error = ${reason},
              lease_expires_at = NULL, updated_at = ${now}
          WHERE id = ${deliveryID}`,
      ]);
      message.ack();
      return;
    }

    if (outcome.action === "retry") {
      await retryDelivery(message, bindings.COMINAVI_DB, delivery, reason, now);
      return;
    }
    await finishDelivery(bindings.COMINAVI_DB, deliveryID, "dead", now, reason);
    message.ack();
  } catch (error) {
    logPushAttemptError("circle_update", deliveryID, error);
    await retryDelivery(
      message,
      bindings.COMINAVI_DB,
      delivery,
      attemptErrorText(error),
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
    const outcome = await sendToAPNs(
      (environment, providerJWT) =>
        makeSharedPlanAPNsRequest(delivery, alert, environment, providerJWT),
      delivery.apns_environment,
      bindings,
      fetcher,
      now,
      { kind: "shared_plan", deliveryID: leader.id, deliveries: ids.length },
    );
    diagnosticLog("apns_result", { outcome: outcome.action });
    if (outcome.action === "delivered") {
      await db
        .update(sharedPlanNotificationDeliveries)
        .set({
          status: "delivered",
          deliveredAt: now,
          apnsID: outcome.apnsID,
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
    const { reason } = outcome;
    if (outcome.action === "device_disabled") {
      const { apnsID } = outcome;
      await runDrizzleBatch(database, [
        sql`
          UPDATE ${pushDevices}
           SET enabled = 0, invalidated_at = ${now}, updated_at = ${now}
           WHERE id = (
             SELECT device_id FROM ${sharedPlanNotificationDeliveries}
             WHERE id = ${leader.id}
           ) AND ${refusedRegistration(delivery)}`,
        sql`
          UPDATE ${sharedPlanNotificationDeliveries}
          SET status = 'dead', apns_id = ${apnsID}, last_error = ${reason},
              lease_expires_at = NULL, updated_at = ${now}
          WHERE ${inDeliveries(ids)}`,
      ]);
      message.ack();
      return;
    }
    if (outcome.action === "retry") {
      await retrySharedPlanDeliveries(message, database, claimed, reason, now);
      return;
    }
    await finishSharedPlanDeliveries(database, ids, "dead", now, reason);
    message.ack();
  } catch (error) {
    logPushAttemptError("shared_plan", leader.id, error);
    await retrySharedPlanDeliveries(
      message,
      database,
      claimed,
      attemptErrorText(error),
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

/**
 * Claims the open group in one statement; oldest change first.
 *
 * A new change also claims older ones that still wait for their backoff. That
 * is not an attempt of theirs: otherwise a plan with steady changes would use
 * up their 8 attempts in minutes, while APNs is out for longer.
 */
async function claimSharedPlanGroup(
  database: D1Database,
  group: SharedPlanGroup,
  now: number,
): Promise<Array<{ id: number; attemptCount: number }>> {
  const rows = await createDatabase(database)
    .update(sharedPlanNotificationDeliveries)
    .set({
      status: "processing",
      attemptCount: sql`${sharedPlanNotificationDeliveries.attemptCount}
        + (${sharedPlanNotificationDeliveries.availableAt} <= ${now})`,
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
    const { payload, reactivated } = JSON.parse(payloadJSON) as {
      payload?: Record<string, unknown>;
      reactivated?: boolean;
    };
    return { ...row, payload: payload ?? {}, reactivated };
  });
}

function makeSharedPlanAPNsRequest(
  delivery: SharedPlanDeliveryRow,
  alert: SharedPlanPushAlert,
  environment: APNsEnvironment,
  providerJWT: string,
): Request {
  const isRoutine = alert.importance === "routine";
  const host = apnsHost(environment);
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

function makeAPNsRequest(
  delivery: DeliveryRow,
  environment: APNsEnvironment,
  providerJWT: string,
): Request {
  const host = apnsHost(environment);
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

/**
 * The device row still has the token that APNs refused. The app can register
 * a new token in the same row while the request is under way.
 */
function refusedRegistration(sent: {
  token: string;
  apns_environment: APNsEnvironment;
}): SQL {
  return sql`token = ${sent.token}
    AND apns_environment = ${sent.apns_environment}`;
}

function apnsHost(environment: APNsEnvironment): string {
  return environment === "production"
    ? "https://api.push.apple.com"
    : "https://api.sandbox.push.apple.com";
}

/**
 * Makes one APNs request and decides what happens to its deliveries.
 *
 * Two answers get one more request before the decision:
 * - 403 ExpiredProviderToken or InvalidProviderToken: a cached provider
 *   token that is at least 20 minutes old is replaced and the request
 *   repeated. Any 403 that remains, except Forbidden, leaves the deliveries
 *   to retry, because the provider's credentials are not the notification's
 *   fault and marking them dead would lose every push while the credentials
 *   are wrong.
 * - 400 BadDeviceToken: Apple gives this answer to a token of the other
 *   environment too, and a device can register with the wrong one (the app
 *   derives it from a compile flag). The other host is asked once, and that
 *   ends the delivery whatever it answers: Apple says not to retry after
 *   BadDeviceToken. The device is disabled when the other host also refuses
 *   the token, or when the signing key is not valid there, because the
 *   device can then not be reached. After any other answer the device stays
 *   enabled for the next notification.
 *
 * The plan and membership checks that the caller makes immediately before
 * this call are not repeated for the second request.
 *
 * Every answer that is not a success is logged with its status and reason.
 * A fetch that throws propagates to the caller, which retries the message.
 */
async function sendToAPNs(
  makeRequest: (environment: APNsEnvironment, providerJWT: string) => Request,
  environment: APNsEnvironment,
  bindings: APNsBindings,
  fetcher: typeof fetch,
  now: number,
  subject: { kind: PushKind; deliveryID: number; deliveries: number },
): Promise<APNsOutcome> {
  const log = (
    answer: { status: number; reason: string; environment: APNsEnvironment },
    action: string,
  ) => logAPNsRejection({ ...subject, ...answer, action });

  let providerJWT = await providerToken(bindings, now);
  let response = await fetcher(makeRequest(environment, providerJWT));
  if (response.ok)
    return { action: "delivered", apnsID: response.headers.get("apns-id") };
  let reason = await apnsReason(response);

  if (
    response.status === 403 &&
    (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken")
  ) {
    const replacement = await replaceRejectedProviderToken(
      bindings,
      now,
      providerJWT,
    );
    if (replacement !== null) {
      log({ status: 403, reason, environment }, "provider_token_replaced");
      providerJWT = replacement;
      response = await fetcher(makeRequest(environment, providerJWT));
      if (response.ok)
        return { action: "delivered", apnsID: response.headers.get("apns-id") };
      reason = await apnsReason(response);
    }
  }
  const { status } = response;
  const apnsID = response.headers.get("apns-id");

  if (status === 403) {
    // Apple says not to retry after Forbidden.
    const action = reason === "Forbidden" ? "dead" : "retry";
    log({ status, reason, environment }, action);
    reportProviderAuthFailure(reason, now);
    return { action, reason };
  }

  if (reason === "BadDeviceToken") {
    const other: APNsEnvironment =
      environment === "production" ? "sandbox" : "production";
    let second: Response | undefined;
    try {
      second = await fetcher(makeRequest(other, providerJWT));
    } catch (error) {
      logPushAttemptError(subject.kind, subject.deliveryID, error);
    }
    if (second?.ok) {
      log({ status, reason, environment }, "other_environment_accepted");
      return { action: "delivered", apnsID: second.headers.get("apns-id") };
    }
    let action: "device_disabled" | "dead" = "dead";
    if (second) {
      const secondReason = await apnsReason(second);
      if (
        secondReason === "BadEnvironmentKeyIdInToken" ||
        isInvalidDeviceAnswer(second.status, secondReason)
      ) {
        action = "device_disabled";
      }
      log(
        { status: second.status, reason: secondReason, environment: other },
        action,
      );
    }
    log({ status, reason, environment }, action);
    return action === "dead" ? { action, reason } : { action, apnsID, reason };
  }

  if (isInvalidDeviceAnswer(status, reason)) {
    log({ status, reason, environment }, "device_disabled");
    return { action: "device_disabled", apnsID, reason };
  }
  if (status >= 500 || status === 429) {
    log({ status, reason, environment }, "retry");
    return { action: "retry", reason };
  }
  log({ status, reason, environment }, "dead");
  return { action: "dead", reason };
}

/** 410, or a 400 that says the token does not belong to this app. */
function isInvalidDeviceAnswer(status: number, reason: string): boolean {
  return (
    status === 410 ||
    reason === "BadDeviceToken" ||
    reason === "DeviceTokenNotForTopic" ||
    reason === "Unregistered"
  );
}

/**
 * Returns a provider token to use in place of one that APNs rejected, or
 * null when the rejected token must stay.
 *
 * Messages of one batch get the same 403 at the same time. The first one
 * signs the replacement; the others wait for it or find it in the cache.
 * Everything up to the signing is synchronous, so only one of them signs.
 */
async function replaceRejectedProviderToken(
  bindings: APNsBindings,
  nowSeconds: number,
  rejected: string,
): Promise<string | null> {
  const cacheKey = providerTokenCacheKey(bindings);
  if (providerTokenInFlight?.key === cacheKey)
    return providerTokenInFlight.token;
  if (cachedProviderToken?.key === cacheKey) {
    if (cachedProviderToken.token !== rejected)
      return cachedProviderToken.token;
    if (
      nowSeconds - cachedProviderToken.issuedAt <
      minimumProviderTokenReplacementSeconds
    ) {
      return null;
    }
  }
  return signProviderToken(bindings, nowSeconds);
}

/**
 * One line for each APNs answer that is not a success. It never contains the
 * device token or the provider token. A token that Apple no longer knows is
 * ordinary device turnover, so that line is a warning.
 */
function logAPNsRejection(fields: {
  kind: PushKind;
  deliveryID: number;
  deliveries: number;
  status: number;
  reason: string;
  environment: APNsEnvironment;
  action: string;
}): void {
  const line = { event: "apns_response", ...fields };
  if (
    fields.action === "device_disabled" ||
    fields.action === "other_environment_accepted"
  ) {
    console.warn(line);
  } else {
    console.error(line);
  }
}

/**
 * An attempt that threw: the APNs request failed in transport, the provider
 * token could not be signed, or a D1 statement failed.
 */
function logPushAttemptError(
  kind: PushKind,
  deliveryID: number,
  error: unknown,
): void {
  console.error({
    event: "push_attempt_error",
    kind,
    deliveryID,
    errorType: describeError(error).errorType,
    message: attemptErrorText(error).slice(0, 200),
  });
}

/**
 * The text of a failed attempt for the log and the delivery row, without
 * device tokens: a transport error can quote the request URL.
 */
function attemptErrorText(error: unknown): string {
  return describeError(error).message.replace(/[0-9a-f]{64,}/gi, "[token]");
}

/**
 * A 403 means that no push of any user gets through. Sentry hears of it at
 * most once in 5 minutes for each isolate; the log has every occurrence.
 * Without a Sentry client (tests, local runs) the call does nothing.
 */
function reportProviderAuthFailure(reason: string, nowSeconds: number): void {
  if (nowSeconds - lastProviderAuthReportAt < 5 * 60) return;
  lastProviderAuthReportAt = nowSeconds;
  Sentry.withScope((scope) => {
    scope.setTag("apns_reason", reason);
    scope.setFingerprint(["apns-provider-auth", reason]);
    Sentry.captureMessage(
      `APNs rejected the provider credentials: ${reason}`,
      "error",
    );
  });
}

function providerTokenCacheKey(bindings: APNsBindings): string {
  return `${bindings.COMINAVI_APNS_TEAM_ID}:${bindings.COMINAVI_APNS_KEY_ID}`;
}

async function providerToken(
  bindings: APNsBindings,
  nowSeconds: number,
): Promise<string> {
  const cacheKey = providerTokenCacheKey(bindings);
  if (
    cachedProviderToken?.key === cacheKey &&
    nowSeconds - cachedProviderToken.issuedAt < 50 * 60
  ) {
    return cachedProviderToken.token;
  }
  if (providerTokenInFlight?.key === cacheKey)
    return providerTokenInFlight.token;
  return signProviderToken(bindings, nowSeconds);
}

/**
 * Signs a new provider token and caches it. Callers check the cache and the
 * signing under way first; this function has no `await` before it records
 * itself as under way.
 */
function signProviderToken(
  bindings: APNsBindings,
  nowSeconds: number,
): Promise<string> {
  const cacheKey = providerTokenCacheKey(bindings);
  const signing = (async () => {
    const header = base64URL(
      new TextEncoder().encode(
        JSON.stringify({ alg: "ES256", kid: bindings.COMINAVI_APNS_KEY_ID }),
      ),
    );
    const payload = base64URL(
      new TextEncoder().encode(
        JSON.stringify({
          iss: bindings.COMINAVI_APNS_TEAM_ID,
          iat: nowSeconds,
        }),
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
  })();
  const inFlight = { key: cacheKey, token: signing };
  providerTokenInFlight = inFlight;
  const clear = () => {
    if (providerTokenInFlight === inFlight) providerTokenInFlight = undefined;
  };
  signing.then(clear, clear);
  return signing;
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
  kind: PushKind,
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

/**
 * Each delivery has its own attempts: the older changes of a group can have
 * used up theirs while the newest had only one.
 */
async function retrySharedPlanDeliveries(
  message: Message<PushQueueMessage>,
  database: D1Database,
  claimed: ReadonlyArray<{ id: number; attemptCount: number }>,
  reason: string,
  now: number,
): Promise<void> {
  const exhausted = claimed.filter((row) => row.attemptCount >= 8);
  const open = claimed.filter((row) => row.attemptCount < 8);
  if (exhausted.length > 0) {
    await finishSharedPlanDeliveries(
      database,
      exhausted.map((row) => row.id),
      "dead",
      now,
      reason,
    );
  }
  if (open.length === 0) {
    message.ack();
    return;
  }
  const ids = open.map((row) => row.id);
  const attempts = Math.max(...open.map((row) => row.attemptCount));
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
