import * as Sentry from "@sentry/cloudflare";
import { and, eq, exists, gt, inArray, isNull, sql } from "drizzle-orm";
import { createDatabase } from "../db/client";
import { runDrizzleBatch } from "../db/batch";
import {
  authLogoutReceipts,
  authRefreshTokens,
  notificationDeliveries,
  pushDevices,
  sharedPlanNotificationDeliveries,
  users,
} from "../db/schema";
import { AuthenticationError, issueCominaviJWT } from "./cominavi-auth";
import { loadUserProfile } from "./users";
import type { CominaviIdentity } from "./cominavi-auth";
import type { CominaviTokenIdentity } from "./cominavi-auth";
import { parseCanonicalRequestID } from "./request-id";
import { ServiceError } from "./service-error";

const refreshLifetimeSeconds = 30 * 24 * 60 * 60;

/**
 * Lost-response recovery for refresh rotation.
 *
 * A rotation is committed before its response travels to the client. If the
 * response is lost, the client still holds only the consumed token. Without
 * recovery its next refresh is indistinguishable from token theft and revokes
 * the family. With recovery, the consumed token stays redeemable while both
 * conditions hold: nobody has ever presented its successor, and no more than
 * `windowSeconds` have passed since the token was first consumed.
 */
export interface RefreshRecoveryPolicy {
  windowSeconds: number;
}

export const maximumRefreshRecoveryWindowSeconds = 7 * 24 * 60 * 60;

export interface RefreshRecoveryEnvironment {
  COMINAVI_REFRESH_RECOVERY_ENABLED?: string;
  COMINAVI_REFRESH_RECOVERY_WINDOW_SECONDS?: string;
}

/**
 * Reads the recovery policy from the Worker environment. Recovery is on only
 * when the switch is exactly `true` and the window is a whole number of seconds
 * from 1 to the maximum. Everything else, absent variables included, gives the
 * strict behaviour.
 */
export function refreshRecoveryPolicy(
  env: RefreshRecoveryEnvironment,
): RefreshRecoveryPolicy | null {
  if (env.COMINAVI_REFRESH_RECOVERY_ENABLED !== "true") return null;
  const configured = env.COMINAVI_REFRESH_RECOVERY_WINDOW_SECONDS ?? "";
  if (!/^[1-9][0-9]{0,11}$/.test(configured)) return null;
  const windowSeconds = Number(configured);
  return windowSeconds <= maximumRefreshRecoveryWindowSeconds
    ? { windowSeconds }
    : null;
}

export type RefreshRevocationReason =
  /** The token was issued before the user's current auth epoch. */
  | "stale_auth_epoch"
  /** A consumed token was presented while recovery is off. */
  | "reused"
  /** The consumed token has no successor: a recovery superseded it, or its
   * family was already revoked. */
  | "no_successor"
  /** Somebody presented the successor. Two parties hold the family. */
  | "successor_used"
  /** The successor was consumed by a revocation, a logout or a deletion. */
  | "successor_revoked"
  /** The successor is unused, but the recovery window has passed. */
  | "outside_window"
  /** A logout presented the consumed token without other authority. */
  | "refused_logout"
  /** Another request changed the family between the read and the write. */
  | "lost_race";

/**
 * Operational signal for refresh anomalies. It never contains a token, a
 * token hash or a family identifier.
 */
export type RefreshAuditEvent =
  | {
      event: "auth_refresh_recovered";
      userID: number;
      secondsSinceRotation: number;
      windowSeconds: number;
    }
  | {
      event: "auth_refresh_family_revoked";
      userID: number;
      reason: RefreshRevocationReason;
      secondsSinceRotation?: number;
    };

export interface RotateSessionOptions {
  /** `null` or absent: strict single-use rotation without recovery. */
  recovery?: RefreshRecoveryPolicy | null;
  audit?: (event: RefreshAuditEvent) => void;
}

/** Writes one line to Workers Logs and one structured log to Sentry. */
export function reportRefreshAuditEvent(event: RefreshAuditEvent): void {
  try {
    const { event: name, userID: _userID, ...attributes } = event;
    console.warn(JSON.stringify({ event: name, ...attributes }));
    if (import.meta.env?.PROD) {
      Sentry.logger.warn(name, attributes);
    }
  } catch {
    // Telemetry must never change the answer of an authentication request.
  }
}

export interface SessionResponse {
  tokenType: "Bearer";
  authVersion: number;
  accessToken: string;
  expiresAt: string;
  refreshToken: string;
  refreshExpiresAt: string;
  user: Awaited<ReturnType<typeof loadUserProfile>>;
}

export interface LogoutReceipt {
  requestId: string;
  replayed: boolean;
  authVersion: number;
}

export interface LogoutRequest {
  requestID: string;
  refreshToken: string;
}

export interface PreparedSession {
  response: SessionResponse;
  tokenHash: string;
  familyID: string;
  authVersion: number;
  refreshExpiresAt: number;
  createdAt: number;
}

export async function createSession(
  database: D1Database,
  identity: CominaviIdentity,
  jwtSecret: string,
  nowMilliseconds = Date.now(),
): Promise<SessionResponse> {
  const prepared = await prepareSession(
    database,
    identity,
    jwtSecret,
    nowMilliseconds,
  );
  await insertPreparedSessionStatement(database, identity, prepared).run();
  return prepared.response;
}

export async function prepareSession(
  database: D1Database,
  identity: CominaviIdentity,
  jwtSecret: string,
  nowMilliseconds = Date.now(),
): Promise<PreparedSession> {
  return prepareSessionForUser(
    identity,
    await loadUserProfile(database, identity.userID),
    jwtSecret,
    nowMilliseconds,
  );
}

export async function prepareSessionForUser(
  identity: CominaviIdentity,
  user: Awaited<ReturnType<typeof loadUserProfile>>,
  jwtSecret: string,
  nowMilliseconds = Date.now(),
): Promise<PreparedSession> {
  const createdAt = Math.floor(nowMilliseconds / 1_000);
  const refreshToken = randomToken(32);
  const tokenHash = await sha256Hex(refreshToken);
  const familyID = crypto.randomUUID();
  const refreshExpiresAt = createdAt + refreshLifetimeSeconds;
  const access = await issueCominaviJWT(identity, jwtSecret, nowMilliseconds);
  return {
    response: {
      tokenType: "Bearer",
      authVersion: identity.authVersion,
      accessToken: access.token,
      expiresAt: access.expiresAt,
      refreshToken,
      refreshExpiresAt: new Date(refreshExpiresAt * 1_000).toISOString(),
      user,
    },
    tokenHash,
    familyID,
    authVersion: identity.authVersion,
    refreshExpiresAt,
    createdAt,
  };
}

export function insertPreparedSessionStatement(
  database: D1Database,
  identity: CominaviIdentity,
  prepared: PreparedSession,
) {
  return createDatabase(database).insert(authRefreshTokens).values({
    tokenHash: prepared.tokenHash,
    userID: identity.userID,
    familyID: prepared.familyID,
    authVersion: prepared.authVersion,
    expiresAt: prepared.refreshExpiresAt,
    consumedAt: null,
    replacedByHash: null,
    createdAt: prepared.createdAt,
  });
}

/**
 * With recovery on, a request that loses a race reads the family again and
 * is judged like a request that arrived after the winner. This is the case
 * when a stalled connection delivers an abandoned refresh and its retries
 * together. A request that loses this many races in a row revokes the family.
 */
const maximumRotationAttempts = 5;

export async function rotateSession(
  database: D1Database,
  refreshToken: string,
  jwtSecret: string,
  nowMilliseconds = Date.now(),
  options: RotateSessionOptions = {},
): Promise<SessionResponse> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(refreshToken)) throw invalidRefreshToken();
  const now = Math.floor(nowMilliseconds / 1_000);
  const oldHash = await sha256Hex(refreshToken);
  const db = createDatabase(database);
  const recovery = options.recovery ?? null;
  const audit = options.audit ?? (() => {});
  // Without recovery there is one attempt, and a lost race revokes the family.
  const attempts = recovery ? maximumRotationAttempts : 1;

  for (let attempt = 1; ; attempt += 1) {
    const existing = await db
      .select({
        userID: authRefreshTokens.userID,
        publicID: users.publicID,
        authVersion: sql<number>`${users.authVersion}`.as(
          "current_auth_version",
        ),
        familyID: authRefreshTokens.familyID,
        issuedAuthVersion: sql<number>`${authRefreshTokens.authVersion}`.as(
          "issued_auth_version",
        ),
        expiresAt: authRefreshTokens.expiresAt,
        consumedAt: authRefreshTokens.consumedAt,
      })
      .from(authRefreshTokens)
      .innerJoin(users, eq(users.id, authRefreshTokens.userID))
      .where(eq(authRefreshTokens.tokenHash, oldHash))
      .get();
    if (!existing || existing.expiresAt <= now) {
      throw invalidRefreshToken();
    }
    const identity: CominaviIdentity = {
      subject: existing.publicID,
      userID: existing.userID,
      authVersion: existing.authVersion,
    };
    const secondsSinceRotation =
      existing.consumedAt === null
        ? undefined
        : Math.max(0, now - existing.consumedAt);

    let issued: { nextToken: string; nextExpiresAt: number } | undefined;
    let refusal: RefreshRevocationReason;
    if (existing.issuedAuthVersion !== existing.authVersion) {
      refusal = "stale_auth_epoch";
    } else if (existing.consumedAt === null) {
      issued = await rotateUnusedToken(database, oldHash, now);
      refusal = "lost_race";
    } else if (!recovery) {
      refusal = "reused";
    } else {
      const outcome = await recoverLostRotation(
        database,
        oldHash,
        now,
        recovery,
      );
      if ("nextToken" in outcome) {
        issued = outcome;
        audit({
          event: "auth_refresh_recovered",
          userID: existing.userID,
          secondsSinceRotation: secondsSinceRotation ?? 0,
          windowSeconds: recovery.windowSeconds,
        });
      }
      refusal = "reason" in outcome ? outcome.reason : "lost_race";
    }
    if (issued) {
      return buildSessionResponse(
        database,
        identity,
        jwtSecret,
        issued.nextToken,
        issued.nextExpiresAt,
        nowMilliseconds,
      );
    }
    if (refusal === "lost_race" && attempt < attempts) continue;

    // A rotation that committed meanwhile can have a `created_at` after `now`,
    // and the table refuses a `consumed_at` before `created_at`.
    await db
      .update(authRefreshTokens)
      .set({
        consumedAt: sql`coalesce(${authRefreshTokens.consumedAt}, max(${now}, ${authRefreshTokens.createdAt}))`,
      })
      .where(eq(authRefreshTokens.familyID, existing.familyID))
      .run();
    audit({
      event: "auth_refresh_family_revoked",
      userID: existing.userID,
      reason: refusal,
      ...(secondsSinceRotation === undefined ? {} : { secondsSinceRotation }),
    });
    throw invalidRefreshToken();
  }
}

/**
 * First use of a token: consumes it and inserts its successor in one batch.
 * Returns nothing when another request consumed the token first.
 */
async function rotateUnusedToken(
  database: D1Database,
  oldHash: string,
  now: number,
): Promise<{ nextToken: string; nextExpiresAt: number } | undefined> {
  const db = createDatabase(database);
  const nextToken = randomToken(32);
  const nextHash = await sha256Hex(nextToken);
  const nextExpiresAt = now + refreshLifetimeSeconds;
  const successor = db
    .select({
      tokenHash: sql<string>`${nextHash}`.as("token_hash"),
      userID: authRefreshTokens.userID,
      familyID: authRefreshTokens.familyID,
      authVersion: authRefreshTokens.authVersion,
      expiresAt: sql<number>`${nextExpiresAt}`.as("expires_at"),
      consumedAt: sql<null>`NULL`.as("consumed_at"),
      replacedByHash: sql<null>`NULL`.as("replaced_by_hash"),
      createdAt: sql<number>`${now}`.as("created_at"),
    })
    .from(authRefreshTokens)
    .where(
      and(
        eq(authRefreshTokens.tokenHash, oldHash),
        eq(authRefreshTokens.consumedAt, now),
        eq(authRefreshTokens.replacedByHash, nextHash),
      ),
    );
  const results = await db.batch([
    db
      .update(authRefreshTokens)
      .set({ consumedAt: now, replacedByHash: nextHash })
      .where(
        and(
          eq(authRefreshTokens.tokenHash, oldHash),
          isNull(authRefreshTokens.consumedAt),
          gt(authRefreshTokens.expiresAt, now),
        ),
      ),
    db.insert(authRefreshTokens).select(successor),
  ]);
  if (results.some((result) => (result.meta.changes ?? 0) !== 1)) {
    return undefined;
  }
  return { nextToken, nextExpiresAt };
}

/**
 * Replaces the never-presented successor of a consumed token.
 *
 * The presented token keeps its `consumed_at` and now points at a new
 * successor. The lost successor is consumed without a successor of its own,
 * so a later use of it is reuse and revokes the family. The family stays one
 * chain with at most one usable token.
 *
 * The first statement holds every condition of the recovery, so D1's
 * transactional batch decides a race: a concurrent recovery changes
 * `replaced_by_hash`, a concurrent rotation of the successor consumes it,
 * and a logout, deletion or revocation consumes it or advances the epoch.
 * The two other statements apply only when the first one did. The read
 * before the batch only selects the refusal reason.
 */
async function recoverLostRotation(
  database: D1Database,
  presentedHash: string,
  now: number,
  policy: RefreshRecoveryPolicy,
): Promise<
  | { nextToken: string; nextExpiresAt: number }
  | { reason: RefreshRevocationReason }
> {
  const state = await createDatabase(database).get<{
    consumed_at: number;
    lost_hash: string | null;
    lost_found: number;
    lost_consumed_at: number | null;
    lost_replaced_by_hash: string | null;
  }>(sql`SELECT presented.consumed_at AS consumed_at,
                presented.replaced_by_hash AS lost_hash,
                lost.token_hash IS NOT NULL AS lost_found,
                lost.consumed_at AS lost_consumed_at,
                lost.replaced_by_hash AS lost_replaced_by_hash
         FROM auth_refresh_tokens AS presented
         LEFT JOIN auth_refresh_tokens AS lost
           ON lost.token_hash = presented.replaced_by_hash
          AND lost.family_id = presented.family_id
          AND lost.user_id = presented.user_id
         WHERE presented.token_hash = ${presentedHash}`);
  if (!state || state.lost_hash === null || !state.lost_found) {
    return { reason: "no_successor" };
  }
  if (state.lost_replaced_by_hash !== null) return { reason: "successor_used" };
  if (state.lost_consumed_at !== null) return { reason: "successor_revoked" };
  const earliestRotation = now - policy.windowSeconds;
  if (state.consumed_at < earliestRotation) return { reason: "outside_window" };

  const lostHash = state.lost_hash;
  const nextToken = randomToken(32);
  const nextHash = await sha256Hex(nextToken);
  const nextExpiresAt = now + refreshLifetimeSeconds;
  const results = await runDrizzleBatch(database, [
    sql`UPDATE auth_refresh_tokens
        SET replaced_by_hash = ${nextHash}
        WHERE token_hash = ${presentedHash}
          AND consumed_at IS NOT NULL
          AND consumed_at >= ${earliestRotation}
          AND expires_at > ${now}
          AND replaced_by_hash = ${lostHash}
          AND auth_version = (
            SELECT account.auth_version FROM users AS account
            WHERE account.id = auth_refresh_tokens.user_id
              AND account.deletion_pending_at IS NULL
          )
          AND EXISTS (
            SELECT 1 FROM auth_refresh_tokens AS lost
            WHERE lost.token_hash = ${lostHash}
              AND lost.family_id = auth_refresh_tokens.family_id
              AND lost.user_id = auth_refresh_tokens.user_id
              AND lost.auth_version = auth_refresh_tokens.auth_version
              AND lost.consumed_at IS NULL
              AND lost.replaced_by_hash IS NULL
          )`,
    sql`UPDATE auth_refresh_tokens
        SET consumed_at = max(${now}, created_at)
        WHERE token_hash = ${lostHash}
          AND consumed_at IS NULL
          AND replaced_by_hash IS NULL
          AND EXISTS (
            SELECT 1 FROM auth_refresh_tokens AS presented
            WHERE presented.token_hash = ${presentedHash}
              AND presented.replaced_by_hash = ${nextHash}
          )`,
    sql`INSERT INTO auth_refresh_tokens (
          token_hash, user_id, family_id, auth_version, expires_at,
          consumed_at, replaced_by_hash, created_at
        )
        SELECT ${nextHash}, user_id, family_id, auth_version,
               ${nextExpiresAt}, NULL, NULL, ${now}
        FROM auth_refresh_tokens
        WHERE token_hash = ${presentedHash}
          AND replaced_by_hash = ${nextHash}`,
  ]);
  if (results.some((result) => (result.meta.changes ?? 0) !== 1)) {
    return { reason: "lost_race" };
  }
  return { nextToken, nextExpiresAt };
}

async function buildSessionResponse(
  database: D1Database,
  identity: CominaviIdentity,
  jwtSecret: string,
  refreshToken: string,
  refreshExpiresAt: number,
  nowMilliseconds: number,
): Promise<SessionResponse> {
  const [access, user] = await Promise.all([
    issueCominaviJWT(identity, jwtSecret, nowMilliseconds),
    loadUserProfile(database, identity.userID),
  ]);
  return {
    tokenType: "Bearer",
    authVersion: identity.authVersion,
    accessToken: access.token,
    expiresAt: access.expiresAt,
    refreshToken,
    refreshExpiresAt: new Date(refreshExpiresAt * 1_000).toISOString(),
    user,
  };
}

export function parseLogoutRequest(value: unknown): LogoutRequest {
  if (
    typeof value !== "object" ||
    value === null ||
    !("requestId" in value) ||
    !("refreshToken" in value) ||
    typeof value.refreshToken !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(value.refreshToken)
  ) {
    throw new ServiceError(
      "invalid_logout_request",
      400,
      "requestId and the current refresh token are required.",
    );
  }
  return {
    requestID: parseCanonicalRequestID(value.requestId),
    refreshToken: value.refreshToken,
  };
}

/**
 * Advances the account epoch once and consumes every refresh family. The
 * predecessor access JWT is only a signed subject/epoch binding here; a new
 * logout additionally requires either an unexpired access JWT or the exact
 * still-live refresh token. Receipt replay is checked first and grants no
 * access authority.
 */
export async function logoutSession(
  database: D1Database,
  tokenIdentity: CominaviTokenIdentity,
  input: LogoutRequest,
  receiptKey: string,
  accessTokenIsLive: boolean,
  nowMilliseconds = Date.now(),
  audit: (event: RefreshAuditEvent) => void = () => {},
): Promise<{ receipt: LogoutReceipt }> {
  const now = Math.floor(nowMilliseconds / 1_000);
  const refreshHash = await sha256Hex(input.refreshToken);
  const payloadHash = await sha256Hex(
    JSON.stringify({ v: 1, refreshTokenHash: refreshHash }),
  );
  const subjectDigest = await keyedLogoutSubjectDigest(
    tokenIdentity.subject,
    receiptKey,
  );
  const replay = await loadLogoutReceipt(
    database,
    tokenIdentity,
    input.requestID,
    payloadHash,
    subjectDigest,
  );
  if (replay) return { receipt: replay };

  const db = createDatabase(database);
  const liveRefresh = db
    .select({ value: sql`1` })
    .from(authRefreshTokens)
    .where(
      and(
        eq(authRefreshTokens.tokenHash, refreshHash),
        eq(authRefreshTokens.userID, users.id),
        eq(authRefreshTokens.authVersion, tokenIdentity.authVersion),
        isNull(authRefreshTokens.consumedAt),
        gt(authRefreshTokens.expiresAt, now),
      ),
    );
  const authority = await db
    .select({
      id: users.id,
      authVersion: users.authVersion,
      refreshIsLive: sql<number>`cast(${exists(liveRefresh)} as integer)`,
    })
    .from(users)
    .where(
      and(
        eq(users.publicID, tokenIdentity.subject),
        eq(users.authVersion, tokenIdentity.authVersion),
        isNull(users.deletionPendingAt),
      ),
    )
    .get();
  if (!authority || (!accessTokenIsLive && authority.refreshIsLive !== 1)) {
    if (authority) {
      // A consumed token is no logout authority, but its owner wants out, and
      // the client does not present it to the refresh route again. End its
      // family here, so that no recovery and no other holder outlives this.
      const revoked = await db.run(sql`UPDATE auth_refresh_tokens
        SET consumed_at = max(${now}, created_at)
        WHERE consumed_at IS NULL
          AND family_id = (
            SELECT presented.family_id FROM auth_refresh_tokens AS presented
            WHERE presented.token_hash = ${refreshHash}
              AND presented.user_id = ${authority.id}
              AND presented.auth_version = ${tokenIdentity.authVersion}
          )`);
      // The client repeats a refused logout; only the first one ends anything.
      if ((revoked.meta.changes ?? 0) > 0) {
        audit({
          event: "auth_refresh_family_revoked",
          userID: authority.id,
          reason: "refused_logout",
        });
      }
    }
    throw invalidLogoutCredentials();
  }

  const resultAuthVersion = tokenIdentity.authVersion + 1;
  const committedFence = db
    .select({ value: sql`1` })
    .from(users)
    .where(
      and(
        eq(users.id, authority.id),
        eq(users.authVersion, resultAuthVersion),
        eq(users.lastAuthFenceRequestID, input.requestID),
        eq(users.lastAuthFencePayloadHash, payloadHash),
      ),
    );
  const receiptSource = db
    .select({
      requestID: sql<string>`${input.requestID}`.as("request_id"),
      payloadHash: sql<string>`${payloadHash}`.as("payload_hash"),
      subjectDigest: sql<string>`${subjectDigest}`.as("subject_digest"),
      originalAuthVersion: sql<number>`${tokenIdentity.authVersion}`.as(
        "original_auth_version",
      ),
      resultAuthVersion: sql<number>`${resultAuthVersion}`.as(
        "result_auth_version",
      ),
      refreshTokenHash: sql<string>`${refreshHash}`.as("refresh_token_hash"),
      createdAt: sql<number>`${now}`.as("created_at"),
    })
    .from(users)
    .where(
      and(
        eq(users.id, authority.id),
        eq(users.publicID, tokenIdentity.subject),
        eq(users.authVersion, resultAuthVersion),
        eq(users.lastAuthFenceRequestID, input.requestID),
        eq(users.lastAuthFencePayloadHash, payloadHash),
      ),
    );
  await runDrizzleBatch(database, [
    db
      .update(users)
      .set({
        authVersion: resultAuthVersion,
        lastAuthFencedAt: now,
        lastAuthFenceRequestID: input.requestID,
        lastAuthFencePayloadHash: payloadHash,
        updatedAt: now,
      })
      .where(
        and(
          eq(users.id, authority.id),
          eq(users.publicID, tokenIdentity.subject),
          eq(users.authVersion, tokenIdentity.authVersion),
          isNull(users.deletionPendingAt),
        ),
      ),
    db
      .update(authRefreshTokens)
      .set({
        consumedAt: sql`coalesce(${authRefreshTokens.consumedAt}, ${now})`,
      })
      .where(
        and(eq(authRefreshTokens.userID, authority.id), exists(committedFence)),
      ),
    db
      .update(pushDevices)
      .set({ enabled: 0, invalidatedAt: now, updatedAt: now })
      .where(and(eq(pushDevices.userID, authority.id), exists(committedFence))),
    db
      .update(notificationDeliveries)
      .set({
        status: "suppressed",
        leaseExpiresAt: null,
        lastError: "account_logged_out",
        updatedAt: now,
      })
      .where(
        and(
          eq(notificationDeliveries.userID, authority.id),
          inArray(notificationDeliveries.status, [
            "pending",
            "processing",
            "retry",
          ]),
          exists(committedFence),
        ),
      ),
    db
      .update(sharedPlanNotificationDeliveries)
      .set({
        status: "suppressed",
        leaseExpiresAt: null,
        lastError: "account_logged_out",
        updatedAt: now,
      })
      .where(
        and(
          eq(sharedPlanNotificationDeliveries.userID, authority.id),
          inArray(sharedPlanNotificationDeliveries.status, [
            "pending",
            "processing",
            "retry",
          ]),
          exists(committedFence),
        ),
      ),
    db.insert(authLogoutReceipts).select(receiptSource).onConflictDoNothing(),
    sql`INSERT OR IGNORE INTO auth_logout_atomic_assertions (
           request_id, committed, created_at
         ) VALUES (
           ${input.requestID},
           CASE WHEN EXISTS (
             SELECT 1 FROM auth_logout_receipts AS receipt
             WHERE receipt.request_id = ${input.requestID}
               AND receipt.payload_hash = ${payloadHash}
               AND receipt.original_auth_version = ${tokenIdentity.authVersion}
               AND receipt.result_auth_version = ${resultAuthVersion}
               AND receipt.subject_digest = ${subjectDigest}
           ) THEN 1 ELSE 0 END,
           ${now}
         )`,
  ]);

  const committed = await loadLogoutReceipt(
    database,
    tokenIdentity,
    input.requestID,
    payloadHash,
    subjectDigest,
  );
  if (!committed) throw invalidLogoutCredentials();
  return { receipt: { ...committed, replayed: false } };
}

async function loadLogoutReceipt(
  database: D1Database,
  identity: CominaviTokenIdentity,
  requestID: string,
  payloadHash: string,
  subjectDigest: string,
): Promise<LogoutReceipt | null> {
  const row = await createDatabase(database)
    .select({
      payloadHash: authLogoutReceipts.payloadHash,
      subjectDigest: authLogoutReceipts.subjectDigest,
      originalAuthVersion: authLogoutReceipts.originalAuthVersion,
      resultAuthVersion: authLogoutReceipts.resultAuthVersion,
    })
    .from(authLogoutReceipts)
    .where(eq(authLogoutReceipts.requestID, requestID))
    .get();
  if (!row) return null;
  if (
    row.payloadHash !== payloadHash ||
    row.subjectDigest !== subjectDigest ||
    row.originalAuthVersion !== identity.authVersion
  ) {
    throw new ServiceError(
      "idempotency_conflict",
      409,
      "requestId was already used with a different logout request.",
    );
  }
  return {
    requestId: requestID,
    replayed: true,
    authVersion: row.resultAuthVersion,
  };
}

async function keyedLogoutSubjectDigest(
  subject: string,
  receiptKey: string,
): Promise<string> {
  let keyBytes: Uint8Array;
  try {
    keyBytes = decodeBase64URL(receiptKey);
  } catch {
    throw logoutReceiptConfigurationError();
  }
  if (keyBytes.byteLength !== 32) throw logoutReceiptConfigurationError();
  const key = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(keyBytes),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`logout-subject:v1:${subject}`),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function logoutReceiptConfigurationError(): AuthenticationError {
  return new AuthenticationError(
    "authentication_unavailable",
    503,
    "Logout receipt protection is not configured.",
  );
}

function invalidLogoutCredentials(): AuthenticationError {
  return new AuthenticationError(
    "invalid_logout_credentials",
    401,
    "The session can no longer authorize a new logout request.",
  );
}

function invalidRefreshToken(): AuthenticationError {
  return new AuthenticationError(
    "invalid_refresh_token",
    401,
    "The ComiNavi refresh token is invalid or has already been used.",
  );
}

function randomToken(bytes: number): string {
  return base64URL(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const input =
    typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(input));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function base64URL(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function decodeBase64URL(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("Invalid base64url value.");
  }
  const binary = atob(
    value
      .replaceAll("-", "+")
      .replaceAll("_", "/")
      .padEnd(Math.ceil(value.length / 4) * 4, "="),
  );
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
