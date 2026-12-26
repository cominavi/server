import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Rich } from "../src/components/pages/RichText";
import { siteCopy } from "../src/components/pages/site-copy";
import {
  homeAlternates,
  homePath,
  homeRouteParameter,
  negotiateSiteLocale,
  siteLocaleCookie,
  siteLocaleForTag,
  siteLocales,
} from "../src/components/pages/site-locale";

test("a language tag maps to the site language that its readers read", () => {
  assert.equal(siteLocaleForTag("ja-JP"), "ja");
  assert.equal(siteLocaleForTag("en-GB"), "en");
  assert.equal(siteLocaleForTag("ko"), "ko");
  assert.equal(siteLocaleForTag("zh"), "zh-Hans");
  assert.equal(siteLocaleForTag("zh-CN"), "zh-Hans");
  assert.equal(siteLocaleForTag("zh-SG"), "zh-Hans");
  assert.equal(siteLocaleForTag("zh-Hans-HK"), "zh-Hans");
  assert.equal(siteLocaleForTag("zh-TW"), "zh-Hant");
  assert.equal(siteLocaleForTag("zh-HK"), "zh-Hant");
  assert.equal(siteLocaleForTag("zh-MO"), "zh-Hant");
  assert.equal(siteLocaleForTag("zh-Hant-CN"), "zh-Hant");
  assert.equal(siteLocaleForTag("ZH_hant"), "zh-Hant");
  assert.equal(siteLocaleForTag("fr-FR"), null);
  assert.equal(siteLocaleForTag(""), null);
});

test("Accept-Language chooses by quality, then by order", () => {
  assert.equal(negotiateSiteLocale("zh-CN,zh;q=0.9,en;q=0.8"), "zh-Hans");
  assert.equal(negotiateSiteLocale("zh-TW,zh;q=0.9,ja;q=0.8"), "zh-Hant");
  assert.equal(negotiateSiteLocale("ko-KR,ko;q=0.9,en-US;q=0.8"), "ko");
  assert.equal(negotiateSiteLocale("en-US,en;q=0.9"), "en");
  assert.equal(negotiateSiteLocale("ja"), "ja");
  // Quality wins over position.
  assert.equal(negotiateSiteLocale("en;q=0.5, ko;q=0.9"), "ko");
  // A language that the site lacks is skipped, not chosen.
  assert.equal(negotiateSiteLocale("fr-FR,fr;q=0.9,ja;q=0.5"), "ja");
  // q=0 refuses a language.
  assert.equal(negotiateSiteLocale("ja;q=0, ko;q=0.3"), "ko");
  // A quality that is malformed or above 1 refuses its language too.
  assert.equal(negotiateSiteLocale("en;q=abc, ja"), "ja");
  assert.equal(negotiateSiteLocale("en;q=1.5, ko;q=0.9"), "ko");
  assert.equal(negotiateSiteLocale("en;q=1.5.5, ja;q=0.9"), "ja");
  assert.equal(negotiateSiteLocale("en;q=, ko;q=0.1"), "ko");
  assert.equal(
    negotiateSiteLocale("zh-TW ; Q = 1.000 , ja;q=0.999"),
    "zh-Hant",
  );
});

test("a reader of no site language gets English, and no header gets Japanese", () => {
  assert.equal(negotiateSiteLocale("fr-FR,fr;q=0.9,de;q=0.8"), "en");
  assert.equal(negotiateSiteLocale(null), "ja");
  assert.equal(negotiateSiteLocale(""), "ja");
  assert.equal(negotiateSiteLocale("*"), "ja");
  assert.equal(negotiateSiteLocale(";;;,,"), "ja");
});

test("the language switch cookie wins over Accept-Language", () => {
  assert.equal(
    negotiateSiteLocale("ja", `other=1; ${siteLocaleCookie}=zh-Hant`),
    "zh-Hant",
  );
  assert.equal(
    negotiateSiteLocale("ja", `${siteLocaleCookie}=zh-Hans; other=1`),
    "zh-Hans",
  );
  // A value that is not a site language is ignored.
  assert.equal(negotiateSiteLocale("ko", `${siteLocaleCookie}=fr`), "ko");
  assert.equal(negotiateSiteLocale("ko", `${siteLocaleCookie}=%E0%A4%A`), "ko");
  assert.equal(negotiateSiteLocale("ko", `x${siteLocaleCookie}=en`), "ko");
});

test("each language has its own homepage path and Japanese keeps the root", () => {
  assert.equal(homePath("ja"), "/");
  assert.deepEqual(
    siteLocales.filter((locale) => locale !== "ja").map(homeRouteParameter),
    ["en", "zh-hans", "zh-hant", "ko"],
  );
  assert.deepEqual(homeAlternates(), [
    { hreflang: "ja", path: "/" },
    { hreflang: "en", path: "/en/" },
    { hreflang: "zh-Hans", path: "/zh-hans/" },
    { hreflang: "zh-Hant", path: "/zh-hant/" },
    { hreflang: "ko", path: "/ko/" },
    // A reader of no site language gets English, as on the invitation page.
    { hreflang: "x-default", path: "/en/" },
  ]);
  // No language path collides with a route that the Worker or the universal
  // link owns.
  for (const locale of siteLocales) {
    assert.doesNotMatch(
      homePath(locale),
      /^\/(join|auth|oauth|api|privacy|\.well-known)\b/,
    );
  }
});

// Every string of a copy object, with the path that names it.
function strings(
  value: unknown,
  path = "",
): Array<{ path: string; text: string }> {
  if (typeof value === "string") return [{ path, text: value }];
  if (typeof value === "function") {
    return [
      { path, text: String((value as (argument: unknown) => unknown)(109)) },
    ];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => strings(entry, `${path}[${index}]`));
  }
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, entry]) =>
      strings(entry, path ? `${path}.${key}` : key),
    );
  }
  return [];
}

test("every language has the same copy, with balanced marks", () => {
  const paths = (locale: (typeof siteLocales)[number]) =>
    strings(siteCopy[locale]).map((entry) => entry.path);
  for (const locale of siteLocales) {
    assert.deepEqual(paths(locale), paths("ja"), locale);
    for (const { path, text } of strings(siteCopy[locale])) {
      assert.notEqual(text.trim(), "", `${locale} ${path}`);
      for (const [open, close] of [
        ["{{", "}}"],
        ["[[", "]]"],
        ["<<", ">>"],
      ]) {
        assert.equal(
          text.split(open).length,
          text.split(close).length,
          `${locale} ${path}: unbalanced ${open}`,
        );
      }
      assert.doesNotMatch(
        text,
        /\.\.\./,
        `${locale} ${path}: write … as one character`,
      );
    }
  }
});

test("the copy states the account, the download, and the days as the app has them", () => {
  for (const locale of siteLocales) {
    const { ready } = siteCopy[locale];
    const [account, catalog] = ready.steps;
    // The Circle.ms guideline sentence of the app (Profile.xcstrings,
    // "Features that use Circle.ms work only with …"), in both forms.
    for (const text of [account.shortDetail]) {
      assert.match(text, /Circle\.ms/, locale);
      assert.match(text, /Gold/, locale);
    }
    // More than 500 MB: true for the 523 MB C109 catalog and for a refreshed
    // one. No exact size that a new catalog version would make false.
    for (const text of [ready.shortCatalogDetailC109]) {
      assert.match(text, /500 ?MB/, locale);
      assert.doesNotMatch(text, /523/, locale);
    }
    assert.doesNotMatch(catalog.shortDetail, /MB|C109/, locale);
    // Tuesday 29, Wednesday 30, and Thursday 31 December.
    assert.deepEqual(
      ready.days.map((day) => /(?:12|Dec)\D*(\d{2})/.exec(day.date)?.[1]),
      ["29", "30", "31"],
      locale,
    );
    const weekdays: Record<string, [string, string, string]> = {
      ja: ["火", "水", "木"],
      en: ["Tue", "Wed", "Thu"],
      "zh-Hans": ["周二", "周三", "周四"],
      "zh-Hant": ["週二", "週三", "週四"],
      ko: ["화", "수", "목"],
    };
    ready.days.forEach((day, index) => {
      assert.ok(
        day.date.includes(weekdays[locale][index]),
        `${locale} ${day.date}`,
      );
    });
    // The organizer asks for links to the top page.
    assert.equal(ready.official.href, "https://www.comiket.co.jp/", locale);
  }
});

test("the copy promises no tags and no other sign-in for C109", () => {
  // Google and Apple sign-in are allowlist-only. The public pages must stay
  // true either way.
  const banned =
    /タグ|\btags?\b|标签|標籤|태그|Google|Apple ?ID|Sign in with Apple|Appleで/i;
  for (const locale of siteLocales) {
    for (const { path, text } of strings(siteCopy[locale])) {
      assert.doesNotMatch(text, banned, `${locale} ${path}`);
    }
  }
});

test("the homepage says that the app is unofficial and names the trademarks", () => {
  // The names of the event belong to COMIKET Inc. The page uses them only for
  // the event, never as a name of the app or of a feature.
  const eventNames =
    /コミックマーケット|コミケ|Comic Market|Comiket|Comike|코미케/i;
  const unofficial: Record<string, RegExp> = {
    ja: /非公式/,
    en: /unofficial/i,
    "zh-Hans": /非官方/,
    "zh-Hant": /非官方/,
    ko: /비공식/,
  };
  for (const locale of siteLocales) {
    const { home } = siteCopy[locale];
    // The owner wants the name in the title and the H1. The line below the H1
    // says "unofficial", and no feature has the name.
    assert.match(home.hero.title, eventNames, locale);
    assert.match(home.documentTitle, eventNames, locale);
    for (const feature of [home.demo, home.nav]) {
      assert.doesNotMatch(JSON.stringify(feature), eventNames, locale);
    }
    for (const text of [
      home.documentTitle,
      home.documentDescription,
      home.hero.subtitle,
      home.footer.trademark,
    ]) {
      assert.match(text, unofficial[locale], locale);
    }
    assert.match(home.footer.trademark, eventNames, locale);
    assert.match(home.footer.trademark, /Circle\.ms/, locale);
  }
});

test("Chinese copy follows the style rules of the iOS string catalogs", () => {
  // ios/Scripts/check-xcstrings.sh: no full stop at the end of a value, no
  // banned term, and the protected names kept in Latin letters.
  const bannedTerms = [
    "先生",
    "老板",
    "老闆",
    "业主",
    "業主",
    "擁有者",
    "课文",
    "課文",
  ];
  const translatedNames =
    /コミケ|コミックマーケット|同人誌即売会|东京国际展示场|東京國際展示場|东京Big Sight|東京Big Sight|有明/;
  for (const locale of ["zh-Hans", "zh-Hant"] as const) {
    for (const { path, text } of strings(siteCopy[locale])) {
      assert.doesNotMatch(
        text,
        /。$/,
        `${locale} ${path} ends with a full stop`,
      );
      for (const term of bannedTerms) {
        assert.ok(!text.includes(term), `${locale} ${path} uses ${term}`);
      }
      assert.doesNotMatch(text, translatedNames, `${locale} ${path}`);
    }
    assert.equal(siteCopy[locale].ready.place, "Tokyo Big Sight");
    assert.equal(siteCopy[locale].invite.eventName(109), "Comic Market 109");
  }
  // Neither script has common characters of the other one.
  const all = (locale: "zh-Hans" | "zh-Hant") =>
    strings(siteCopy[locale])
      .map((entry) => entry.text)
      .join("\n");
  assert.doesNotMatch(
    all("zh-Hans"),
    /[帳號錄圖畫經實時間們這為與國會場開關說話買賣]/u,
  );
  assert.doesNotMatch(
    all("zh-Hant"),
    /[账号录图画经实们这为与国会场开关说话买卖计划团边还过达连适选购费资转载页顶顺颜馆马难随间闭览觉认让记设访识词试该语请课负责]/u,
  );
});

test("a copy mark is a mark only when it is whole", () => {
  const render = (text: string) =>
    renderToStaticMarkup(createElement(Rich, { text }));
  assert.equal(render("a|b"), "a<wbr/>b");
  assert.equal(
    render("at [[Tokyo Big Sight]]"),
    'at <span class="nowrap">Tokyo Big Sight</span>',
  );
  assert.equal(
    render("<<Shared Plans>>"),
    '<span lang="en">Shared Plans</span>',
  );
  // Without a `live` renderer the emphasis is plain text; marks nest.
  assert.equal(
    render("{{a [[b c]]}} d"),
    'a <span class="nowrap">b c</span> d',
  );
  // An unbalanced mark stays as text and loses no character.
  assert.equal(render("a {{b"), "a {{b");
  assert.equal(render("[[a"), "[[a");
  assert.equal(render("a ]] b"), "a ]] b");
  assert.equal(render(""), "");
});
