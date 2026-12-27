import { isContractProcedure } from "@orpc/contract";
import type { Event } from "@sentry/cloudflare";
import { apiRouter } from "./router";

// Index only the application's declared templates. No observed path, parameter
// or query becomes a transaction name, even on an untrusted unmatched request.
type Route = {
  method: string;
  path: string;
  operation: string;
  parts: string[];
};
const routes: Route[] = [];
function collect(node: unknown): void {
  if (isContractProcedure(node)) {
    const { method, path, operationId } = node["~orpc"].route;
    if (method && path)
      routes.push({
        method,
        path,
        operation: operationId ?? path,
        parts: path.split("/"),
      });
  } else if (node && typeof node === "object") {
    for (const child of Object.values(node)) collect(child);
  }
}
collect(apiRouter);
// Hono serves these routes directly, outside the generated contract.
for (const method of ["GET", "HEAD"]) {
  for (const [path, operation] of [
    ["/api/v2/health", "health"],
    ["/api/v2/review-demo/catalogs/c104/v2/{database}", "reviewDemoCatalog"],
  ] as const) {
    routes.push({ method, path, operation, parts: path.split("/") });
  }
}
routes.sort((a, b) => a.path.split("{").length - b.path.split("{").length);

export function classifyAPI(method: string, path: string) {
  const parts = path.split(/[?#]/, 1)[0]!.replace(/\/$/, "").split("/");
  return routes.find(
    (r) =>
      r.method === method &&
      r.parts.length === parts.length &&
      r.parts.every((part, i) =>
        part.startsWith("{") ? !!parts[i] : part === parts[i],
      ),
  );
}

function safeTarget(target: string, method: string) {
  const path = target.split(/[?#]/, 1)[0]!;
  const match = /^(https?:\/\/[^/]+)?(\/.*)$/i.exec(path);
  if (!match) return "";
  const [, rawOrigin = "", pathname = ""] = match;
  const origin = rawOrigin.replace(/\/\/[^/]*@/, "//");
  if (pathname.startsWith("/api/v2/")) {
    const template = classifyAPI(method, pathname)?.path ?? "/api/v2/unmatched";
    return origin + template;
  }
  if (/^\/+join\/\[token\](?:\/avatar)?$/.test(pathname)) return path;
  if (
    /^\/+(?:(?:a|%(?:25)?61)uth\/+(?:google|apple)|(?:o|%(?:25)?6[fF])auth\/circlems\/landing)\/?$/.test(
      pathname,
    )
  )
    return path;
  return origin + (pathname === "/" ? "/" : "/other");
}

type SpanFields = { data?: Record<string, unknown>; description?: string };
export function sanitizeTransport<T extends SpanFields>(span: T): T {
  const d = span.data;
  const method =
    [
      d?.["http.request.method"],
      d?.["http.method"],
      span.description?.split(" ")[0],
    ]
      .find(
        (value): value is string =>
          typeof value === "string" && /^[a-z]+$/i.test(value),
      )
      ?.toUpperCase() ?? "GET";
  if (
    span.description &&
    /^(?:[A-Z]+ )?(?:https?:\/\/|\/)/i.test(span.description)
  ) {
    const prefix = span.description.match(/^[a-z]+ /i)?.[0] ?? "";
    span.description =
      prefix + safeTarget(span.description.slice(prefix.length), method);
  }
  if (d && ("db.system" in d || "db.system.name" in d)) {
    span.description = "database";
  }
  if (!d) return span;
  delete d["user_agent.original"];
  delete d["http.user_agent"];
  for (const [key, value] of Object.entries(d)) {
    if (
      /^http\.(request|response)\.(body|header|cookies?)(\.|$)|^db\.(query\.parameter|statement|query\.text)|^(url|http)\.(query|fragment)/i.test(
        key,
      )
    ) {
      delete d[key];
    } else if (
      typeof value === "string" &&
      /^(url(\.full|\.path)?|http\.(url|target|route))$/.test(key)
    ) {
      d[key] = safeTarget(value, method);
    }
  }
  return span;
}

export function normalizeAPIEvent<T extends Event>(event: T): T {
  const req = event.request;
  const trace = event.contexts?.trace;
  const data = trace?.data;
  const method = String(
    req?.method ??
      data?.["http.request.method"] ??
      event.transaction?.split(" ")[0] ??
      "GET",
  ).toUpperCase();
  const raw =
    req?.url ?? data?.["url.path"] ?? event.transaction?.split(" ")[1];
  const path =
    typeof raw === "string"
      ? raw.replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/, 1)[0]
      : undefined;
  if (path?.startsWith("/api/v2/")) {
    const route = classifyAPI(method, path);
    const template = route?.path ?? "/api/v2/unmatched";
    const verb = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method)
      ? method
      : "OTHER";
    event.transaction = verb + " " + template;
    event.transaction_info = { source: "route" };
    const operation = route?.operation ?? "unmatched";
    const status = Number(data?.["http.response.status_code"] ?? 0);
    const traffic = path.startsWith("/api/v2/internal/")
      ? "internal"
      : operation === "health"
        ? "probe"
        : route
          ? "api"
          : "unmatched";
    event.tags = { ...event.tags, operation, traffic };
    if (data)
      Object.assign(data, {
        "http.route": template,
        operation,
        traffic,
        result:
          status >= 500
            ? "server_error"
            : status === 401
              ? "unauthorized"
              : status === 404
                ? route
                  ? "not_found"
                  : "unmatched"
                : status >= 400
                  ? "rejected"
                  : status
                    ? "success"
                    : "unknown",
      });
  }
  // SDK exception strings and exception extras can contain input values
  // (including validation errors and quoted SQL parameters). Keep frames,
  // type and controlled procedure tags for grouping.
  if (req || event.exception) {
    delete event.extra;
    for (const value of event.exception?.values ?? []) {
      value.value = "Server operation failed";
      delete value.mechanism?.data;
      for (const frame of value.stacktrace?.frames ?? []) delete frame.vars;
    }
  }
  delete event.user;
  if (req) {
    delete req.data;
    delete req.query_string;
    delete req.cookies;
    if (req.url) req.url = safeTarget(req.url, method);
    for (const key of Object.keys(req.headers ?? {})) {
      delete req.headers![key];
    }
  }
  if (trace) sanitizeTransport(trace);
  if (data && event.transaction?.includes(" /api/v2/"))
    data["http.route"] = event.transaction.split(" ")[1];
  for (const span of event.spans ?? []) sanitizeTransport(span);
  if (event.breadcrumbs)
    event.breadcrumbs = event.breadcrumbs.filter(
      (b) =>
        b.category !== "console" && b.type !== "http" && b.category !== "fetch",
    );
  return event;
}
