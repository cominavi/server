import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { classifyAPI } from "../src/api/telemetry";
import { createHomepageSentryOptions } from "../src/api/app";

test("every OpenAPI operation has a stable route without observed parameters", () => {
  const { paths } = JSON.parse(
    readFileSync(
      new URL("../openapi/cominavi-openapi.json", import.meta.url),
      "utf8",
    ),
  );
  for (const [path, entry] of Object.entries(paths)) {
    for (const method of Object.keys(entry as object)) {
      const concrete = path.replace(/\{[^}]+\}/g, "SECRET");
      assert.equal(
        classifyAPI(method.toUpperCase(), concrete)?.path,
        path,
        method + " " + path,
      );
    }
  }
});
test("HTTP errors and transactions share a template, and discard request data", async () => {
  const options = createHomepageSentryOptions();
  for (const [path, status, expected] of [
    [
      "/api/v2/catalogs/109/versions/SECRET/artifact",
      500,
      "/api/v2/catalogs/{comiketNo}/versions/{versionID}/artifact",
    ],
    ["/api/v2/me/favorites/SECRET", 401, "/api/v2/me/favorites/{eventNumber}"],
    ["/api/v2/unknown/SECRET", 404, "/api/v2/unmatched"],
  ] as const) {
    const request = {
      url: "https://cominavi.net" + path + "?q=SECRET",
      method: "GET",
      headers: { "X-Unknown": "SECRET" },
      data: "SECRET",
    };
    const event = {
      transaction: "GET /api/v2/*",
      request,
      contexts: {
        trace: {
          span_id: "1234123412341234",
          trace_id: "0123456789abcdef0123456789abcdef",
          data: {
            "http.response.status_code": status,
            "url.path": path,
            "http.response.body": "SECRET",
            "db.query.parameter.1": "SECRET",
          },
        },
      },
    };
    for (const sent of [
      await options.beforeSend?.(
        { ...structuredClone(event), type: undefined },
        {},
      ),
      await options.beforeSendTransaction?.(
        { ...structuredClone(event), type: "transaction" },
        {},
      ),
    ]) {
      assert.equal(sent?.transaction, "GET " + expected);
      assert.doesNotMatch(JSON.stringify(sent), /SECRET/);
      assert.equal(
        sent?.contexts?.trace?.data?.["http.response.status_code"],
        status,
      );
    }
  }
});

test("direct Hono routes share one template across request URLs and root spans", async () => {
  const options = createHomepageSentryOptions();
  for (const method of ["GET", "HEAD"]) {
    for (const [path, traffic, operation] of [
      ["/api/v2/health", "probe", "health"],
      [
        "/api/v2/review-demo/catalogs/c104/v2/{database}",
        "api",
        "reviewDemoCatalog",
      ],
    ] as const) {
      const url =
        "https://cominavi.net" +
        path.replace("{database}", "SECRET") +
        "?q=SECRET";
      const sent = await options.beforeSendTransaction?.(
        {
          type: "transaction",
          transaction: method + " /api/v2/*",
          request: { url, method },
          contexts: {
            trace: {
              span_id: "1234123412341234",
              trace_id: "0123456789abcdef0123456789abcdef",
              data: {
                "http.response.status_code": traffic === "probe" ? 503 : 200,
                "url.full": url,
              },
            },
          },
        },
        {},
      );
      assert.equal(sent?.transaction, method + " " + path);
      assert.equal(sent?.request?.url, "https://cominavi.net" + path);
      assert.equal(
        sent?.contexts?.trace?.data?.["url.full"],
        sent.request?.url,
      );
      assert.equal(sent?.tags?.operation, operation);
      assert.equal(sent?.tags?.traffic, traffic);
      assert.doesNotMatch(JSON.stringify(sent), /SECRET/);
    }
  }
});
