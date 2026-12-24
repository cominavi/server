import React from "react";
import LanguageSwitch from "./LanguageSwitch";
import { Rich } from "./RichText";
import { siteCopy } from "./site-copy";
import { defaultSiteLocale, type SiteLocale } from "./site-locale";

type IconName =
  | "arrow-right"
  | "bookmark"
  | "calendar-days"
  | "compass"
  | "download"
  | "external-link"
  | "list-checks"
  | "log-in"
  | "navigation"
  | "route"
  | "search"
  | "sparkles"
  | "users";

type HomePageProps = {
  appStoreURL: string;
  testFlightURL: string;
  /** Language of the page. Japanese is the source and the default. */
  locale?: SiteLocale;
};

// The structure of the capability passages. The words come from the copy of
// the page's language, in the same order.
const phaseIcons: IconName[][] = [
  ["search", "sparkles", "search", "bookmark"],
  ["compass", "sparkles", "navigation"],
];

const routeIcons: IconName[] = ["search", "users", "navigation"];

// Sign in, download the catalog, open the Shared Plan.
const readyIcons: IconName[] = ["log-in", "download", "users"];

const c109Days = ["2026-12-29", "2026-12-30", "2026-12-31"];

const twoDigits = (value: number) => String(value).padStart(2, "0");

function Icon({ name }: { name: IconName }) {
  return (
    <svg aria-hidden="true">
      <use href={`#icon-${name}`} />
    </svg>
  );
}

function BrandMark() {
  return (
    <svg className="brand-mark" aria-hidden="true">
      <use href="#brand-cominavi" />
    </svg>
  );
}

function Phrase({ children }: { children: string }) {
  return (
    <span className="cjk-phrase">
      <Rich live={liveWord}>{children}</Rich>
    </span>
  );
}

function liveWord(content: React.ReactNode, key: number) {
  return (
    <span className="home-live-word" key={key}>
      {content}
    </span>
  );
}

export default function HomePage({
  appStoreURL,
  testFlightURL,
  locale = defaultSiteLocale,
}: HomePageProps) {
  const { home, ready, languageLabel } = siteCopy[locale];
  // The privacy policy has a Japanese and an English part.
  const privacyURL = locale === "ja" ? "/privacy" : "/privacy#english";
  let featureNumber = 0;

  return (
    <main className="home">
      <section className="home-hero" id="top">
        <header className="home-nav">
          <a
            className="home-wordmark"
            href="#top"
            aria-label={home.nav.homeLabel}
          >
            <BrandMark />
            <span>ComiNavi</span>
          </a>
          <nav aria-label={home.nav.navigationLabel}>
            <a className="home-nav__ready" href="#c109">
              {home.nav.ready}
            </a>
            <a className="home-nav__more" href="#features">
              {home.nav.features}
            </a>
            <a className="home-nav__more" href="#shared-plans">
              {home.nav.sharedPlans}
            </a>
            <a className="home-nav__more" href={privacyURL}>
              {home.nav.privacy}
            </a>
            <LanguageSwitch
              current={locale}
              label={languageLabel}
              mode="routes"
            />
          </nav>
        </header>

        <div className="home-hero__stage">
          <div className="home-hero__copy">
            <h1>
              <Phrase>{home.hero.title}</Phrase>
            </h1>
            <p className="home-hero__subtitle">
              <Phrase>{home.hero.subtitle}</Phrase>
            </p>
            <p className="home-hero__lead cjk-phrase">
              <Rich
                live={(content, key) => (
                  <strong className="home-hero__live" key={key}>
                    {content}
                  </strong>
                )}
              >
                {home.hero.lead}
              </Rich>
            </p>
            <div className="home-hero__actions">
              <a
                className="home-primary-action"
                href={appStoreURL}
                aria-label={home.hero.storeActionLabel}
              >
                <span className="home-primary-action__copy">
                  <span>{home.hero.storePlatforms}</span>
                  <strong>{home.hero.storeAction}</strong>
                </span>
                <Icon name="external-link" />
              </a>
              <div className="home-hero__action-meta">
                <a href="#c109">
                  <span>{home.hero.seeReady}</span>
                  <Icon name="arrow-right" />
                </a>
                <a href={testFlightURL}>
                  <span>{home.hero.testFlight}</span>
                  <Icon name="external-link" />
                </a>
                <a href="#features">
                  <span>{home.hero.seeFeatures}</span>
                  <Icon name="arrow-right" />
                </a>
              </div>
            </div>
          </div>

          <div className="home-route" aria-label={home.route.label}>
            <svg className="home-route__line" aria-hidden="true">
              <path data-route-path />
            </svg>
            <ol>
              {home.route.stops.map((stop, index) => (
                <li key={stop.title}>
                  <span>{twoDigits(index + 1)}</span>
                  <Icon name={routeIcons[index]} />
                  <div>
                    <strong>
                      <Rich live={liveWord}>{stop.title}</Rich>
                    </strong>
                    <p>
                      <Phrase>{stop.description}</Phrase>
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      <section className="home-ready" id="c109" aria-labelledby="c109-title">
        <svg className="home-ready__ambient" aria-hidden="true">
          <use href="#icon-calendar-days" />
        </svg>
        <div className="home-ready__inner">
          <header className="home-ready__header">
            <p className="home-ready__event">
              <strong>C109</strong>
              <span>{ready.place}</span>
            </p>
            <h2 id="c109-title">
              <Phrase>{ready.title}</Phrase>
            </h2>
            <p className="home-ready__lead">
              <Rich>{ready.lead}</Rich>
            </p>
            <div className="home-ready__days">
              <h3>{ready.daysLabel}</h3>
              <dl>
                {ready.days.map((day, index) => (
                  <div key={day.name}>
                    <dt>{day.name}</dt>
                    <dd>
                      <time dateTime={c109Days[index]}>{day.date}</time>
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </header>

          <div className="home-ready__body">
            <ol className="home-ready__steps">
              {ready.steps.map((step, index) => (
                <li className="ready-step" key={step.title}>
                  <div className="ready-step__marker">
                    <span>{twoDigits(index + 1)}</span>
                    <Icon name={readyIcons[index]} />
                  </div>
                  <div className="ready-step__body">
                    <h3>
                      <Phrase>{step.title}</Phrase>
                    </h3>
                    <p>
                      <Rich>{step.description}</Rich>
                    </p>
                  </div>
                </li>
              ))}
            </ol>

            <p className="home-ready__notice">
              <span>
                <Rich>{ready.notice}</Rich>
              </span>
              <a href={ready.official.href} rel="noopener">
                <span>{ready.official.label}</span>
                <Icon name="external-link" />
              </a>
            </p>
          </div>
        </div>
      </section>

      <section className="home-thought" aria-label={home.thought.label}>
        <Icon name="sparkles" />
        <p className="cjk-phrase">
          <Rich>{home.thought.text}</Rich>
        </p>
      </section>

      <section className="home-features" id="features">
        <header className="home-features__intro">
          <h2>
            <Phrase>{home.features.title}</Phrase>
          </h2>
          <p>{home.features.description}</p>
        </header>

        {home.features.phases.map((phase, phaseIndex) => (
          <section className="home-phase" key={phase.title}>
            <header className="home-phase__header">
              <span>{twoDigits(phaseIndex + 1)}</span>
              <h3>
                <Phrase>{phase.title}</Phrase>
              </h3>
              <p>{phase.description}</p>
            </header>
            <ol className="home-feature-list">
              {phase.features.map((feature, featureIndex) => {
                featureNumber += 1;
                return (
                  <li className="feature-item" key={feature.title}>
                    <div className="feature-item__marker">
                      <span>{twoDigits(featureNumber)}</span>
                      <Icon name={phaseIcons[phaseIndex][featureIndex]} />
                    </div>
                    <div className="feature-item__body">
                      <h4>
                        <Phrase>{feature.title}</Phrase>
                      </h4>
                      <p>{feature.description}</p>
                      <ul aria-label={home.features.detailsLabel}>
                        {feature.details.map((detail) => (
                          <li key={detail}>{detail}</li>
                        ))}
                      </ul>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </section>

      <section className="home-shared" id="shared-plans">
        <svg
          className="home-shared__route"
          viewBox="0 0 1120 360"
          aria-hidden="true"
        >
          <path d="M0 174h245c74 0 112-38 112-112v-18M357 44v202c0 74 38 112 112 112h252c74 0 112-38 112-112v-68c0-74 38-112 112-112h175" />
          <circle cx="357" cy="44" r="12" />
          <circle cx="833" cy="178" r="12" />
        </svg>
        <Icon name="users" />
        <div className="home-shared__content">
          <h2>
            <span className="cjk-phrase">
              <Rich live={liveWord} groupClassName="home-shared__live-phrase">
                {home.shared.title}
              </Rich>
            </span>
          </h2>
          <p>
            <Rich>{home.shared.description}</Rich>
          </p>
          <ul>
            <li>
              <Icon name="bookmark" />
              <span>{home.shared.points[0]}</span>
            </li>
            <li>
              <Icon name="list-checks" />
              <span>{home.shared.points[1]}</span>
            </li>
            <li>
              <Icon name="users" />
              <span>{home.shared.points[2]}</span>
            </li>
          </ul>
        </div>
      </section>

      <footer className="home-footer">
        <div>
          <a
            className="home-wordmark"
            href="#top"
            aria-label={home.footer.topLabel}
          >
            <BrandMark />
            <span>ComiNavi</span>
          </a>
          <p>{home.footer.tagline}</p>
        </div>
        <nav aria-label={home.footer.navigationLabel}>
          <a href={privacyURL}>{home.footer.privacy}</a>
          <a href="https://github.com/ProjectAnni/cominavi">GitHub</a>
        </nav>
        <p>{home.footer.notice}</p>
      </footer>
    </main>
  );
}
