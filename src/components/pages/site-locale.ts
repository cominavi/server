// Languages of the public pages. Japanese is the source; the other four match
// the languages of the iOS app.
export const siteLocales = ["ja", "en", "zh-Hans", "zh-Hant", "ko"] as const;

export type SiteLocale = (typeof siteLocales)[number];

export const defaultSiteLocale: SiteLocale = "ja";

/** Each language's own name, as the language switch shows it. */
export const siteLocaleNames: Record<SiteLocale, string> = {
  ja: "日本語",
  en: "English",
  "zh-Hans": "简体中文",
  "zh-Hant": "繁體中文",
  ko: "한국어",
};

/**
 * The cookie that the language switch writes. The invitation page reads it,
 * because that page cannot carry a language in its URL: the iOS app accepts
 * `https://cominavi.net/join/<token>` only without a query or a fragment, and
 * the universal link covers `/join/*` only.
 */
export const siteLocaleCookie = "cominavi_lang";

const homePaths: Record<SiteLocale, string> = {
  ja: "/",
  en: "/en/",
  "zh-Hans": "/zh-hans/",
  "zh-Hant": "/zh-hant/",
  ko: "/ko/",
};

/** The homepage of a language. Japanese keeps `/`. */
export function homePath(locale: SiteLocale): string {
  return homePaths[locale];
}

/** The `[locale]` route parameter of a language other than Japanese. */
export function homeRouteParameter(locale: SiteLocale): string {
  return homePaths[locale].replaceAll("/", "");
}

/**
 * The `hreflang` links of the homepage: every language, and English as the
 * default for a reader whose language the site does not have, as on the
 * invitation page.
 */
export function homeAlternates(): Array<{ hreflang: string; path: string }> {
  return [
    ...siteLocales.map((locale) => ({
      hreflang: locale,
      path: homePath(locale),
    })),
    { hreflang: "x-default", path: homePath("en") },
  ];
}

export function isSiteLocale(value: unknown): value is SiteLocale {
  return (siteLocales as readonly string[]).includes(value as string);
}

/**
 * The site language of one BCP 47 tag, or null when the site has none for it.
 * Chinese without a script follows its region: Taiwan, Hong Kong, and Macau
 * read Traditional, every other Chinese tag reads Simplified.
 */
export function siteLocaleForTag(tag: string): SiteLocale | null {
  const parts = tag.trim().toLowerCase().split(/[-_]/);
  switch (parts[0]) {
    case "ja":
      return "ja";
    case "en":
      return "en";
    case "ko":
      return "ko";
    case "zh": {
      const rest = parts.slice(1);
      if (rest.includes("hant")) return "zh-Hant";
      if (rest.includes("hans")) return "zh-Hans";
      return rest.some((part) => ["tw", "hk", "mo"].includes(part))
        ? "zh-Hant"
        : "zh-Hans";
    }
    default:
      return null;
  }
}

/**
 * The language for a request that cannot name one in its URL.
 *
 * 1. The cookie that the language switch wrote, when it names a site language.
 * 2. The first `Accept-Language` range, by descending quality, that the site
 *    has. A range with `q=0` is refused, never chosen.
 * 3. English, when the header names languages but none of ours: a reader who
 *    asked for French is more likely to read English than Japanese.
 * 4. Japanese, when there is no header at all.
 */
export function negotiateSiteLocale(
  acceptLanguage: string | null | undefined,
  cookieHeader?: string | null,
): SiteLocale {
  const chosen = cookieValue(cookieHeader, siteLocaleCookie);
  if (isSiteLocale(chosen)) return chosen;

  const ranges = (acceptLanguage ?? "")
    .split(",")
    .map((entry, index) => {
      const [tag = "", ...parameters] = entry.split(";");
      // A quality that is not a number from 0 to 1 refuses its language:
      // a malformed value must not outrank a well-formed one.
      const quality = parameters
        .map((parameter) => /^\s*q\s*=(.*)$/i.exec(parameter)?.[1].trim())
        .find((value) => value !== undefined);
      const q =
        quality === undefined
          ? 1
          : /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(quality)
            ? Number(quality)
            : 0;
      return { tag: tag.trim(), q, index };
    })
    .filter((range) => range.tag !== "" && range.tag !== "*" && range.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  if (ranges.length === 0) return defaultSiteLocale;
  for (const range of ranges) {
    const locale = siteLocaleForTag(range.tag);
    if (locale) return locale;
  }
  return "en";
}

function cookieValue(
  header: string | null | undefined,
  name: string,
): string | null {
  for (const pair of (header ?? "").split(";")) {
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    if (pair.slice(0, separator).trim() !== name) continue;
    const raw = pair.slice(separator + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return null;
    }
  }
  return null;
}

/** The guide for a venue without a connection. It is in Japanese only. */
export const offlineGuidePath = "/guide/offline/";
