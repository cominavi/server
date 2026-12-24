// The copy of the public pages, one object per language.
//
// A display string may carry four marks, which `Rich` in `RichText.tsx`
// renders:
//
//   |        a line-break opportunity (`<wbr>`). Japanese and Chinese display
//            copy sits in `.cjk-phrase`, which breaks only at these marks, so
//            every phrase boundary of a heading needs one. English and Korean
//            break at their spaces and need none.
//   {{…}}    the realtime emphasis of the Shared Plans passages.
//   [[…]]    a group that never breaks.
//   <<…>>    an English name inside another language (`lang="en"`).
//
// Chinese copy follows the style rules of the iOS string catalogs
// (`ios/docs/glossary.md`): no full stop at the end of a value, the protected
// names kept in Latin letters, and the fixed terms of the app.

export type FeatureCopy = {
  title: string;
  description: string;
  details: [string, string, string];
};

export type PhaseCopy = {
  title: string;
  description: string;
  features: FeatureCopy[];
};

export type ReadyStepCopy = {
  /** Homepage: the display phrase of the step. */
  title: string;
  /** Homepage: the prose under it. */
  description: string;
  /** Invitation page: the one-line form of the same step. */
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
      features: string;
      sharedPlans: string;
      privacy: string;
    };
    hero: {
      title: string;
      subtitle: string;
      lead: string;
      storePlatforms: string;
      storeAction: string;
      storeActionLabel: string;
      testFlight: string;
      seeReady: string;
      seeFeatures: string;
    };
    route: {
      label: string;
      stops: [
        { title: string; description: string },
        { title: string; description: string },
        { title: string; description: string },
      ];
    };
    thought: { label: string; text: string };
    features: {
      title: string;
      description: string;
      detailsLabel: string;
      phases: [PhaseCopy, PhaseCopy];
    };
    shared: {
      title: string;
      description: string;
      points: [string, string, string];
    };
    footer: {
      topLabel: string;
      tagline: string;
      navigationLabel: string;
      privacy: string;
      notice: string;
    };
  };

  /** "C109: before you go", on the homepage and, shortened, on invitations. */
  ready: {
    /** The venue, beside the event number above the homepage title. */
    place: string;
    title: string;
    lead: string;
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
