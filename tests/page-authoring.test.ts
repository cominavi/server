import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import HomePage from "../src/components/pages/HomePage";
import LanguageSwitch from "../src/components/pages/LanguageSwitch";
import PrivacyPage from "../src/components/pages/PrivacyPage";
import { siteCopy } from "../src/components/pages/site-copy";
import { homePath, siteLocales } from "../src/components/pages/site-locale";

test("the homepage body is server-rendered from TSX with all seven features", () => {
  const appStoreURL = "https://apps.apple.com/jp/app/id6795657806";
  const testFlightURL = "https://testflight.apple.com/join/HrDC1xuC";
  const markup = renderToStaticMarkup(
    createElement(HomePage, { appStoreURL, testFlightURL }),
  );
  assert.match(markup, /<main class="home">/);
  assert.equal(markup.match(/class="feature-item"/g)?.length, 7);
  assert.match(
    markup,
    /aria-label="ComiNavi ホーム"><svg class="brand-mark" aria-hidden="true"><use href="#brand-cominavi"><\/use><\/svg><span>ComiNavi<\/span>/,
  );
  assert.match(markup, /コミケ非公式<wbr\/>ナビゲーション<wbr\/>アプリ/);
  assert.match(
    markup,
    /class="home-hero__live">リアルタイムで、<wbr\/>いっしょに計画する。/,
  );
  assert.match(markup, /class="home-shared__live-phrase"/);
  assert.match(markup, /変更をリアルタイムで共有/);
  assert.match(
    markup,
    /href="https:\/\/testflight\.apple\.com\/join\/HrDC1xuC"/,
  );
  assert.match(markup, /ベータ版を TestFlight で試す/);
  assert.match(
    markup,
    /href="https:\/\/apps\.apple\.com\/jp\/app\/id6795657806"/,
  );
  assert.match(markup, /App Store で入手/);
  assert.match(markup, /プライバシー \/ Privacy/);
});

test("the homepage renders every language with the same structure", () => {
  const appStoreURL = "https://apps.apple.com/jp/app/id6795657806";
  const testFlightURL = "https://testflight.apple.com/join/HrDC1xuC";
  for (const locale of siteLocales) {
    const markup = renderToStaticMarkup(
      createElement(HomePage, { appStoreURL, testFlightURL, locale }),
    );
    assert.equal(markup.match(/class="feature-item"/g)?.length, 7, locale);
    assert.equal(markup.match(/class="ready-step"/g)?.length, 3, locale);
    assert.match(markup, /<section class="home-ready" id="c109"/, locale);
    for (const day of ["2026-12-29", "2026-12-30", "2026-12-31"]) {
      assert.ok(markup.includes(`<time dateTime="${day}">`), locale);
    }
    // The route and the Shared Plans passage keep their realtime emphasis.
    assert.equal(markup.match(/class="home-hero__live"/g)?.length, 1, locale);
    assert.equal(markup.match(/class="home-live-word"/g)?.length, 2, locale);
    // No copy mark reaches the page.
    assert.doesNotMatch(markup, /\{\{|\}\}|\[\[|\]\]|&lt;&lt;|\|/, locale);
    // The language switch links every language's own homepage.
    for (const other of siteLocales) {
      assert.ok(
        markup.includes(
          `<a href="${homePath(other)}" hrefLang="${other}" lang="${other}"`,
        ),
        `${locale} links ${other}`,
      );
    }
    assert.equal(markup.match(/aria-current="page"/g)?.length, 1, locale);
  }
});

test("the privacy body is server-rendered from TSX in Japanese and English", () => {
  const markup = renderToStaticMarkup(createElement(PrivacyPage));
  assert.match(markup, /<main class="privacy">/);
  assert.equal(markup.match(/class="privacy__number"/g)?.length, 5);
  assert.match(markup, /プライバシー<wbr\/>ポリシー/);
  assert.match(markup, /<h2>Privacy Policy<\/h2>/);
  assert.match(markup, /hello@mikunet\.llc/);
});

test("Astro pages are thin zero-hydration wrappers around TSX", async () => {
  const [home, localized, privacy] = await Promise.all([
    readFile(new URL("../src/pages/index.astro", import.meta.url), "utf8"),
    readFile(
      new URL("../src/pages/[locale]/index.astro", import.meta.url),
      "utf8",
    ),
    readFile(new URL("../src/pages/privacy.astro", import.meta.url), "utf8"),
  ]);
  assert.match(
    home,
    /<HomePage\s+appStoreURL=\{env\.COMINAVI_APP_STORE_URL\}\s+testFlightURL=\{env\.COMINAVI_TESTFLIGHT_URL\}\s+\/>/,
  );
  assert.match(
    localized,
    /<HomePage\s+appStoreURL=\{env\.COMINAVI_APP_STORE_URL\}\s+testFlightURL=\{env\.COMINAVI_TESTFLIGHT_URL\}\s+locale=\{locale\}\s+\/>/,
  );
  assert.match(privacy, /<PrivacyPage \/>/);
  assert.doesNotMatch(`${home}\n${localized}\n${privacy}`, /client:/);
  // Both homepage wrappers declare every language to search engines.
  assert.match(home, /alternates=\{homeAlternates\(\)\}/);
  assert.match(localized, /alternates=\{homeAlternates\(\)\}/);
});

test("the invitation page never puts the language into its URL", async () => {
  // The iOS app accepts https://cominavi.net/join/<token> only without a query
  // or a fragment (SharedPlanInvitationLink.token(from:)), and the universal
  // link covers /join/* only. A language in the URL would make a shared or
  // copied link stop opening the app.
  const join = await readFile(
    new URL("../src/pages/join/[token].astro", import.meta.url),
    "utf8",
  );
  assert.match(join, /negotiateSiteLocale\(/);
  assert.doesNotMatch(join, /searchParams|Astro\.url\.search|\?lang=/);
  assert.match(join, /"Vary", "Accept-Language, Cookie"/);
  assert.match(join, /const fallbackURL = `cominavi:\/\/join\/\$\{/);

  // The switch stores the language for /join only and loads the same URL
  // again. It never writes the address.
  const script = await readFile(
    new URL("../src/scripts/language-switch.ts", import.meta.url),
    "utf8",
  );
  assert.match(script, /location\.reload\(\)/);
  assert.match(script, /Path=\/join;/);
  assert.doesNotMatch(
    script,
    /location\.(href|search|hash|assign|replace)|history\.|URLSearchParams/,
  );

  const markup = renderToStaticMarkup(
    createElement(LanguageSwitch, {
      current: "ja",
      label: "言語",
      mode: "preference",
    }),
  );
  assert.doesNotMatch(markup, /<a /);
  assert.equal(markup.match(/<button type="button"/g)?.length, 5);
  // Without the script nothing can store the choice, so the control is hidden.
  assert.match(markup, /<details class="lang-switch"[^>]* hidden=""/);
});

test("an invitation that could not be checked is not called unavailable", async () => {
  const join = await readFile(
    new URL("../src/pages/join/[token].astro", import.meta.url),
    "utf8",
  );
  // Only an answer of the service (a preview or its 404) counts as checked. A
  // request that the limiter stops and a failed lookup leave the link open.
  assert.match(join, /let isChecked = false;/);
  assert.match(
    join,
    /isChecked = error instanceof ServiceError && error\.status === 404;/,
  );
  // Every link of the right form has the button into the app, in the valid
  // state and in both problem states.
  assert.match(join, /const canOpenInApp = \/\^\[A-Za-z0-9_-\]\{12\}\$\//);
  assert.equal(join.match(/href=\{fallbackURL\}/g)?.length, 2);
  for (const copy of Object.values(siteCopy)) {
    const { unavailable, unchecked } = copy.invite;
    assert.notEqual(unchecked.title, unavailable.title);
    assert.notEqual(unchecked.status, unavailable.status);
    assert.match(unchecked.lead, /ComiNavi/);
  }
});

test("no page waits for the web font", async () => {
  const layout = await readFile(
    new URL("../src/layouts/Layout.astro", import.meta.url),
    "utf8",
  );
  const [scripted] = layout.split("<noscript>");
  const sheets = scripted.match(/<link\s+rel="stylesheet"[^>]*>/g) ?? [];
  assert.equal(sheets.length, 1);
  assert.match(sheets[0] ?? "", /media="print"/);
  assert.match(sheets[0] ?? "", /onload="this\.media='all'"/);
  // The other languages do not use it and do not ask for it.
  assert.match(layout, /lang === "ja" \? \(/);
});
