import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import HomePage from "../src/components/pages/HomePage";
import LanguageSwitch from "../src/components/pages/LanguageSwitch";
import OfflineGuidePage from "../src/components/pages/OfflineGuidePage";
import PrivacyPage from "../src/components/pages/PrivacyPage";
import {
  homeAppStoreURL,
  homeSocialImage,
  homeStructuredData,
} from "../src/components/pages/home-metadata";
import { siteCopy } from "../src/components/pages/site-copy";
import { homePath, siteLocales } from "../src/components/pages/site-locale";
import { GET as sitemap } from "../src/pages/sitemap.xml";

const appStoreURL = "https://apps.apple.com/jp/app/id6795657806";
const testFlightURL = "https://testflight.apple.com/join/HrDC1xuC";

test("the homepage renders every language with the same structure", async () => {
  const media = new Set(
    await readdir(new URL("../public/media/home/", import.meta.url)),
  );
  for (const locale of siteLocales) {
    const { home } = siteCopy[locale];
    const markup = renderToStaticMarkup(
      createElement(HomePage, { appStoreURL, testFlightURL, locale }),
    );
    assert.match(markup, /<main class="home">/, locale);
    assert.equal(markup.match(/<h1>/g)?.length, 1, locale);
    // The App Store action stands before the first picture and at the end.
    assert.equal(
      markup.match(
        /class="store-button" href="https:\/\/apps\.apple\.com\/jp\/app\/id6795657806"/g,
      )?.length,
      2,
      locale,
    );
    assert.ok(
      markup.indexOf('class="store-button"') < markup.indexOf("<picture>"),
      locale,
    );
    assert.ok(markup.includes(`href="${testFlightURL}"`), locale);
    // Each feature of the demo video links to its passage.
    for (const id of ["map", "search", "menu", "shared"]) {
      assert.ok(markup.includes(`href="#${id}" data-demo-start=`), locale);
      assert.ok(markup.includes(`id="${id}"`), locale);
    }
    // Invitations and older links use these names.
    for (const id of ["features", "shared-plans"]) {
      assert.ok(markup.includes(`id="${id}"`), `${locale} ${id}`);
    }
    // The video never starts by itself: the script asks for the motion
    // preference first.
    assert.match(markup, /<video [^>]*playsInline=""/, locale);
    assert.doesNotMatch(markup, /autoplay/i, locale);
    // Every picture exists and has a size, so nothing moves while it loads.
    for (const [, file] of markup.matchAll(/\/media\/home\/([\w.-]+)/g)) {
      assert.ok(media.has(file), `${locale} ${file}`);
    }
    for (const [image] of markup.matchAll(/<img [^>]*>/g)) {
      assert.match(image, /width="\d+" height="\d+"/, locale);
      assert.match(image, / alt="/, locale);
    }
    assert.equal(markup.match(/class="ready-step"/g)?.length, 3, locale);
    for (const day of ["2026-12-29", "2026-12-30", "2026-12-31"]) {
      assert.ok(markup.includes(`<time dateTime="${day}">`), locale);
    }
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

    // The questions of the structured data are the visible ones, and nothing
    // claims a rating.
    const data = JSON.stringify(homeStructuredData(locale, appStoreURL));
    for (const { question, answer } of home.faq.items) {
      assert.ok(markup.includes(question), `${locale} ${question}`);
      assert.ok(markup.includes(answer), `${locale} ${answer}`);
      assert.ok(data.includes(JSON.stringify(question)), locale);
      assert.ok(data.includes(JSON.stringify(answer)), locale);
    }
    assert.doesNotMatch(data, /aggregateRating|"review/i, locale);
    await access(
      new URL(`../public${homeSocialImage(locale)}`, import.meta.url),
    );
  }
});

test("only the Japanese page links the Japanese App Store", () => {
  for (const locale of siteLocales) {
    assert.equal(
      homeAppStoreURL(locale, appStoreURL),
      locale === "ja" ? appStoreURL : "https://apps.apple.com/app/id6795657806",
    );
  }
});

test("the sitemap names the public pages and robots.txt names the sitemap", async () => {
  const response = (await sitemap({
    site: new URL("https://cominavi.net"),
  } as Parameters<typeof sitemap>[0])) as Response;
  const xml = await response.text();
  assert.deepEqual(
    [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url),
    [
      ...siteLocales.map((locale) => `https://cominavi.net${homePath(locale)}`),
      "https://cominavi.net/guide/offline/",
      "https://cominavi.net/privacy/",
    ],
  );
  assert.equal(xml.match(/hreflang="x-default"/g)?.length, siteLocales.length);
  const robots = await readFile(
    new URL("../public/robots.txt", import.meta.url),
    "utf8",
  );
  assert.match(robots, /^Sitemap: https:\/\/cominavi\.net\/sitemap\.xml$/m);
});

test("the offline guide names the app unofficial and uses existing pictures", async () => {
  const markup = renderToStaticMarkup(
    createElement(OfflineGuidePage, { appStoreURL, testFlightURL }),
  );
  assert.equal(markup.match(/<h1>/g)?.length, 1);
  assert.match(
    markup,
    /<p class="home-hero__badge">非公式アプリ[^<]*<\/p><h1>/,
  );
  assert.ok(markup.includes(siteCopy.ja.home.footer.trademark));
  assert.ok(markup.includes(`href="${appStoreURL}"`));
  for (const [, file] of markup.matchAll(/\/media\/home\/([\w.-]+)/g)) {
    await access(new URL(`../public/media/home/${file}`, import.meta.url));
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
    /<HomePage\s+appStoreURL=\{appStoreURL\}\s+testFlightURL=\{env\.COMINAVI_TESTFLIGHT_URL\}\s+locale=\{locale\}\s+\/>/,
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
  assert.match(layout, /lang === "ja" && roundedFont \? \(/);
});
