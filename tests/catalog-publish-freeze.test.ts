import assert from "node:assert/strict";
import test from "node:test";
import {
  activeCatalogPublishFreeze,
  assertCatalogPublishAllowed,
  catalogPublishFreezes,
  CatalogPublishFreezeError,
} from "../tools/catalog-publish-freeze";

const window = [
  {
    reason: "a test event",
    from: "2026-12-28T18:00:00+09:00",
    until: "2026-12-31T17:00:00+09:00",
  },
];

test("a publish freeze includes its start and excludes its end", () => {
  const at = (value: string) =>
    activeCatalogPublishFreeze(new Date(value), window)?.reason ?? null;
  assert.equal(at("2026-12-28T17:59:59+09:00"), null);
  assert.equal(at("2026-12-28T18:00:00+09:00"), "a test event");
  // The same instant in UTC: the window does not depend on the local zone.
  assert.equal(at("2026-12-28T09:00:00Z"), "a test event");
  assert.equal(at("2026-12-31T16:59:59+09:00"), "a test event");
  assert.equal(at("2026-12-31T17:00:00+09:00"), null);
});

test("a publication inside a freeze needs the operator's explicit choice", () => {
  const inside = new Date("2026-12-29T10:30:00+09:00");
  assert.throws(
    () => assertCatalogPublishAllowed(inside, false, window),
    (error: unknown) =>
      error instanceof CatalogPublishFreezeError &&
      /frozen for a test event/.test(error.message) &&
      /--ignore-publish-freeze/.test(error.message) &&
      /Nothing was sent/.test(error.message),
  );
  // A publication that started before the freeze has sent its uploads.
  assert.throws(
    () => assertCatalogPublishAllowed(inside, false, window, true),
    (error: unknown) =>
      error instanceof CatalogPublishFreezeError &&
      /no version became active/.test(error.message) &&
      !/Nothing was sent/.test(error.message),
  );
  assert.doesNotThrow(() => assertCatalogPublishAllowed(inside, true, window));
  assert.doesNotThrow(() =>
    assertCatalogPublishAllowed(
      new Date("2026-12-27T21:00:00+09:00"),
      false,
      window,
    ),
  );
});

test("an invalid freeze or clock fails closed", () => {
  assert.throws(() =>
    activeCatalogPublishFreeze(new Date("2026-12-29T00:00:00Z"), [
      { reason: "reversed", from: window[0]!.until, until: window[0]!.from },
    ]),
  );
  assert.throws(() =>
    activeCatalogPublishFreeze(new Date("2026-12-29T00:00:00Z"), [
      { reason: "unreadable", from: "soon", until: window[0]!.until },
    ]),
  );
  assert.throws(() => activeCatalogPublishFreeze(new Date(Number.NaN), window));
});

test("the checked-in freeze covers the three days of Comiket 109", () => {
  const frozen = (value: string) =>
    activeCatalogPublishFreeze(new Date(value)) !== null;
  assert.equal(catalogPublishFreezes.length >= 1, true);
  assert.equal(frozen("2026-12-27T23:00:00+09:00"), false);
  assert.equal(frozen("2026-12-28T17:59:59+09:00"), false);
  assert.equal(frozen("2026-12-28T18:00:00+09:00"), true);
  assert.equal(frozen("2026-12-29T08:00:00+09:00"), true);
  assert.equal(frozen("2026-12-30T12:00:00+09:00"), true);
  assert.equal(frozen("2026-12-31T16:59:59+09:00"), true);
  assert.equal(frozen("2026-12-31T17:00:00+09:00"), false);
});
