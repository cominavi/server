import astro from "@astrojs/cloudflare/entrypoints/server";
import { processPushQueueMessage } from "./lib/server/apns";
import { processPushQueueBatch } from "./lib/server/push-queue-batch";
import {
  enqueuePendingPushDeliveries,
  type PushQueueMessage,
} from "./lib/server/push-queue";
import { processPendingAvatarCleanup } from "./lib/server/avatar-cleanup";
import { discoverCatalogRefreshJobs } from "./lib/server/catalog-refresh";
import { processCatalogIdentityBackfill } from "./lib/server/catalog-identity-backfill";
import { processProviderAvatarImports } from "./lib/server/provider-avatar-import";
import { processAccountDeletionJobs } from "./lib/server/account-deletion";
import { processAppleRevocations } from "./lib/server/apple-auth-flow";
import { processFollowingSnapshotCleanup } from "./lib/server/following-import";
import { processExpiredCirclemsOAuth } from "./lib/server/circlems-oauth-flow";
import { processPendingCircleTagOverlayCleanup } from "./lib/server/tag-overlay-cleanup";
import { processPendingCrawlerSnapshotCleanup } from "./lib/server/crawler-snapshots";
import { createHomepageApp, createHomepageSentryOptions } from "./api/app";
import { runScheduledTasks } from "./lib/server/scheduled-run";
import * as Sentry from "@sentry/cloudflare";
import { PlanSyncObject as PlanSync } from "./lib/server/plan-sync-object";
import {
  serverSentryDSN,
  scrubPlanSyncEvent,
} from "./lib/server/plan-sync-diagnostics";

// WebSocket handlers run outside the Hono request scope.
export const PlanSyncObject = Sentry.instrumentDurableObjectWithSentry(
  (_env: Cloudflare.Env) => ({
    dsn: serverSentryDSN,
    enabled: import.meta.env.PROD,
    sendDefaultPii: false,
    ...(import.meta.env.PUBLIC_COMINAVI_RELEASE
      ? { release: import.meta.env.PUBLIC_COMINAVI_RELEASE }
      : {}),
    maxBreadcrumbs: 0,
    beforeSend: scrubPlanSyncEvent,
  }),
  PlanSync,
);

const app = createHomepageApp(astro.fetch);

type BackgroundHandler = Required<
  Pick<ExportedHandler<Cloudflare.Env, PushQueueMessage>, "queue" | "scheduled">
>;

// The Hono middleware gives only `fetch` a Sentry client. Cron and queue
// invocations get theirs here, so a failure in either reaches Sentry. They
// are not traced: 720 cron runs a day would spend the span quota on nothing.
// The client must also leave their work as it was: no trace headers on the
// requests to APNs, Apple and Circle.ms, and no breadcrumbs, which would
// record APNs URLs (they contain the device token) and query text.
const background = Sentry.withSentry<
  Cloudflare.Env,
  PushQueueMessage,
  unknown,
  BackgroundHandler
>(
  () => ({
    ...createHomepageSentryOptions(),
    tracesSampleRate: 0,
    tracePropagationTargets: [],
    maxBreadcrumbs: 0,
  }),
  {
    async queue(
      batch: MessageBatch<PushQueueMessage>,
      env: Cloudflare.Env,
    ): Promise<void> {
      await processPushQueueBatch(batch.messages, (message) =>
        processPushQueueMessage(message, env),
      );
    },

    async scheduled(
      controller: ScheduledController,
      env: Cloudflare.Env,
      context: ExecutionContext,
    ): Promise<void> {
      context.waitUntil(
        runScheduledTasks(controller.cron, {
          push_enqueue: () =>
            enqueuePendingPushDeliveries(
              env.COMINAVI_DB,
              env.COMINAVI_PUSH_QUEUE,
            ),
          avatar_cleanup: () =>
            processPendingAvatarCleanup(env.COMINAVI_DB, env.COMINAVI_AVATARS),
          provider_avatar_import: () =>
            processProviderAvatarImports(env.COMINAVI_DB, env.COMINAVI_AVATARS),
          apple_revocation: () =>
            processAppleRevocations(
              env.COMINAVI_DB,
              env,
              env.COMINAVI_PROVIDER_CREDENTIAL_KEY_V1,
            ),
          following_snapshot_cleanup: () =>
            processFollowingSnapshotCleanup(
              env.COMINAVI_DB,
              env.COMINAVI_FOLLOWING_SNAPSHOTS,
            ),
          circlems_oauth_expiry: () =>
            processExpiredCirclemsOAuth(env.COMINAVI_DB),
          tag_overlay_cleanup: () =>
            processPendingCircleTagOverlayCleanup(
              env.COMINAVI_DB,
              env.COMINAVI_CATALOGS,
            ),
          crawler_snapshot_cleanup: () =>
            processPendingCrawlerSnapshotCleanup(
              env.COMINAVI_DB,
              env.COMINAVI_CATALOGS,
            ),
          account_deletion: () =>
            processAccountDeletionJobs(
              env.COMINAVI_DB,
              env.COMINAVI_PLAN_SYNC,
              env.COMINAVI_FOLLOWING_SNAPSHOTS,
              env.COMINAVI_AVATARS,
              env,
              env.COMINAVI_PROVIDER_CREDENTIAL_KEY_V1,
            ),
          catalog_refresh_discovery: () => discoverCatalogRefreshJobs(env),
          catalog_identity_backfill: () =>
            processCatalogIdentityBackfill(env.COMINAVI_DB),
        }),
      );
    },
  },
);

export default {
  fetch: app.fetch,
  queue: background.queue,
  scheduled: background.scheduled,
} satisfies ExportedHandler<Cloudflare.Env, PushQueueMessage>;
