import type { SiteCopy } from "./types";

export const en: SiteCopy = {
  languageLabel: "Language",

  home: {
    documentTitle:
      "Comiket C109 map & circle search | ComiNavi, unofficial app",
    documentDescription:
      "Unofficial app for Comiket C109 (Dec 29–31, Tokyo Big Sight): a venue map down to every table, circle search, item lists, and shopping plans you share with friends. Free on iPhone and iPad.",
    nav: {
      homeLabel: "ComiNavi home",
      navigationLabel: "On this page",
      ready: "Get ready for C109",
    },
    hero: {
      badge: "Ready for C109 · Free",
      title: "Never get {{lost}} at Comiket.",
      subtitle: "The unofficial app for Comic Market (Comiket) visitors",
      storeAction: "Get it on the App Store",
      storeNote: "Free for iPhone / iPad",
    },
    demo: {
      label: "A 15-second silent video of ComiNavi in use",
      posterAlt:
        "The ComiNavi venue map with every table drawn and planned and favorite circles in color",
      pause: "Pause video",
      play: "Play video",
      map: "Map",
      search: "Search",
      menu: "Item lists",
      shared: "Shared Plans",
    },
    map: {
      title: "A {{map}} down to every table.",
      text: "Every C109 hall, sharp at any zoom.",
      plan: "Plan",
      favorite: "Favorite",
      credit:
        "© OpenStreetMap contributors. Colors are examples. The app screen shows sample data.",
      hallAlt:
        "Map of a Tokyo Big Sight hall that draws every table, with planned circles in green and favorites in orange",
      circleAlt:
        "A table tapped on the map, with the details of its circles open",
    },
    search: {
      title: "{{Search}} names and descriptions at once.",
      text: "Found a circle? Go straight to it on the map.",
      resultsAlt:
        "Search results for “cat” in Japanese, shown as a grid of circle cuts",
      detailsAlt: "Circle details with its location and the items to buy",
    },
    menu: {
      title: "{{Item lists}}, right on the circle’s page.",
      text: "Matched automatically from public posts on X, with prices at a glance.",
      alt: "A circle’s page with its item list picture, item names, and prices",
    },
    shared: {
      title: "Shop together in {{real time}}.",
      text: "See who is buying what, and what you already have.",
      planAlt: "A Shared Plan with each friend’s items and their status",
      itemAlt: "The screen that settles who wants an item and who buys it",
    },
    faq: {
      title: "Questions",
      items: [
        {
          question: "Is this an official app?",
          answer:
            "No. ComiNavi is an unofficial app. It is not an official app of the Comic Market Committee, COMIKET Inc., or Circle.ms.",
        },
        {
          question: "Is it free?",
          answer:
            "The app is free. Catalog data comes from the Comike Web Catalog, run by Circle.ms. Features that use Circle.ms need an account on its paid Gold plan.",
        },
        {
          question: "Does it work without a connection at the venue?",
          answer:
            "Yes, if you download the catalog first. The venue map and the circle list then open without a connection.",
        },
        {
          question: "Which devices does it support?",
          answer:
            "iPhone with iOS 18 or later and iPad with iPadOS 18 or later. It supports Japanese, English, Simplified and Traditional Chinese, and Korean.",
        },
      ],
    },
    closing: { title: "Have it ready before the event." },
    footer: {
      topLabel: "ComiNavi, back to the top",
      navigationLabel: "Footer",
      privacy: "Privacy",
      testFlight: "Beta on TestFlight",
      catalog: "Comike Web Catalog",
      sample:
        "All circle names, cuts, item lists, and people on these screens are fictional.",
      trademark:
        "“Comic Market” and “Comiket” are registered trademarks of COMIKET Inc. ComiNavi is an unofficial app. COMIKET and Circle.ms accept no responsibility for problems with it.",
    },
  },

  ready: {
    place: "Tokyo Big Sight",
    title: "Three things before you go.",
    steps: [
      {
        shortTitle: "Sign in with your Circle.ms account",
        shortDetail:
          "Features that use Circle.ms work only with a Comike Web Catalog account on the paid Gold plan.",
      },
      {
        shortTitle: "Download the catalog on Wi-Fi",
        shortDetail:
          "After the download, the venue map and the circle list open without a connection.",
      },
      {
        shortTitle: "Open your Shared Plan once after you join",
        shortDetail:
          "The latest content is saved on your device, so you can read it at the venue.",
      },
    ],
    daysLabel: "Event days",
    days: [
      { name: "Day 1", date: "Tue, Dec 29" },
      { name: "Day 2", date: "Wed, Dec 30" },
      { name: "Day 3", date: "Thu, Dec 31" },
    ],
    notice:
      "ComiNavi is an unofficial app. For entry and the latest notices, check the official Comic Market information.",
    official: {
      label: "Official Comic Market website",
      href: "https://www.comiket.co.jp/",
    },
    shortTitle: "Before you go",
    shortEvent: "C109 is Tue, Dec 29 – Thu, Dec 31 at [[Tokyo Big Sight]]",
    shortCatalogDetailC109:
      "The C109 catalog is more than 500 MB. After the download, the venue map and the circle list open without a connection.",
  },

  invite: {
    documentTitle: (planName) => `Join ${planName} | ComiNavi`,
    unavailableDocumentTitle: "This invitation is not available | ComiNavi",
    documentDescription:
      "Check this ComiNavi Shared Plan invitation, then join in the app.",
    homeLabel: "ComiNavi home",
    about: "About ComiNavi",
    orientation: "Shared Plan invitation",
    example: "Sample Shared Plan",
    joinAction: "Join",
    joinActionPosition: "before",
    lead: "Share circles, notes, and what to buy, |and turn what everyone wants to visit |into a plan that works on the day.",
    detailsLabel: "Invitation details",
    invitedBy: "Invited by",
    eventLabel: "Event",
    eventName: (comiketNo) => `Comic Market ${comiketNo}`,
    expiresLabel: "Expires",
    dateLocale: "en-US",
    japanTime: (formatted) => `${formatted} (Japan time)`,
    open: "Open in ComiNavi",
    store: "Get it on the App Store",
    privacy:
      "Before you join, you sign in to the app and check your own display name and avatar. This invite link is not tied to one recipient.",
    unavailable: {
      status: "This link does not work anymore.",
      title: "This invitation is {{not available}}",
      lead: "The link may be invalid, expired, or revoked. Ask the person who invited you for a new link.",
      aboutAction: "About ComiNavi",
    },
    unchecked: {
      documentTitle: "We could not check this invitation | ComiNavi",
      status: "We cannot check this link right now.",
      title: "We could not check {{this invitation}}",
      lead: "The link may still be good. Open it in ComiNavi, or try again in a moment.",
    },
  },
};
