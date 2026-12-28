import { and, asc, desc, eq, inArray, lte, min, sql } from "drizzle-orm";

import { createDatabase } from "../db/client";
import {
  catalogRefreshJobs,
  snapshotUpdateCount,
  crawlerSnapshotHeads,
  crawlerSnapshotVersions,
  notificationDeliveries,
  pushDevices,
  sharedPlanNotificationDeliveries,
  users,
} from "../db/schema";
import { isDownloadableArtifactObject } from "./catalog-download";
import { listPublishedCatalogs, loadPublishedArtifact } from "./catalogs";
import { describeError } from "./error-description";

/**
 * What an unauthenticated monitor may learn about production.
 *
 * The report states facts and leaves freshness thresholds to the reader, so a
 * threshold changes without a deploy. Only a state in which the app cannot
 * work at all is `down`: the database does not answer in time, or the newest
 * published catalog cannot be downloaded.
 *
 * It carries no identifiers of users, plans, devices or catalog versions.
 */
export interface HealthReport {
  status: "ok" | "down";
  checkedAt: string;
  database: { ok: boolean; elapsedMs: number };
  catalog: {
    ok: boolean;
    /** Comiket numbers with a published catalog, newest first. */
    published: number[];
    latest: {
      comiketNo: number;
      publishedAt: string;
      artifact: "present" | "missing";
    } | null;
  };
  /** Active crawler publication per event, newest event first. */
  realtime: Array<{
    eventNumber: number;
    generation: number;
    publicationCursor: number;
    updateCount: number;
    publishedAt: string;
    observedAt: string;
  }>;
  catalogRefresh: {
    queued: number;
    leased: number;
    oldestQueuedAt: string | null;
  };
  /**
   * Push deliveries that the cron hands to the queue on each run and that the
   * queue has not completed. An old `oldestDueAt` means cron or queue is
   * stuck. Null when the probe failed and nothing was read.
   */
  push: {
    circleUpdates: DuePushDeliveries;
    sharedPlans: DuePushDeliveries;
  } | null;
}

export interface DuePushDeliveries {
  /**
   * Due rows that the cron would enqueue: the device is enabled and the
   * account is not being deleted. Counted among the scanned rows only, so
   * this is a minimum when `saturated` is true.
   */
  due: number;
  /**
   * The oldest of the `due` rows. When `saturated` is true, an older one can
   * exist that was not read.
   */
  oldestDueAt: string | null;
  /** Due rows read, at most `duePushScanLimit` for each of two statuses. */
  scanned: number;
  /**
   * A scan reached its limit, so more due rows can exist than were read. No
   * scheduled job deletes the rows of disabled devices. Old ones can fill the
   * scan of a status and hide its deliverable rows. A reader must then treat
   * `due` and `oldestDueAt` as unknown, for each value of `due`.
   */
  saturated: boolean;
}

export const duePushScanLimit = 300;
const realtimeEventLimit = 3;
const memoMilliseconds = 10_000;

interface HealthBindings {
  COMINAVI_DB: D1Database;
  COMINAVI_CATALOG_DOWNLOADS: R2Bucket;
}

export async function loadHealthReport(
  env: HealthBindings,
  nowMilliseconds = Date.now(),
): Promise<HealthReport> {
  const now = Math.floor(nowMilliseconds / 1_000);
  const checkedAt = new Date(nowMilliseconds).toISOString();
  const started = Date.now();
  try {
    const db = createDatabase(env.COMINAVI_DB);
    const [catalogs, realtime, refresh, circleUpdates, sharedPlans] =
      await Promise.all([
        listPublishedCatalogs(env.COMINAVI_DB),
        db
          .select({
            eventNumber: crawlerSnapshotHeads.eventNumber,
            generation: crawlerSnapshotHeads.generation,
            publicationCursor: crawlerSnapshotHeads.publicationCursor,
            updateCount: snapshotUpdateCount,
            publishedAt: crawlerSnapshotVersions.publishedAt,
            observedAt: crawlerSnapshotVersions.observedAt,
          })
          .from(crawlerSnapshotHeads)
          .innerJoin(
            crawlerSnapshotVersions,
            and(
              eq(
                crawlerSnapshotVersions.eventNumber,
                crawlerSnapshotHeads.eventNumber,
              ),
              eq(
                crawlerSnapshotVersions.revision,
                crawlerSnapshotHeads.revision,
              ),
            ),
          )
          .orderBy(desc(crawlerSnapshotHeads.eventNumber))
          .limit(realtimeEventLimit),
        db
          .select({
            state: catalogRefreshJobs.state,
            count: sql<number>`count(*)`,
            oldestCreatedAt: min(catalogRefreshJobs.createdAt),
          })
          .from(catalogRefreshJobs)
          .where(inArray(catalogRefreshJobs.state, ["queued", "leased"]))
          .groupBy(catalogRefreshJobs.state),
        dueDeliveries(db, notificationDeliveries, now),
        dueDeliveries(db, sharedPlanNotificationDeliveries, now),
      ]);
    const database = { ok: true, elapsedMs: Date.now() - started };

    const newest = catalogs.items[0] ?? null;
    const artifact = newest
      ? await latestArtifactState(env, newest.comiketNo, newest.versionID)
      : "missing";
    const catalogOK = newest !== null && artifact === "present";
    const queued = refresh.find((row) => row.state === "queued");
    const leased = refresh.find((row) => row.state === "leased");

    return {
      status: catalogOK ? "ok" : "down",
      checkedAt,
      database,
      catalog: {
        ok: catalogOK,
        published: catalogs.items.map((item) => item.comiketNo),
        latest: newest
          ? {
              comiketNo: newest.comiketNo,
              publishedAt: isoSeconds(newest.publishedAt),
              artifact,
            }
          : null,
      },
      realtime: realtime.map((row) => ({
        eventNumber: row.eventNumber,
        generation: row.generation,
        publicationCursor: row.publicationCursor,
        updateCount: row.updateCount,
        publishedAt: isoSeconds(row.publishedAt),
        observedAt: isoSeconds(row.observedAt),
      })),
      catalogRefresh: {
        queued: queued?.count ?? 0,
        leased: leased?.count ?? 0,
        oldestQueuedAt:
          queued?.oldestCreatedAt == null
            ? null
            : isoSeconds(queued.oldestCreatedAt),
      },
      push: { circleUpdates, sharedPlans },
    };
  } catch (error) {
    // The body names no cause. The log line is for Workers Logs.
    console.error({ event: "health_check_failed", ...describeError(error) });
    return failedReport(checkedAt, Date.now() - started);
  }
}

/** Nothing was read: the database gave an error or no answer in time. */
function failedReport(checkedAt: string, elapsedMs: number): HealthReport {
  return {
    status: "down",
    checkedAt,
    database: { ok: false, elapsedMs },
    catalog: { ok: false, published: [], latest: null },
    realtime: [],
    catalogRefresh: { queued: 0, leased: 0, oldestQueuedAt: null },
    push: null,
  };
}

async function latestArtifactState(
  env: HealthBindings,
  comiketNo: number,
  versionID: string,
): Promise<"present" | "missing"> {
  try {
    const artifact = await loadPublishedArtifact(
      env.COMINAVI_DB,
      comiketNo,
      versionID,
    );
    const object = await env.COMINAVI_CATALOG_DOWNLOADS.head(
      artifact.object_key,
    );
    return isDownloadableArtifactObject(object, artifact)
      ? "present"
      : "missing";
  } catch (error) {
    console.error({
      event: "health_catalog_artifact_failed",
      ...describeError(error),
    });
    return "missing";
  }
}

type HealthDatabase = ReturnType<typeof createDatabase>;
type DeliveryTable =
  typeof notificationDeliveries | typeof sharedPlanNotificationDeliveries;

/**
 * Both delivery tables have the index (status, available_at, id). One scan
 * per status reads the oldest due rows in index order, so the limit bounds
 * the rows that one probe reads during a backlog, and `pending` rows cannot
 * hide `retry` rows. The joins repeat the conditions of the cron query in
 * push-queue.ts and are primary-key lookups.
 */
async function dueDeliveries(
  db: HealthDatabase,
  table: DeliveryTable,
  now: number,
): Promise<DuePushDeliveries> {
  const scans = await Promise.all(
    (["pending", "retry"] as const).map((status) => {
      const oldest = db
        .select({
          availableAt: table.availableAt,
          userID: table.userID,
          deviceID: table.deviceID,
        })
        .from(table)
        .where(and(eq(table.status, status), lte(table.availableAt, now)))
        .orderBy(asc(table.availableAt))
        .limit(duePushScanLimit)
        .as("oldest_due");
      return db
        .select({
          availableAt: oldest.availableAt,
          enabled: pushDevices.enabled,
          deletionPendingAt: users.deletionPendingAt,
          userID: users.id,
        })
        .from(oldest)
        .leftJoin(users, eq(users.id, oldest.userID))
        .leftJoin(pushDevices, eq(pushDevices.id, oldest.deviceID));
    }),
  );
  const rows = scans.flat();
  const due = rows.filter(
    (row) =>
      row.userID !== null &&
      row.deletionPendingAt === null &&
      row.enabled === 1,
  );
  return {
    due: due.length,
    oldestDueAt:
      due.length > 0
        ? isoSeconds(Math.min(...due.map((row) => row.availableAt)))
        : null,
    scanned: rows.length,
    saturated: scans.some((scan) => scan.length >= duePushScanLimit),
  };
}

function isoSeconds(seconds: number): string {
  return new Date(seconds * 1_000).toISOString();
}

// One probe result per isolate for a short time. The route is public, so this
// bounds what repeated requests can cost in D1 rows and R2 operations. Only a
// settled report is kept: a request must not wait for a promise that another
// request owns, because the runtime can cancel that request and its I/O.
let memo: { at: number; report: HealthReport } | undefined;

// The probe that runs now. While it is young, other requests get the last
// settled report, so a burst at the end of the memo window starts one probe
// and not one per request. The age limit is for a probe whose request was
// canceled: it never settles and must not block the next one.
let running: { at: number } | undefined;
const runningProbeMilliseconds = 5_000;
// A database that hangs gives no error. Without a time limit the request
// would hang too, and the last good report would be served in the meantime.
// Shorter than the limit above, so the failed report is there first.
const probeDeadlineMilliseconds = 4_000;
// A report older than this is not served in place of a probe. An isolate that
// was idle for an hour must not repeat what was true an hour ago.
const staleReportMilliseconds = 60_000;

export function resetHealthMemoForTests(): void {
  memo = undefined;
  running = undefined;
}

async function currentReport(
  env: HealthBindings,
  nowMilliseconds: number,
): Promise<HealthReport> {
  if (memo) {
    const age = nowMilliseconds - memo.at;
    const probeIsYoung =
      running !== undefined &&
      nowMilliseconds - running.at < runningProbeMilliseconds;
    if (
      age < memoMilliseconds ||
      (probeIsYoung && age < staleReportMilliseconds)
    ) {
      return memo.report;
    }
  }
  const probe = { at: nowMilliseconds };
  running = probe;
  try {
    const report = await loadReportInTime(env, nowMilliseconds);
    // A slow probe must not replace the report of one that started later.
    if (!memo || memo.at <= nowMilliseconds) {
      memo = { at: nowMilliseconds, report };
    }
    return report;
  } finally {
    if (running === probe) running = undefined;
  }
}

async function loadReportInTime(
  env: HealthBindings,
  nowMilliseconds: number,
): Promise<HealthReport> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<HealthReport>((resolve) => {
    timer = setTimeout(() => {
      console.error({ event: "health_check_timed_out" });
      resolve(
        failedReport(
          new Date(nowMilliseconds).toISOString(),
          probeDeadlineMilliseconds,
        ),
      );
    }, probeDeadlineMilliseconds);
  });
  try {
    return await Promise.race([
      loadHealthReport(env, nowMilliseconds),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function serveHealth(
  request: Request,
  env: HealthBindings,
  nowMilliseconds = Date.now(),
): Promise<Response> {
  const report = await currentReport(env, nowMilliseconds);
  const status = report.status === "ok" ? 200 : 503;
  const headers = {
    "Cache-Control": "no-store",
    "CDN-Cache-Control": "no-store",
    "Cloudflare-CDN-Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  };
  return request.method === "HEAD"
    ? new Response(null, { status, headers })
    : new Response(JSON.stringify(report), { status, headers });
}
