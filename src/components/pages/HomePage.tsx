import React from "react";
import LanguageSwitch from "./LanguageSwitch";
import { Rich } from "./RichText";
import { siteCopy } from "./site-copy";
import { defaultSiteLocale, type SiteLocale } from "./site-locale";

type HomePageProps = {
  appStoreURL: string;
  testFlightURL: string;
  /** Language of the page. Japanese is the source and the default. */
  locale?: SiteLocale;
};

type IconName =
  | "chevron-down"
  | "download"
  | "external-link"
  | "list-checks"
  | "log-in"
  | "map"
  | "search"
  | "users";

const c109Days = ["2026-12-29", "2026-12-30", "2026-12-31"];

// Sign in, download the catalog, open the Shared Plan.
const readyIcons: IconName[] = ["log-in", "download", "users"];

/**
 * When each feature starts in `demo.mp4`, in seconds.
 * `scripts/home-demo.ts` marks the feature that the video shows.
 */
const demoStops = [
  { key: "map", icon: "map", start: 0 },
  { key: "search", icon: "search", start: 3.75 },
  { key: "menu", icon: "list-checks", start: 7.3 },
  { key: "shared", icon: "users", start: 10.45 },
] as const;

function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" aria-hidden="true">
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

function Heading({ children }: { children: string }) {
  return (
    <span className="cjk-phrase">
      <Rich
        live={(content, key) => (
          <em className="home-mark" key={key}>
            {content}
          </em>
        )}
      >
        {children}
      </Rich>
    </span>
  );
}

const source = (name: string, width: number, type: string) =>
  `/media/home/${name}-${width}.${type}`;

/** A screen of the app in a phone. The pictures are in `public/media/home`. */
function Phone({
  name,
  alt,
  className = "",
  eager = false,
  height = 1564,
  sizes = "(min-width: 60rem) 19rem, 60vw",
}: {
  name: string;
  /** An empty text marks a phone that only decorates. */
  alt: string;
  className?: string;
  eager?: boolean;
  /** Height of the picture at a width of 720. */
  height?: number;
  sizes?: string;
}) {
  const srcSet = (type: string) =>
    [360, 720]
      .map((width) => `${source(name, width, type)} ${width}w`)
      .join(", ");
  return (
    <div className={`phone ${className}`}>
      <picture>
        <source type="image/avif" srcSet={srcSet("avif")} sizes={sizes} />
        <img
          src={source(name, 720, "webp")}
          srcSet={srcSet("webp")}
          sizes={sizes}
          width={720}
          height={height}
          alt={alt}
          loading={eager ? "eager" : "lazy"}
          fetchPriority={eager ? "low" : undefined}
          decoding="async"
        />
      </picture>
    </div>
  );
}

function StoreButton({
  href,
  copy,
}: {
  href: string;
  copy: {
    storeAction: string;
    storeNote: string;
  };
}) {
  return (
    <a className="store-button" href={href}>
      <Icon name="download" />
      <strong>{copy.storeAction}</strong>
      <span>{copy.storeNote}</span>
    </a>
  );
}

export default function HomePage({
  appStoreURL,
  testFlightURL,
  locale = defaultSiteLocale,
}: HomePageProps) {
  const { home, ready, languageLabel } = siteCopy[locale];
  // The privacy policy has a Japanese and an English part.
  const privacyURL = locale === "ja" ? "/privacy/" : "/privacy/#english";

  const brandName = locale === "ja" ? "コミナビ" : "ComiNavi";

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
            <span>{brandName}</span>
          </a>
          <nav aria-label={home.nav.navigationLabel}>
            <a className="home-nav__ready" href="#c109">
              {home.nav.ready}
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
            <p className="home-hero__badge">{home.hero.badge}</p>
            <h1>
              <Heading>{home.hero.title}</Heading>
            </h1>
            <p className="home-hero__subtitle">
              <Heading>{home.hero.subtitle}</Heading>
            </p>
            <StoreButton href={appStoreURL} copy={home.hero} />
          </div>

          <div className="home-demo" data-home-demo>
            <div className="home-demo__phones">
              {/* Mostly covered on a phone, so the small file is enough there. */}
              <Phone
                name="search"
                alt=""
                className="phone--left"
                eager
                sizes="(min-width: 60rem) 17rem, 7.5rem"
              />
              <Phone
                name="menu"
                alt=""
                className="phone--right"
                eager
                sizes="(min-width: 60rem) 17rem, 7.5rem"
              />
              <div className="phone phone--front">
                {/* The first frame. The video covers it when it plays. */}
                <picture>
                  <source
                    type="image/avif"
                    srcSet={source("poster", 590, "avif")}
                  />
                  <img
                    src={source("poster", 590, "webp")}
                    width={590}
                    height={1282}
                    alt={home.demo.posterAlt}
                    fetchPriority="high"
                  />
                </picture>
                <video
                  data-src="/media/home/demo.mp4"
                  width={590}
                  height={1282}
                  aria-label={home.demo.label}
                  muted
                  loop
                  playsInline
                />
              </div>
              <div className="home-demo__labels" aria-hidden="true">
                {demoStops.map((stop, index) => (
                  <span
                    key={stop.key}
                    className={`home-demo__label home-demo__label--${stop.key}`}
                    data-demo-start={stop.start}
                    data-current={index === 0 ? "" : undefined}
                  >
                    <Icon name={stop.icon} />
                    {stop.key === "map" ? ready.place : home.demo[stop.key]}
                  </span>
                ))}
              </div>
              {/* The script shows this button; it can start nothing alone. */}
              <button
                className="home-demo__toggle"
                type="button"
                aria-label={home.demo.play}
                data-play-label={home.demo.play}
                data-pause-label={home.demo.pause}
                hidden
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path className="when-paused" d="M8 5v14l11-7z" />
                  <path
                    className="when-playing"
                    d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"
                  />
                </svg>
              </button>
            </div>
            <ul className="home-demo__stops">
              {demoStops.map((stop) => (
                <li key={stop.key}>
                  <a href={`#${stop.key}`} data-demo-start={stop.start}>
                    <Icon name={stop.icon} />
                    <span>{home.demo[stop.key]}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="home-map" id="map">
        {/* Invitations link to #features. */}
        <div className="home-map__copy" id="features">
          <h2>
            <Heading>{home.map.title}</Heading>
          </h2>
          <p>{home.map.text}</p>
          <ul className="home-map__key">
            <li className="home-map__plan">{home.map.plan}</li>
            <li className="home-map__favorite">{home.map.favorite}</li>
          </ul>
        </div>
        <figure className="home-map__hall">
          <picture>
            <source
              type="image/avif"
              srcSet={`${source("hall", 620, "avif")} 620w, ${source("hall", 1240, "avif")} 1240w`}
              sizes="(min-width: 60rem) 45rem, 100vw"
            />
            <img
              src={source("hall", 1240, "webp")}
              srcSet={`${source("hall", 620, "webp")} 620w, ${source("hall", 1240, "webp")} 1240w`}
              sizes="(min-width: 60rem) 45rem, 100vw"
              width={1240}
              height={2080}
              alt={home.map.hallAlt}
              loading="lazy"
              decoding="async"
            />
          </picture>
          <figcaption>{home.map.credit}</figcaption>
        </figure>
        <Phone name="table" alt={home.map.circleAlt} />
      </section>

      <section className="home-feature home-feature--search" id="search">
        <div className="home-feature__copy">
          <h2>
            <Heading>{home.search.title}</Heading>
          </h2>
          <p>{home.search.text}</p>
        </div>
        <div className="home-feature__phones">
          <Phone name="search" alt={home.search.resultsAlt} />
          <Phone name="details" alt={home.search.detailsAlt} />
        </div>
      </section>

      <section className="home-feature home-feature--menu" id="menu">
        <div className="home-feature__copy">
          <h2>
            <Heading>{home.menu.title}</Heading>
          </h2>
          <p>{home.menu.text}</p>
        </div>
        <div className="home-feature__phones">
          <Phone name="menu" alt={home.menu.alt} />
        </div>
      </section>

      <section className="home-feature home-feature--shared" id="shared">
        {/* The name of this passage in older links. */}
        <div className="home-feature__copy" id="shared-plans">
          <h2>
            <Heading>{home.shared.title}</Heading>
          </h2>
          <p>{home.shared.text}</p>
        </div>
        <div className="home-feature__phones">
          {/* Cut below the header, which names the event of the demo data. */}
          <Phone
            name="plan-detail"
            alt={home.shared.planAlt}
            className="phone--detail"
            height={1380}
          />
          <Phone
            name="item-detail"
            alt={home.shared.itemAlt}
            className="phone--detail"
            height={1380}
          />
        </div>
      </section>

      <section className="home-ready" id="c109" aria-labelledby="c109-title">
        <header>
          <p className="home-ready__event">
            <strong>C109</strong>
            <span>{ready.place}</span>
          </p>
          <h2 id="c109-title">
            <Heading>{ready.title}</Heading>
          </h2>
          <dl aria-label={ready.daysLabel}>
            {ready.days.map((day, index) => (
              <div key={day.name}>
                <dt>{day.name}</dt>
                <dd>
                  <time dateTime={c109Days[index]}>{day.date}</time>
                </dd>
              </div>
            ))}
          </dl>
        </header>
        <div>
          <ol>
            {ready.steps.map((step, index) => (
              <li className="ready-step" key={step.shortTitle}>
                <Icon name={readyIcons[index]} />
                <div>
                  <h3>{step.shortTitle}</h3>
                  <p>
                    <Rich>
                      {index === 1
                        ? ready.shortCatalogDetailC109
                        : step.shortDetail}
                    </Rich>
                  </p>
                </div>
              </li>
            ))}
          </ol>
          <p className="home-ready__notice">
            <Rich>{ready.notice}</Rich>{" "}
            <a href={ready.official.href} rel="noopener">
              {ready.official.label}
              <Icon name="external-link" />
            </a>
          </p>
        </div>
      </section>

      <section className="home-faq" aria-labelledby="faq-title">
        <h2 id="faq-title">{home.faq.title}</h2>
        <div>
          {home.faq.items.map((item) => (
            <details key={item.question}>
              <summary>
                <h3>{item.question}</h3>
                <Icon name="chevron-down" />
              </summary>
              <p>{item.answer}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="home-closing">
        <img
          src="/cominavi-app-icon.png"
          width={1024}
          height={1024}
          alt=""
          loading="lazy"
          decoding="async"
        />
        <h2>
          <Heading>{home.closing.title}</Heading>
        </h2>
        <StoreButton href={appStoreURL} copy={home.hero} />
      </section>

      <footer className="home-footer">
        <a
          className="home-wordmark"
          href="#top"
          aria-label={home.footer.topLabel}
        >
          <BrandMark />
          <span>{brandName}</span>
        </a>
        <nav aria-label={home.footer.navigationLabel}>
          <a href={privacyURL}>{home.footer.privacy}</a>
          <a href={testFlightURL}>{home.footer.testFlight}</a>
          <a href="https://webcatalog.circle.ms/" rel="noopener">
            {home.footer.catalog}
          </a>
          <a href="https://github.com/ProjectAnni/cominavi">GitHub</a>
        </nav>
        <p>{home.footer.sample}</p>
        <p>{home.footer.trademark}</p>
      </footer>
    </main>
  );
}
