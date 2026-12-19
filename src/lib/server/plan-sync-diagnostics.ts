import * as Sentry from "@sentry/cloudflare";
import { isOperationType, type PlanOperationType } from "./plan-document";

export const serverSentryDSN =
  "https://5366d55254bddce30ce78749ace96c70@o4508052459225088.ingest.us.sentry.io/4511898103709696";

const stages = [
  "upgrade",
  "upgrade_auth",
  "upgrade_membership",
  "upgrade_forward",
  "snapshot",
  "fence",
  "member_fence",
  "decode",
  "authority",
  "session",
  "receipt",
  "actor",
  "merge",
  "validation",
  "outbox",
  "commit",
  "reply",
  "broadcast",
  "socket",
  "runtime",
] as const;

const codes = new Set([
  "authentication_required",
  "access_denied",
  "plan_not_found",
  "http_error",
  "upstream_unavailable",
  "invalid_snapshot_json",
  "invalid_snapshot_schema",
  "session_limit",
  "invalid_membership_generation",
  "sync_authority_changed",
  "sync_temporarily_unavailable",
  "sync_session_stale",
  "outbox_failed",
  "invalid_sync_frame",
  "membership_revoked",
  "sync_session_missing",
  "sync_sequence_violation",
  "sync_payload_too_large",
  "frame_receipt_violation",
  "sync_identity_changed",
  "invalid_plan_document",
  "invalid_plan_operation",
  "plan_document_limit",
  "plan_compaction_required",
  "plan_sync_backlog_limit",
  "unregistered_plan_actor",
  "plan_mutations_feature_gated",
  "invalid_sync_session",
  "socket_error",
  "unhandled",
]);

const counters = [
  "httpStatus",
  "line",
  "column",
  "sessions",
  "seq",
  "expectedSeq",
  "payloadBytes",
  "priorHeads",
  "candidateHeads",
  "changes",
  "changeIndex",
  "dependencies",
  "writes",
  "attempt",
  "conflicts",
  "suppressed",
  "elapsedMs",
  "receivedChanges",
  "maximumNewOperationsPerSyncFrame",
] as const;

export type SyncMetrics = Partial<Record<(typeof counters)[number], number>> & {
  stage: (typeof stages)[number];
  errorType?: string;
  operation?: PlanOperationType;
  proof?: "dependencies" | "operations";
  sequential?: boolean;
  committed?: boolean;
};

// Construct a new event at the last SDK boundary. Never inherit request data,
// database breadcrumbs, trace context, error strings or WebSocket attachments.
export function scrubPlanSyncEvent(
  event: Sentry.ErrorEvent,
): Sentry.ErrorEvent {
  const raw = event.contexts?.plan_sync ?? {};
  const tags = event.tags ?? {};
  const stage = stages.find((value) => value === tags.stage) ?? "runtime";
  const code =
    typeof tags.code === "string" && codes.has(tags.code)
      ? tags.code
      : "unhandled";
  const support =
    typeof tags.support_code === "string" &&
    /^SP-OP-(10[1-4]|20[1-3]|30[12]|401)$/.test(tags.support_code)
      ? tags.support_code
      : "none";
  const operation =
    typeof raw.operation === "string" && isOperationType(raw.operation)
      ? raw.operation
      : "unknown";
  const context: Record<string, string | number | boolean> = {
    operation,
    protocol: 1,
  };
  const exception = event.exception?.values?.at(-1);
  const kind = exception?.type ?? raw.errorType;
  if (
    typeof kind === "string" &&
    [
      "Error",
      "TypeError",
      "RangeError",
      "SyntaxError",
      "ReferenceError",
      "RuntimeError",
    ].includes(kind)
  )
    context.errorType = kind;
  const frame = exception?.stacktrace?.frames?.at(-1);
  if (frame) {
    for (const [key, value] of [
      ["line", frame.lineno],
      ["column", frame.colno],
    ] as const) {
      if (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 0
      )
        context[key] = value;
    }
  }
  if (raw.proof === "dependencies" || raw.proof === "operations")
    context.proof = raw.proof;
  for (const key of counters) {
    const value = raw[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
      context[key] = value;
  }
  for (const key of ["sequential", "committed", "retryable"]) {
    if (typeof raw[key] === "boolean") context[key] = raw[key];
  }
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    release: event.release,
    environment: event.environment,
    platform: "javascript",
    logger: "shared_plan_sync",
    level:
      context.retryable || code === "membership_revoked" ? "warning" : "error",
    message: `Shared Plan sync: ${stage} / ${code} / ${support}`,
    fingerprint: [
      "shared-plan-sync",
      stage,
      code,
      support,
      ...(code === "unhandled"
        ? [
            String(context.errorType ?? "unknown"),
            String(context.line ?? 0),
            String(context.column ?? 0),
          ]
        : []),
    ],
    tags: {
      feature: "shared_plan_sync",
      stage,
      code,
      support_code: support,
      operation,
    },
    contexts: { plan_sync: context },
  };
}

export class PlanSyncDiagnostics {
  // One instance per Durable Object. No plan or actor identifiers in the key.
  private readonly recent = new Map<
    string,
    { at: number; suppressed: number }
  >();

  constructor(
    private readonly send: (
      event: Sentry.ErrorEvent,
    ) => string = Sentry.captureEvent,
  ) {}

  report(
    metrics: SyncMetrics,
    error: {
      code: string;
      retryable: boolean;
      details?: Readonly<Record<string, unknown>>;
    },
    now = Date.now(),
  ): string | undefined {
    try {
      const details = error.details;
      const event = scrubPlanSyncEvent({
        type: undefined,
        tags: {
          stage: metrics.stage,
          code: error.code,
          support_code:
            typeof details?.supportCode === "string"
              ? details.supportCode
              : "none",
        },
        contexts: {
          plan_sync: {
            ...metrics,
            retryable: error.retryable,
            receivedChanges: details?.receivedChanges,
            maximumNewOperationsPerSyncFrame:
              details?.maximumNewOperationsPerSyncFrame,
          },
        },
      });
      const key = [
        ...event.fingerprint!,
        event.tags!.operation,
        metrics.proof,
      ].join("/");
      const previous = this.recent.get(key);
      if (previous && now - previous.at < 60_000) {
        previous.suppressed++;
        return;
      }
      event.contexts!.plan_sync!.suppressed = previous?.suppressed ?? 0;
      this.recent.set(key, { at: now, suppressed: 0 });
      return this.send(event);
    } catch {
      // The socket must still receive its rejection if telemetry is down.
      return;
    }
  }
}

// One bounded throttle per Worker isolate. The request and user are never
// stored here. captureEvent resolves the active Hono scope on each call.
export const planSyncHTTP = new PlanSyncDiagnostics((event) =>
  import.meta.env?.PROD ? Sentry.captureEvent(event) : "",
);

export function reportSyncHTTPFailure(
  stage: "upgrade_auth" | "upgrade_membership" | "upgrade_forward" | "snapshot",
  status: number,
  cause?: unknown,
): void {
  if (status < 400) return;
  const statuses: Record<number, string> = {
    401: "authentication_required",
    403: "access_denied",
    404: "plan_not_found",
  };
  const code =
    statuses[status] ?? (status >= 500 ? "upstream_unavailable" : "http_error");
  const metrics: SyncMetrics = { stage, httpStatus: status };
  if (status >= 500 && cause instanceof Error) {
    metrics.errorType =
      cause instanceof TypeError
        ? "TypeError"
        : cause instanceof SyntaxError
          ? "SyntaxError"
          : cause instanceof RangeError
            ? "RangeError"
            : "Error";
  }
  planSyncHTTP.report(metrics, {
    code,
    retryable: status >= 500 || status === 429,
  });
}
