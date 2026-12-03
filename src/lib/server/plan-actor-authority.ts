import { PlanDocumentError, type PlanActorAuthority } from "./plan-document";
import type { PlanSyncAuthoritySnapshot } from "./plan-sync-authority";
import type { SocketAttachment } from "./sync-protocol";

export interface StoredPlanActor {
  actor_id: string;
  user_id: number;
  user_public_id: string;
  replica_id: string;
  auth_version: number;
  membership_epoch: number;
}

export function preparePlanActorAuthorities(
  attachment: SocketAttachment,
  replicaID: string,
  actorID: string,
  snapshot: PlanSyncAuthoritySnapshot,
  rows: readonly StoredPlanActor[],
): {
  actors: Map<string, PlanActorAuthority>;
  actorBinding: PlanActorAuthority;
} {
  const frameMember = snapshot.members.find(
    (member) =>
      member.userID === attachment.userID &&
      member.userPublicID === attachment.userPublicID &&
      member.authVersion === attachment.authVersion,
  );
  // The frame belongs to the session's membership generation. A content
  // frame is never admitted under a later generation (revoke + reinstate).
  // The device's presented generation (the one stored with its replica) must
  // be the generation that the edit is admitted under.
  if (
    !frameMember ||
    frameMember.notificationEpoch !== attachment.membershipEpoch ||
    (attachment.presentedGeneration !== undefined &&
      attachment.presentedGeneration !== frameMember.notificationEpoch)
  )
    throw unregisteredActor();
  const existingActor = rows.find((row) => row.actor_id === actorID);
  const existingReplica = rows.find(
    (row) => row.user_id === attachment.userID && row.replica_id === replicaID,
  );
  if (
    (existingActor &&
      (existingActor.user_id !== attachment.userID ||
        existingActor.user_public_id !== attachment.userPublicID ||
        existingActor.replica_id !== replicaID ||
        existingActor.membership_epoch !== frameMember.notificationEpoch)) ||
    (existingReplica &&
      (existingReplica.actor_id !== actorID ||
        existingReplica.membership_epoch !== frameMember.notificationEpoch))
  ) {
    throw unregisteredActor();
  }
  const actorBinding: PlanActorAuthority = {
    actorID,
    userID: attachment.userID,
    userPublicID: attachment.userPublicID,
    replicaID,
    authVersion: attachment.authVersion,
    membershipEpoch: frameMember.notificationEpoch,
  };
  const actors = new Map<string, PlanActorAuthority>();
  for (const row of rows) {
    const member = snapshot.members.find(
      (candidate) =>
        candidate.userID === row.user_id &&
        candidate.userPublicID === row.user_public_id &&
        candidate.authVersion === row.auth_version &&
        candidate.notificationEpoch === row.membership_epoch,
    );
    if (member) {
      actors.set(row.actor_id, {
        actorID: row.actor_id,
        userID: row.user_id,
        userPublicID: row.user_public_id,
        replicaID: row.replica_id,
        authVersion: row.auth_version,
        membershipEpoch: row.membership_epoch,
      });
    }
  }
  actors.set(actorID, actorBinding);
  return { actors, actorBinding };
}

/**
 * Binds the frame's replica and actor to the session's membership generation
 * the first time the Durable Object sees them, on any frame, not only on a
 * content change. Returns the binding to store, or null when the stored
 * binding already matches.
 *
 * A replica can edit offline as soon as a hello grants it authority, before
 * any of its frames arrives, so the server cannot tell from the frame when its
 * edits were made. The device therefore presents the generation that it
 * stored with the replica (`attachment.presentedGeneration`), and a new
 * replica is bound only when that is the session's generation. A stale
 * generation means the member was revoked (and possibly reinstated) since the
 * replica got authority; its edits are rejected and the device rotates to a
 * fresh replica. A known replica must be in this session's generation and
 * match a presented generation.
 *
 * A client that presents no generation is bound to the session's generation
 * (the legacy behavior, which leaves the offline route of finding F1 open)
 * until `requirePresentedGeneration`
 * (`COMINAVI_SYNC_REQUIRE_MEMBERSHIP_GENERATION`) is switched on.
 */
export function registerPlanActorForSession(
  attachment: SocketAttachment,
  replicaID: string,
  actorID: string,
  rows: readonly StoredPlanActor[],
  requirePresentedGeneration: boolean,
): PlanActorAuthority | null {
  const presented = attachment.presentedGeneration;
  const existing = rows.filter(
    (row) =>
      row.actor_id === actorID ||
      (row.user_id === attachment.userID && row.replica_id === replicaID),
  );
  for (const row of existing) {
    if (
      row.actor_id !== actorID ||
      row.user_id !== attachment.userID ||
      row.user_public_id !== attachment.userPublicID ||
      row.replica_id !== replicaID ||
      row.membership_epoch !== attachment.membershipEpoch ||
      (presented !== undefined && row.membership_epoch !== presented)
    )
      throw unregisteredActor();
  }
  if (existing.length > 0) return null;
  if (
    presented === undefined
      ? requirePresentedGeneration
      : presented !== attachment.membershipEpoch
  )
    throw unregisteredActor();
  return {
    actorID,
    userID: attachment.userID,
    userPublicID: attachment.userPublicID,
    replicaID,
    authVersion: attachment.authVersion,
    membershipEpoch: attachment.membershipEpoch,
  };
}

function unregisteredActor(): PlanDocumentError {
  return new PlanDocumentError("unregistered_plan_actor");
}
