// The copy of the public pages, one object per language.
//
// A display string may carry four marks, which `Rich` in `RichText.tsx`
// renders:
//
//   |        a line-break opportunity (`<wbr>`). Japanese and Chinese display
//            copy sits in `.cjk-phrase`, which breaks only at these marks, so
//            every phrase boundary of a heading needs one. English and Korean
//            break at their spaces and need none.
//   {{…}}    the marked key word of a heading or of the Shared Plans passages.
//   [[…]]    a group that never breaks.
//   <<…>>    an English name inside another language (`lang="en"`).
//
// Chinese copy follows the style rules of the iOS string catalogs
// (`ios/docs/glossary.md`): no full stop at the end of a value, the protected
// names kept in Latin letters, and the fixed terms of the app.

export type FaqCopy = { question: string; answer: string };

export type ReadyStepCopy = {
  shortTitle: string;
  shortDetail: string;
};

export type SiteCopy = {
  /** Name of the language control, for assistive technology. */
  languageLabel: string;

  home: {
    documentTitle: string;
    documentDescription: string;
    nav: {
      homeLabel: string;
      navigationLabel: string;
      ready: string;
    };
    hero: {
      badge: string;
      title: string;
      subtitle: string;
      storeAction: string;
      storeNote: string;
    };
    /** The silent demo video and the four features that it shows. */
    demo: {
      label: string;
      /** The picture under the video: the map. */
      posterAlt: string;
      pause: string;
      play: string;
      map: string;
      search: string;
      menu: string;
      shared: string;
    };
    map: {
      title: string;
      text: string;
      plan: string;
      favorite: string;
      credit: string;
      hallAlt: string;
      circleAlt: string;
    };
    search: {
      title: string;
      text: string;
      resultsAlt: string;
      detailsAlt: string;
    };
    menu: {
      title: string;
      text: string;
      alt: string;
    };
    shared: {
      title: string;
      text: string;
      planAlt: string;
      itemAlt: string;
    };
    faq: {
      title: string;
      items: [FaqCopy, FaqCopy, FaqCopy, FaqCopy];
    };
    closing: { title: string };
    footer: {
      topLabel: string;
      navigationLabel: string;
      privacy: string;
      testFlight: string;
      /** Label of the link to the source of the catalog data. */
      catalog: string;
      /** The data on every screen of the page is fictional. */
      sample: string;
      /** Trademarks and responsibility. Each language must keep both. */
      trademark: string;
    };
  };

  /** "C109: before you go", on the homepage and, shortened, on invitations. */
  ready: {
    /** The venue, beside the event number above the homepage title. */
    place: string;
    title: string;
    /** Sign in, download the catalog, open the Shared Plan. */
    steps: [ReadyStepCopy, ReadyStepCopy, ReadyStepCopy];
    daysLabel: string;
    days: [
      { name: string; date: string },
      { name: string; date: string },
      { name: string; date: string },
    ];
    notice: string;
    official: { label: string; href: string };
    /** Invitation page: heading of the short checklist. */
    shortTitle: string;
    /** Invitation page: the dates line, shown only for a C109 plan. */
    shortEvent: string;
    /**
     * Invitation page: the detail of the catalog step for a C109 plan. It adds
     * the size of the C109 catalog to that step's `shortDetail`.
     */
    shortCatalogDetailC109: string;
  };

  invite: {
    documentTitle: (planName: string) => string;
    unavailableDocumentTitle: string;
    documentDescription: string;
    homeLabel: string;
    about: string;
    orientation: string;
    example: string;
    /** The small action beside the plan name, and the side it stands on. */
    joinAction: string;
    joinActionPosition: "before" | "after";
    lead: string;
    detailsLabel: string;
    invitedBy: string;
    eventLabel: string;
    eventName: (comiketNo: number) => string;
    expiresLabel: string;
    /** BCP 47 tag for `Intl.DateTimeFormat`. */
    dateLocale: string;
    japanTime: (formatted: string) => string;
    open: string;
    store: string;
    privacy: string;
    unavailable: {
      status: string;
      title: string;
      lead: string;
      aboutAction: string;
    };
    /** The service could not look the link up now; the link may be good. */
    unchecked: {
      documentTitle: string;
      status: string;
      title: string;
      lead: string;
    };
  };
};
