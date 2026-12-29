export interface SocketAttachment {
  v: 1;
  sessionID: string;
  userID: number;
  userPublicID: string;
  planID: string;
  authVersion: number;
  /**
   * The member's `shared_plan_members.notification_epoch` when this session's
   * hello granted it authority: the membership generation of the session.
   * Every replica first seen in this session is bound to it
   * (`actor_registry.membership_epoch`), and the session ends once the member
   * is in another generation, so a revoke and a reinstate during the session
   * can never re-admit it.
   */
  membershipEpoch: number;
  /**
   * The membership generation that the device presented on the upgrade
   * (`X-ComiNavi-Membership-Generation`): the generation that it stored with
   * its replica when the replica got edit authority. A replica with no
   * `actor_registry` row is bound only when it equals `membershipEpoch`, so
   * edits made under an older generation (for example while the member was
   * removed) are never admitted under a later one. Absent for clients that
   * do not present one, and in attachments serialized before this field.
   */
  presentedGeneration?: number;
  // Older Workers store a boolean and treat any truthy value as guarded.
  replacement?:
    | boolean
    | {
        startedAt: number;
        sameSlot: boolean;
        acknowledged?: boolean;
      };
}

export const membershipGenerationHeader = "X-ComiNavi-Membership-Generation";

/**
 * Parses a presented membership generation: undefined when absent, null when
 * present but not a canonical positive safe integer.
 */
export function parsePresentedMembershipGeneration(
  value: string | null | undefined,
): number | undefined | null {
  if (value === null || value === undefined) return undefined;
  if (!/^[1-9][0-9]*$/.test(value)) return null;
  const generation = Number(value);
  return Number.isSafeInteger(generation) ? generation : null;
}

export interface SyncEnvelope {
  v: 1;
  type: "sync";
  planID: string;
  sessionID: string;
  replicaID: string;
  actorID: string;
  seq: number;
  frameID: string;
  payload: string;
}

export interface SyncFrameReceipt {
  sessionID: string;
  seq: number;
  payloadHash: string;
}

export class SyncProtocolError extends Error {
  constructor(
    readonly code:
      | "frame_receipt_violation"
      | "sync_sequence_violation"
      | "sync_authority_changed",
  ) {
    super(code);
  }
}

export function planSyncErrorEnvelope(
  code: string,
  details?: Readonly<Record<string, unknown>>,
): {
  v: 1;
  type: "error";
  code: string;
  message: string;
  retryable: boolean;
  details?: Readonly<Record<string, unknown>>;
} {
  return {
    v: 1,
    type: "error",
    code,
    message: syncErrorMessage(code),
    // Start a new hello for lost session state or interrupted server work
    // and generate new frames from its durable document. A changed receipt,
    // actor or rejected operation still requires separate recovery.
    retryable:
      code === "sync_session_missing" ||
      code === "sync_sequence_violation" ||
      code === "sync_temporarily_unavailable" ||
      code === "sync_authority_changed",
    ...(details ? { details } : {}),
  };
}

function syncErrorMessage(code: string): string {
  switch (code) {
    case "sync_temporarily_unavailable":
    case "sync_authority_changed":
      return "The server could not confirm this sync. Reconnect to check saved changes.";
    case "invalid_plan_operation":
      return "One or more saved changes could not be verified. They remain available on this device for export or recovery.";
    case "invalid_plan_document":
      return "This saved plan copy is not compatible with the server. The local copy remains available for export.";
    case "unregistered_plan_actor":
      return "This editing session is no longer authorized. Reopen the plan to start a new session.";
    case "plan_compaction_required":
      return "This plan has reached its retained-history limit. Export or rebuild the local copy before syncing again.";
    case "plan_sync_backlog_limit":
      // Kept stable because this exact envelope is part of the frozen v1
      // transport/backlog interoperability fixture.
      return "The sync session cannot continue.";
    case "membership_revoked":
    case "plan_membership_required":
      return "Your access to this plan has changed. Unsynced local changes remain available for export.";
    case "role_changed":
    case "owner_required":
    case "plan_archived":
      return "Your editing access changed. Reload the plan before making more changes.";
    default:
      return "The sync session ended safely. Reopen the plan to try again.";
  }
}

export function classifySyncFrame(
  envelope: SyncEnvelope,
  payloadHash: string,
  expectedSequence: number,
  receipt: SyncFrameReceipt | null,
): "new" | "duplicate" {
  if (receipt) {
    if (
      receipt.sessionID !== envelope.sessionID ||
      receipt.seq !== envelope.seq ||
      receipt.payloadHash !== payloadHash
    ) {
      throw new SyncProtocolError("frame_receipt_violation");
    }
    return "duplicate";
  }
  if (envelope.seq !== expectedSequence)
    throw new SyncProtocolError("sync_sequence_violation");
  return "new";
}

export function parseSyncEnvelope(
  value: string,
  attachment: Pick<SocketAttachment, "planID" | "sessionID">,
): SyncEnvelope {
  const parsed: unknown = JSON.parse(value);
  if (!isRecord(parsed)) throw new Error("Invalid sync envelope.");
  const planID = canonicalUUID(parsed.planID);
  const sessionID = canonicalUUID(parsed.sessionID);
  const replicaID = canonicalUUID(parsed.replicaID);
  const frameID = canonicalUUID(parsed.frameID);
  const actorID = typeof parsed.actorID === "string" ? parsed.actorID : "";
  if (
    parsed.v !== 1 ||
    parsed.type !== "sync" ||
    planID !== attachment.planID ||
    sessionID !== attachment.sessionID ||
    replicaID === null ||
    frameID === null ||
    !/^[0-9a-f]{16,128}$/.test(actorID) ||
    !Number.isSafeInteger(parsed.seq) ||
    Number(parsed.seq) < 1 ||
    typeof parsed.payload !== "string" ||
    parsed.payload.length > 1400 * 1024
  ) {
    throw new Error("Invalid sync envelope.");
  }
  return {
    v: 1,
    type: "sync",
    planID,
    sessionID,
    replicaID,
    actorID,
    seq: Number(parsed.seq),
    frameID,
    payload: parsed.payload,
  };
}

export function isCanonicalSyncUUID(value: unknown): value is string {
  return canonicalUUID(value) !== null;
}

export const replacementWaitMs = 25_000;
const contestedWaitMs = 120_000;

/** Sessions are in creation order. A natural refill starts a fresh window. */
export function planSessionAdmission(
  sessions: ReadonlyArray<Pick<SocketAttachment, "userID" | "replacement">>,
  userID: number,
  now = Date.now(),
): "accept" | "replaceOldest" | "replaceNewest" | "reject" {
  const own = sessions.filter((session) => session.userID === userID);
  if (own.length < 5) return sessions.length < 100 ? "accept" : "reject";

  // A clean reply proves only that the previous peer was reachable.
  // Reuse that slot to avoid rotating the other four healthy phones.
  const last = own.at(-1)?.replacement;
  if (typeof last === "object") {
    const wait =
      last.sameSlot && last.acknowledged ? contestedWaitMs : replacementWaitMs;
    if (now < last.startedAt + wait) return "reject";
    if (last.acknowledged) return "replaceNewest";
  }
  return "replaceOldest";
}

function canonicalUUID(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    value,
  )
    ? value
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
