import type { SiteCopy } from "./types";

export const en: SiteCopy = {
  languageLabel: "Language",

  home: {
    documentTitle: "ComiNavi: unofficial navigation app for Comiket",
    documentDescription:
      "ComiNavi is an unofficial navigation app for Comiket. It connects catalog research, circle search, the venue map, and route planning.",
    nav: {
      homeLabel: "ComiNavi home",
      navigationLabel: "On this page",
      ready: "C109",
      features: "Features",
      sharedPlans: "Shared Plans",
      privacy: "Privacy",
    },
    hero: {
      title: "From research to the hall, without losing your way.",
      subtitle: "Unofficial navigation app for Comiket",
      lead: "Find. Save. {{Plan together in real time.}} Then find your way in the hall. ComiNavi joins your Comiket preparation and the day itself into one route.",
      storePlatforms: "iPhone / iPad",
      storeAction: "Get it on the App Store",
      storeActionLabel: "Get it on the App Store (external site)",
      testFlight: "Try the beta on TestFlight",
      seeReady: "What to do before C109",
      seeFeatures: "See what it does",
    },
    route: {
      label: "Three moments that ComiNavi connects",
      stops: [
        {
          title: "Search and discover",
          description:
            "From the catalog and search to works you did not know yet.",
        },
        {
          title: "Plan in {{real time}}",
          description:
            "Changes to circles, notes, and what to buy reach everyone's plan right away.",
        },
        {
          title: "Find your way in the hall",
          description:
            "Saved places and routes, for a day without getting lost.",
        },
      ],
    },
    thought: {
      label: "What ComiNavi believes",
      text: "A day with the things you love starts while you prepare.",
    },
    features: {
      title: "The tools you need, in the order of your day.",
      description:
        "Not more features for their own sake, but a clear view of what to do next. The time you research and the time you walk feel like one flow.",
      detailsLabel: "Key points",
      phases: [
        {
          title: "Research properly before you go.",
          description:
            "Meet circles you did not know yet, and keep what interests you in your own words. The time you spend with the catalog becomes solid preparation for the day.",
          features: [
            {
              title: "Flip through the catalog and discover.",
              description:
                "See the circle cuts in a gallery. Take in each block as you browse, and come across works you did not know.",
              details: ["Cut gallery", "By block", "iPhone / iPad"],
            },
            {
              title: "Get to know a circle in depth.",
              description:
                "Authors, descriptions, and social links sit in one detail screen. Keep track of why a circle caught your eye, then move on to the next find.",
              details: [
                "Circle details",
                "Author and description",
                "Social links",
              ],
            },
            {
              title: "Find it from the words you remember.",
              description:
                "Search circle names, author names, and descriptions together. Take a result to the venue map and check where it is.",
              details: [
                "Search across fields",
                "Highlight on map",
                "Result count",
              ],
            },
            {
              title: "Save it with your reason to go.",
              description:
                "Mark circles with colors and save them with a short memo. Sync with Circle.ms is there for those who want it.",
              details: ["Colors", "Memo", "Circle.ms sync"],
            },
          ],
        },
        {
          title: "Get around the venue without getting lost.",
          description:
            "Even in a large venue, keep only what you need at hand. Your saved circles and your current location together show where to go next.",
          features: [
            {
              title: "See the whole venue at your fingertips.",
              description:
                "A venue map that you can pan, zoom, and rotate. Switch days and halls, and get your own feel for the whole floor.",
              details: ["Pan, zoom, rotate", "Switch days", "Switch halls"],
            },
            {
              title: "Lay the genres over the map.",
              description:
                "Show where each genre sits on the map. See the clusters that form in the venue, and the detours you did not plan.",
              details: ["Genre layer", "Layout overview", "Show or hide"],
            },
            {
              title: "Build an order with fewer detours.",
              description:
                "Put your saved circles in an order that is easy to walk. Check the next stop on the map and shape the flow of your day.",
              details: [
                "Automatic route order",
                "Visit order",
                "Saved circles on the map",
              ],
            },
          ],
        },
      ],
    },
    shared: {
      title: "Everyone's changes, [[in {{real time}},]] in one plan.",
      description:
        "With Shared Plans, you share the circles you want to visit, notes, and what to buy with friends in real time. Each change arrives right away, so everyone can check who wants what, and who can go and buy it, in the same plan.",
      points: [
        "Share circles and notes",
        "Sort out what to buy and who buys it",
        "Share changes in real time",
      ],
    },
    footer: {
      topLabel: "ComiNavi, back to the top",
      tagline:
        "From Comiket preparation to the day itself. So that you reach the things you love without losing your way.",
      navigationLabel: "Footer",
      privacy: "Privacy",
      notice: "This page may change without notice.",
    },
  },

  ready: {
    place: "Tokyo Big Sight",
    title: "Three things before you go.",
    lead: "Mobile data can be unreliable in the venue. Do these at home on Wi-Fi, and you can start right away on the day.",
    steps: [
      {
        title: "Sign in with your Circle.ms account.",
        description:
          "ComiNavi uses catalog data from the Comike Web Catalog of Circle.ms. Features that use Circle.ms work only with a Comike Web Catalog account on the paid Gold plan. Check your membership type at Circle.ms first.",
        shortTitle: "Sign in with your Circle.ms account",
        shortDetail:
          "Features that use Circle.ms work only with a Comike Web Catalog account on the paid Gold plan.",
      },
      {
        title: "Download the catalog on Wi-Fi.",
        description:
          "The C109 catalog is more than 500 MB. After the download, the venue map and the circle list open without a connection. The catalog can change, so open the app on Wi-Fi once more on the day before you go.",
        shortTitle: "Download the catalog on Wi-Fi",
        shortDetail:
          "After the download, the venue map and the circle list open without a connection.",
      },
      {
        title: "Open your Shared Plan once.",
        description:
          "If you plan with friends, open the Shared Plan once while you are online. The latest content is saved on your device, and you can read it in the venue. Changes that you make offline are shared when you are online again.",
        shortTitle: "After you join, open the Shared Plan once",
        shortDetail:
          "The latest content is saved on your device, and you can read it in the venue.",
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
      label: "Official C109 guide for visitors from abroad",
      href: "https://www.comiket.co.jp/info-a/TAFO/C109TAFO/index.html",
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
      title: "This invitation is not available",
      lead: "The link may be invalid, expired, or revoked. Ask the person who invited you for a new link.",
      aboutAction: "About ComiNavi",
    },
    unchecked: {
      documentTitle: "We could not check this invitation | ComiNavi",
      status: "We cannot check this link right now.",
      title: "We could not check this invitation",
      lead: "The link may still be good. Open it in ComiNavi, or try again in a moment.",
    },
  },
};
