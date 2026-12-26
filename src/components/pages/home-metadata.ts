import { siteCopy } from "./site-copy";
import { homePath, siteLocales, type SiteLocale } from "./site-locale";

const origin = "https://cominavi.net";
const organization = `${origin}/#organization`;

/** The picture that a shared link of the homepage shows, 1200 × 630. */
export function homeSocialImage(locale: SiteLocale): string {
  return `/media/og/${locale.toLowerCase()}.jpg`;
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
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": organization,
        name: "ComiNavi",
        alternateName: "コミナビ",
        url: `${origin}/`,
        logo: `${origin}/cominavi-app-icon.png`,
      },
      {
        "@type": "WebSite",
        "@id": `${origin}/#website`,
        name: "ComiNavi",
        alternateName: "コミナビ",
        url: `${origin}/`,
        inLanguage: [...siteLocales],
        publisher: { "@id": organization },
      },
      {
        "@type": "MobileApplication",
        "@id": `${origin}/#app`,
        name: "ComiNavi",
        alternateName: "コミナビ",
        description: home.documentDescription,
        url,
        image: `${origin}/cominavi-app-icon.png`,
        screenshot: ["table", "search", "menu", "plan"].map(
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
