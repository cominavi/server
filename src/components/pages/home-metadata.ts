import { siteCopy } from "./site-copy";
import { homePath, siteLocales, type SiteLocale } from "./site-locale";

const origin = "https://cominavi.net";
const organization = `${origin}/#organization`;

/** The picture that a shared link of the homepage shows, 1200 × 630. */
export function homeSocialImage(locale: SiteLocale): string {
  return `/media/og/${locale.toLowerCase()}.jpg`;
}

/**
 * The App Store link of a page. The configured link opens the Japanese store;
 * a link without a country lets the App Store choose the store of the visitor.
 */
export function homeAppStoreURL(locale: SiteLocale, configured: string) {
  return locale === "ja"
    ? configured
    : configured.replace(/^(https:\/\/apps\.apple\.com)\/[a-z]{2}\//, "$1/");
}

/** The name of the app and the site in the language of a page. */
export function siteName(lang: string): string {
  return lang === "ja" ? "コミナビ" : "ComiNavi";
}

/**
 * The schema.org description of the homepage. Every statement is also visible
 * on the page or in the App Store. The app has no rating here: a rating must
 * come from real reviews that the page shows.
 */
export function homeStructuredData(
  locale: SiteLocale,
  appStoreURL: string,
): object {
  const { home } = siteCopy[locale];
  const url = `${origin}${homePath(locale)}`;
  const name = siteName(locale);
  const alternateName = siteName(locale === "ja" ? "en" : "ja");
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": organization,
        name,
        alternateName,
        url: `${origin}/`,
        logo: `${origin}/cominavi-app-icon.png`,
      },
      {
        "@type": "WebSite",
        "@id": `${origin}/#website`,
        name,
        alternateName,
        url: `${origin}/`,
        inLanguage: [...siteLocales],
        publisher: { "@id": organization },
      },
      {
        "@type": "MobileApplication",
        "@id": `${origin}/#app`,
        name,
        alternateName,
        description: home.documentDescription,
        url,
        image: `${origin}/cominavi-app-icon.png`,
        screenshot: ["table", "search", "menu"].map(
          (name) => `${origin}/media/home/${name}-720.webp`,
        ),
        applicationCategory: "TravelApplication",
        operatingSystem: "iOS 18, iPadOS 18",
        installUrl: appStoreURL,
        inLanguage: [...siteLocales],
        isAccessibleForFree: true,
        offers: { "@type": "Offer", price: 0, priceCurrency: "JPY" },
        publisher: { "@id": organization },
      },
      {
        "@type": "VideoObject",
        "@id": `${url}#demo`,
        name: home.demo.label,
        description: home.documentDescription,
        thumbnailUrl: `${origin}/media/home/poster-590.webp`,
        contentUrl: `${origin}/media/home/demo.mp4`,
        // The day on which this video went live. Change it with the file.
        uploadDate: "2026-12-27T02:45:00+09:00",
        duration: "PT15S",
        publisher: { "@id": organization },
      },
      {
        "@type": "FAQPage",
        "@id": `${url}#faq`,
        inLanguage: locale,
        mainEntity: home.faq.items.map((item) => ({
          "@type": "Question",
          name: item.question,
          acceptedAnswer: { "@type": "Answer", text: item.answer },
        })),
      },
    ],
  };
}
