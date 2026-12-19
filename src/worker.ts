import astro from "@astrojs/cloudflare/entrypoints/server";
import { processPushQueueMessage } from "./lib/server/apns";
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
import { createHomepageApp } from "./api/app";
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
    maxBreadcrumbs: 0,
    beforeSend: scrubPlanSyncEvent,
  }),
  PlanSync,
);

const app = createHomepageApp(astro.fetch);

export default {
  fetch: app.fetch,

  async queue(
    batch: MessageBatch<PushQueueMessage>,
    env: Cloudflare.Env,
  ): Promise<void> {
    await Promise.all(
      batch.messages.map(async (message) => {
        await processPushQueueMessage(message, env);
      }),
    );
  },

  async scheduled(
    _controller: ScheduledController,
    env: Cloudflare.Env,
    context: ExecutionContext,
  ): Promise<void> {
    context.waitUntil(
      Promise.all([
        enqueuePendingPushDeliveries(env.COMINAVI_DB, env.COMINAVI_PUSH_QUEUE),
        processPendingAvatarCleanup(env.COMINAVI_DB, env.COMINAVI_AVATARS),
        processProviderAvatarImports(env.COMINAVI_DB, env.COMINAVI_AVATARS),
        processAppleRevocations(
          env.COMINAVI_DB,
          env,
          env.COMINAVI_PROVIDER_CREDENTIAL_KEY_V1,
        ),
        processFollowingSnapshotCleanup(
          env.COMINAVI_DB,
          env.COMINAVI_FOLLOWING_SNAPSHOTS,
        ),
        processExpiredCirclemsOAuth(env.COMINAVI_DB),
        processPendingCircleTagOverlayCleanup(
          env.COMINAVI_DB,
          env.COMINAVI_CATALOGS,
        ),
        processPendingCrawlerSnapshotCleanup(
          env.COMINAVI_DB,
          env.COMINAVI_CATALOGS,
        ),
        processAccountDeletionJobs(
          env.COMINAVI_DB,
          env.COMINAVI_PLAN_SYNC,
          env.COMINAVI_FOLLOWING_SNAPSHOTS,
          env.COMINAVI_AVATARS,
          env,
          env.COMINAVI_PROVIDER_CREDENTIAL_KEY_V1,
        ),
        discoverCatalogRefreshJobs(env),
        processCatalogIdentityBackfill(env.COMINAVI_DB),
      ]).then(() => undefined),
    );
  },
} satisfies ExportedHandler<Cloudflare.Env, PushQueueMessage>;
