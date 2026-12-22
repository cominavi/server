import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import HomePage from "../src/components/pages/HomePage";
import PrivacyPage from "../src/components/pages/PrivacyPage";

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

test("the privacy body is server-rendered from TSX in Japanese and English", () => {
  const markup = renderToStaticMarkup(createElement(PrivacyPage));
  assert.match(markup, /<main class="privacy">/);
  assert.equal(markup.match(/class="privacy__number"/g)?.length, 5);
  assert.match(markup, /プライバシー<wbr\/>ポリシー/);
  assert.match(markup, /<h2>Privacy Policy<\/h2>/);
  assert.match(markup, /hello@mikunet\.llc/);
});

test("Astro pages are thin zero-hydration wrappers around TSX", async () => {
  const [home, privacy] = await Promise.all([
    readFile(new URL("../src/pages/index.astro", import.meta.url), "utf8"),
    readFile(new URL("../src/pages/privacy.astro", import.meta.url), "utf8"),
  ]);
  assert.match(
    home,
    /<HomePage\s+appStoreURL=\{env\.COMINAVI_APP_STORE_URL\}\s+testFlightURL=\{env\.COMINAVI_TESTFLIGHT_URL\}\s+\/>/,
  );
  assert.match(privacy, /<PrivacyPage \/>/);
  assert.doesNotMatch(`${home}\n${privacy}`, /client:/);
});
