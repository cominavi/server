/// <reference path="../.astro/types.d.ts" />

interface CominaviWorkerEnv {
  COMINAVI_OAUTH_CIRCLEMS_PRODUCTION_ORIGIN: string;
  COMINAVI_OAUTH_CIRCLEMS_PRODUCTION_CLIENT_ID: string;
  COMINAVI_OAUTH_CIRCLEMS_PRODUCTION_CLIENT_SECRET: string;
  COMINAVI_OAUTH_CIRCLEMS_SANDBOX_ORIGIN: string;
  COMINAVI_OAUTH_CIRCLEMS_SANDBOX_CLIENT_ID: string;
  COMINAVI_OAUTH_CIRCLEMS_SANDBOX_CLIENT_SECRET: string;
  COMINAVI_CIRCLEMS_PRODUCTION_API_ORIGIN: string;
  COMINAVI_CIRCLEMS_SANDBOX_API_ORIGIN: string;
  COMINAVI_JWT_SECRET: string;
  COMINAVI_CRAWLER_WEBHOOK_SECRET: string;
  COMINAVI_CRAWLER_SNAPSHOT_SECRET: string;
  COMINAVI_APNS_KEY_ID: string;
  COMINAVI_APNS_TEAM_ID: string;
  COMINAVI_APNS_PRIVATE_KEY: string;
  COMINAVI_APNS_BUNDLE_IDS: string;
  COMINAVI_GOOGLE_CLIENT_IDS: string;
  COMINAVI_APPLE_CLIENT_IDS: string;
  COMINAVI_APPLE_TEAM_ID: string;
  COMINAVI_APPLE_KEY_ID: string;
  COMINAVI_APPLE_PRIVATE_KEY_P8_BASE64URL: string;
  COMINAVI_INVITE_TOKEN_SECRET: string;
  COMINAVI_PROVIDER_CREDENTIAL_KEY_V1: string;
  COMINAVI_CATALOG_PUBLISH_SECRET: string;
  COMINAVI_CATALOG_SCHEDULED_PUBLISH_SECRET: string;
  COMINAVI_APP_STORE_URL: string;
  COMINAVI_TESTFLIGHT_URL: string;
  COMINAVI_SHARED_PLAN_MUTATIONS_ENABLED: string;
  /** "true" rejects Shared Plan sync replicas that present no membership
   * generation (rollout switch, cominavi/cominavi#69 step 5). */
  COMINAVI_SYNC_REQUIRE_MEMBERSHIP_GENERATION: string;
  /** Lost-response recovery for refresh rotation. "true": on. Absent or any
   * other value: off (strict single-use rotation). */
  COMINAVI_REFRESH_RECOVERY_ENABLED?: string;
  /** Seconds after the first rotation of a token in which it stays
   * recoverable: "1" to "604800". Absent or any other value: recovery is
   * off. */
  COMINAVI_REFRESH_RECOVERY_WINDOW_SECONDS?: string;
  /** "true" records register conflicts of Shared Plans (two concurrent writes
   * to one field) in the conflict ledger and notifies the members of them.
   * Production never did either, and no released client was tested with it, so
   * the variable is not set and only delete-versus-edit conflicts are. */
  COMINAVI_SHARED_PLAN_REGISTER_CONFLICTS_ENABLED?: string;
  COMINAVI_SHARED_PLAN_CARRY_EDITS_ENABLED?: string;
  TWITTERAPI_IO_API_KEY: string;
  COMINAVI_DB: D1Database;
  COMINAVI_FOLLOWING_SNAPSHOTS: KVNamespace;
  COMINAVI_AVATARS: R2Bucket;
  COMINAVI_CATALOGS: R2Bucket;
  COMINAVI_CATALOG_DOWNLOADS: R2Bucket;
  COMINAVI_PLAN_SYNC: DurableObjectNamespace;
  /** Anonymous entry points, keyed by client address. */
  COMINAVI_INVITE_RATE_LIMITER: RateLimit;
  /** Signed-in entry points, keyed by user. */
  COMINAVI_ACCOUNT_RATE_LIMITER: RateLimit;
  COMINAVI_PUSH_QUEUE: Queue<
    import("./lib/server/push-queue").PushQueueMessage
  >;
}

interface Env extends CominaviWorkerEnv {}

declare namespace Cloudflare {
  interface Env extends CominaviWorkerEnv {}
}
