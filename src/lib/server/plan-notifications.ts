import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";

import { runDrizzleBatch } from "../db/batch";
import { createDatabase } from "../db/client";
import {
  pushDevices,
  sharedPlanEventRecipients,
  sharedPlanEvents,
  sharedPlanMembers,
  sharedPlanNotificationDeliveries,
  sharedPlans,
  users,
} from "../db/schema";
import { enqueueSharedPlanPushDeliveries } from "./push-queue";

export const maximumNotificationAudienceMembers = 50;
/**
 * How many (event, recipient) pairs one outbox drain fans out before it
 * returns.
 *
 * The drain runs in the plan Durable Object's serialized queue, where every
 * sync frame also waits, and each pair costs 2 to 4 sequential D1 round
 * trips. A drain that could cover a whole audience (50 members) would hold
 * every frame of the plan for the full fan-out of one operation.
 *
 * This bounds one drain, not the wait of a frame: every commit that produces
 * notifications queues its own drain, so a frame that arrives behind several
 * of them waits for each. The Durable Object's alarm continues the rest one
 * second after a drain, and frames that queued meanwhile run first.
 *
 * The cost is slower fan-out. A burst of several hundred pairs (a long
 * offline backlog, or a few operations on a full plan) can outlast the
 * 60-second quiet window of routine alerts. Rows that reach D1 after a
 * device's summary was sent produce another routine push; it is silent and
 * replaces the earlier one (same collapse ID).
 */
export const maximumNotificationFanoutPairsPerDrain = 10;

/**
 * How long an alert waits for more changes to the same plan. It is sent when
 * no change came for `quiet` seconds, or `maximum` seconds after the first.
 */
export const pushWindows = {
  routine: { quiet: 60, maximum: 300 },
  personal: { quiet: 15, maximum: 60 },
  conflict: { quiet: 0, maximum: 0 },
} as const;

export interface SharedPlanOutboxEvent {
  eventID: string;
  planID: string;
  sourceKind: "operation" | "conflict";
  sourceID: string;
  actorUserID: number | null;
  eventType: string;
  i18nKey: string;
  payloadVersion: 1;
  payloadJSON: string;
  /** The reactivation in this frame carries the push for this removal. */
  inboxOnly?: boolean;
  membershipEpoch: number;
  planNotificationEpoch: number;
  createdAt: number;
}

export interface SharedPlanOutboxRecipient {
  userID: number;
  membershipNotificationEpoch: number;
}

/**
 * Run once per committed frame, before splitting the outbox into batches.
 * Renaming or repricing a purchase writes a delete followed by a create.
 * Keep both events in the inbox even when their deliveries drain separately.
 */
export function coalescePurchaseEdits(events: SharedPlanOutboxEvent[]): void {
  const removals = new Map<string, SharedPlanOutboxEvent>();
  for (const event of events) {
    const removing = event.eventType === "shared_plan.need.delete.v1";
    if (
      !removing &&
      (removals.size === 0 || event.eventType !== "shared_plan.need.create.v1")
    )
      continue;
    const envelope = JSON.parse(event.payloadJSON) as {
      payload: { wcID: number; needID: string; itemName?: string };
    };
    const { wcID, needID, itemName } = envelope.payload;
    const key = `${event.actorUserID}:${wcID}:${needID}`;
    if (removing) {
      removals.set(key, event);
      continue;
    }
    const removal = removals.get(key);
    if (!removal) continue;
    removals.delete(key);
    if (itemName === undefined) continue;
    removal.inboxOnly = true;
    // Mark the notification envelope, leaving the v1 operation payload intact.
    event.payloadJSON = JSON.stringify({ ...envelope, reactivated: true });
  }
}

export function notificationOutboxFitsBounds(
  events: readonly SharedPlanOutboxEvent[],
  recipientCount: number,
): boolean {
  if (
    !Number.isSafeInteger(recipientCount) ||
    recipientCount < 1 ||
    recipientCount > maximumNotificationAudienceMembers ||
    events.length < 1
  ) {
    return false;
  }
  return true;
}

export async function fanoutSharedPlanOutboxEvent(
  database: D1Database,
  queue: Queue<import("./push-queue").PushQueueMessage>,
  event: SharedPlanOutboxEvent,
  recipient: SharedPlanOutboxRecipient,
  nowMilliseconds = Date.now(),
): Promise<void> {
  const personal = personalAlert(event);
  const results = await runDrizzleBatch(database, [
    sql`INSERT INTO ${sharedPlanEvents} (
      id, plan_id, actor_user_id, event_type, i18n_key,
      payload_version, payload_json, created_at, source_kind,
      source_id, membership_epoch, plan_notification_epoch
    )
    SELECT ${event.eventID}, plan.id,
      (SELECT id FROM ${users} WHERE id = ${event.actorUserID}),
      ${event.eventType}, ${event.i18nKey}, ${event.payloadVersion},
      ${event.payloadJSON}, ${event.createdAt}, ${event.sourceKind},
      ${event.sourceID}, ${event.membershipEpoch},
      ${event.planNotificationEpoch}
    FROM ${sharedPlans} AS plan WHERE plan.id = ${event.planID}
    ON CONFLICT(id) DO NOTHING`,
    sql`INSERT INTO ${sharedPlanEventRecipients} (
      event_id, user_id, read_at, membership_notification_epoch,
      event_created_at
    )
    SELECT event.id, user.id, NULL,
      ${recipient.membershipNotificationEpoch}, event.created_at
    FROM ${sharedPlanEvents} AS event
    JOIN ${users} AS user ON user.id = ${recipient.userID}
    WHERE event.id = ${event.eventID}
    ON CONFLICT(event_id, user_id) DO NOTHING`,
    sql`INSERT INTO ${sharedPlanNotificationDeliveries} (
      event_id, user_id, device_id, urgency, collapse_key, status,
      plan_notification_epoch, membership_notification_epoch,
      attempt_count, available_at, lease_expires_at, apns_id,
      delivered_at, last_error, created_at, updated_at, personal
    )
    SELECT event.id, user.id, device.id,
      ${event.sourceKind === "conflict" ? "conflict" : "routine"},
      CASE WHEN ${event.sourceKind === "conflict" ? 1 : 0} OR ${personal}
        THEN NULL ELSE ${`shared-plan:${event.planID}`.slice(0, 64)} END,
      'pending', ${event.planNotificationEpoch},
      ${recipient.membershipNotificationEpoch}, 0,
      ${event.createdAt} + CASE
        WHEN ${event.sourceKind === "conflict" ? 1 : 0}
          THEN ${pushWindows.conflict.quiet}
        WHEN ${personal} THEN ${pushWindows.personal.quiet}
        ELSE ${pushWindows.routine.quiet} END,
      NULL, NULL, NULL, NULL, ${event.createdAt}, ${event.createdAt},
      ${personal}
    FROM ${sharedPlanEvents} AS event
    JOIN ${sharedPlans} AS plan ON plan.id = event.plan_id
    JOIN ${users} AS user ON user.id = ${recipient.userID}
    JOIN ${sharedPlanMembers} AS member
      ON member.plan_id = plan.id AND member.user_id = user.id
    JOIN ${pushDevices} AS device
      ON device.user_id = user.id AND device.enabled = 1
    WHERE event.id = ${event.eventID} AND user.deletion_pending_at IS NULL
      AND ${event.inboxOnly ? 0 : 1}
      AND member.revoked_at IS NULL AND plan.archived_at IS NULL
      AND (${event.actorUserID} IS NULL OR user.id <> ${event.actorUserID})
      AND plan.notification_epoch = ${event.planNotificationEpoch}
      AND member.notification_epoch = ${recipient.membershipNotificationEpoch}
    ON CONFLICT(event_id, device_id) DO NOTHING`,
  ]);
  const authoritative = await createDatabase(database)
    .select({
      plan_id: sharedPlanEvents.planID,
      source_kind: sharedPlanEvents.sourceKind,
      source_id: sharedPlanEvents.sourceID,
      event_type: sharedPlanEvents.eventType,
      i18n_key: sharedPlanEvents.i18nKey,
      payload_version: sharedPlanEvents.payloadVersion,
      payload_json: sharedPlanEvents.payloadJSON,
      membership_epoch: sharedPlanEvents.membershipEpoch,
      plan_notification_epoch: sharedPlanEvents.planNotificationEpoch,
      created_at: sharedPlanEvents.createdAt,
    })
    .from(sharedPlanEvents)
    .where(eq(sharedPlanEvents.id, event.eventID))
    .get();
  if (
    !authoritative ||
    authoritative.plan_id !== event.planID ||
    authoritative.source_kind !== event.sourceKind ||
    authoritative.source_id !== event.sourceID ||
    authoritative.event_type !== event.eventType ||
    authoritative.i18n_key !== event.i18nKey ||
    authoritative.payload_version !== event.payloadVersion ||
    authoritative.payload_json !== event.payloadJSON ||
    authoritative.membership_epoch !== event.membershipEpoch ||
    authoritative.plan_notification_epoch !== event.planNotificationEpoch ||
    authoritative.created_at !== event.createdAt
  ) {
    throw new Error("shared_plan_event_idempotency_conflict");
  }
  if ((results[2]?.meta.changes ?? 0) > 0) {
    const deliveries = await createDatabase(database)
      .select({
        id: sharedPlanNotificationDeliveries.id,
        availableAt: sharedPlanNotificationDeliveries.availableAt,
      })
      .from(sharedPlanNotificationDeliveries)
      .where(
        and(
          eq(sharedPlanNotificationDeliveries.eventID, event.eventID),
          eq(sharedPlanNotificationDeliveries.userID, recipient.userID),
          inArray(sharedPlanNotificationDeliveries.status, [
            "pending",
            "retry",
          ]),
        ),
      )
      .orderBy(asc(sharedPlanNotificationDeliveries.id));
    await enqueueSharedPlanPushDeliveries(queue, deliveries, nowMilliseconds);
  }
}

/**
 * SQL for 1 when the event is about the recipient: somebody made them a
 * buyer, or removed an item that they asked for. Reads the aliases `event`
 * and `user` of the delivery insert.
 */
function personalAlert(event: SharedPlanOutboxEvent): SQL {
  switch (event.eventType) {
    case "shared_plan.need.buyer_allocation.v1":
      return sql`(COALESCE(
        json_extract(event.payload_json, '$.payload.buyerUserID')
          = user.public_id
        AND json_extract(event.payload_json, '$.payload.quantity') > 0, 0))`;
    case "shared_plan.need.delete.v1":
      return sql`(COALESCE((
        SELECT json_extract(added.payload_json, '$.payload.requesterUserID')
        FROM ${sharedPlanEvents} AS added
        WHERE added.plan_id = event.plan_id
          AND added.source_kind = 'operation' AND added.source_id IS NOT NULL
          AND added.event_type = 'shared_plan.need.create.v1'
          AND json_extract(added.payload_json, '$.payload.needID')
            = json_extract(event.payload_json, '$.payload.needID')
        ORDER BY added.created_at DESC LIMIT 1
      ) = user.public_id, 0))`;
    default:
      return sql`0`;
  }
}
