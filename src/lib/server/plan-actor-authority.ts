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
  if (
    !frameMember ||
    frameMember.notificationEpoch !== attachment.membershipEpoch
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
 * any of its frames arrives. So a replica that is new to the server must hold
 * no change that the server lacks (`clientHeadsKnown`): otherwise its edits
 * were made without a recorded generation, possibly while the member was
 * removed, and are rejected. A known replica must be in this session's
 * generation; after a revoke and a reinstate the member uses a fresh replica.
 */
export function registerPlanActorForSession(
  attachment: SocketAttachment,
  replicaID: string,
  actorID: string,
  rows: readonly StoredPlanActor[],
  clientHeadsKnown: boolean,
): PlanActorAuthority | null {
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
      row.membership_epoch !== attachment.membershipEpoch
    )
      throw unregisteredActor();
  }
  if (existing.length > 0) return null;
  if (!clientHeadsKnown) throw unregisteredActor();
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
