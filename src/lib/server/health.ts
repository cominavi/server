import { and, asc, desc, eq, inArray, lte, min, sql } from "drizzle-orm";

import { createDatabase } from "../db/client";
import {
  catalogRefreshJobs,
  crawlerSnapshotHeads,
  crawlerSnapshotVersions,
  notificationDeliveries,
  sharedPlanNotificationDeliveries,
} from "../db/schema";
import { listPublishedCatalogs, loadPublishedArtifact } from "./catalogs";

/**
 * What an unauthenticated monitor may learn about production.
 *
 * The report states facts and leaves freshness thresholds to the reader, so a
 * threshold changes without a deploy. Only a state in which the app cannot
 * work at all is `down`: the database does not answer, or the newest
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
  /** Push deliveries that are due now and not yet handed to the queue. */
  push: {
    circleUpdates: DuePushDeliveries;
    sharedPlans: DuePushDeliveries;
  };
}

export interface DuePushDeliveries {
  /** Counted up to `duePushScanLimit`; that value means "at least". */
  due: number;
  oldestDueAt: string | null;
}

export const duePushScanLimit = 1_000;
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
            updateCount: crawlerSnapshotVersions.updateCount,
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
        // Both delivery tables have the index (status, available_at, id).
        // Reading in index order lets the limit bound the rows that one
        // probe reads during a backlog.
        db
          .select({ availableAt: notificationDeliveries.availableAt })
          .from(notificationDeliveries)
          .where(
            and(
              inArray(notificationDeliveries.status, ["pending", "retry"]),
              lte(notificationDeliveries.availableAt, now),
            ),
          )
          .orderBy(
            asc(notificationDeliveries.status),
            asc(notificationDeliveries.availableAt),
          )
          .limit(duePushScanLimit),
        db
          .select({ availableAt: sharedPlanNotificationDeliveries.availableAt })
          .from(sharedPlanNotificationDeliveries)
          .where(
            and(
              inArray(sharedPlanNotificationDeliveries.status, [
                "pending",
                "retry",
              ]),
              lte(sharedPlanNotificationDeliveries.availableAt, now),
            ),
          )
          .orderBy(
            asc(sharedPlanNotificationDeliveries.status),
            asc(sharedPlanNotificationDeliveries.availableAt),
          )
          .limit(duePushScanLimit),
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
      push: {
        circleUpdates: duePushDeliveries(circleUpdates),
        sharedPlans: duePushDeliveries(sharedPlans),
      },
    };
  } catch (error) {
    // The body names no cause. The log line is for Workers Logs.
    console.error({
      event: "health_check_failed",
      errorType: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
    });
    return {
      status: "down",
      checkedAt,
      database: { ok: false, elapsedMs: Date.now() - started },
      catalog: { ok: false, published: [], latest: null },
      realtime: [],
      catalogRefresh: { queued: 0, leased: 0, oldestQueuedAt: null },
      push: {
        circleUpdates: { due: 0, oldestDueAt: null },
        sharedPlans: { due: 0, oldestDueAt: null },
      },
    };
  }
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
    return object !== null && object.size === artifact.byte_count
      ? "present"
      : "missing";
  } catch (error) {
    console.error({
      event: "health_catalog_artifact_failed",
      errorType: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
    });
    return "missing";
  }
}

function duePushDeliveries(
  rows: ReadonlyArray<{ availableAt: number }>,
): DuePushDeliveries {
  return {
    due: rows.length,
    oldestDueAt:
      rows.length > 0
        ? isoSeconds(Math.min(...rows.map((row) => row.availableAt)))
        : null,
  };
}

function isoSeconds(seconds: number): string {
  return new Date(seconds * 1_000).toISOString();
}

// One probe result per isolate for a short time. The route is public, so this
// bounds what repeated requests can cost in D1 rows and R2 operations.
let memo: { at: number; report: Promise<HealthReport> } | undefined;

export function resetHealthMemoForTests(): void {
  memo = undefined;
}

export async function serveHealth(
  request: Request,
  env: HealthBindings,
  nowMilliseconds = Date.now(),
): Promise<Response> {
  if (!memo || nowMilliseconds - memo.at >= memoMilliseconds) {
    memo = {
      at: nowMilliseconds,
      report: loadHealthReport(env, nowMilliseconds),
    };
  }
  const report = await memo.report;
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
