import React from "react";
import { Rich } from "./RichText";
import { siteName } from "./home-metadata";
import { siteCopy } from "./site-copy";
import { homePath, offlineGuidePath, type SiteLocale } from "./site-locale";

export type IconName =
  | "arrow-right"
  | "calendar-days"
  | "check"
  | "clock"
  | "chevron-down"
  | "download"
  | "external-link"
  | "globe"
  | "list-checks"
  | "log-in"
  | "map"
  | "navigation"
  | "search"
  | "shield-check"
  | "smartphone"
  | "triangle-alert"
  | "users";

export function Icon({ name }: { name: IconName }) {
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

export function SiteHeader({
  locale,
  href = homePath(locale),
  children,
}: {
  locale: SiteLocale;
  href?: string;
  children?: React.ReactNode;
}) {
  return (
    <header className="home-nav">
      <a
        className="home-wordmark"
        href={href}
        aria-label={siteCopy[locale].home.nav.homeLabel}
      >
        <BrandMark />
        <span>{siteName(locale)}</span>
      </a>
      {children}
    </header>
  );
}

export function Heading({ children }: { children: string }) {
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

export const source = (name: string, width: number, type: string) =>
  `/media/home/${name}-${width}.${type}`;

/** A screen of the app in a phone. The pictures are in `public/media/home`. */
export function Phone({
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

export function PlanScreens({ locale }: { locale: SiteLocale }) {
  const { home } = siteCopy[locale];
  return (
    <>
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
    </>
  );
}

// Sign in, download the catalog, open the Shared Plan. Only the C109
// checklist can promise a particular catalog size.
const readyIcons: IconName[] = ["log-in", "download", "users"];

export function ReadySteps({
  locale,
  isC109,
}: {
  locale: SiteLocale;
  isC109: boolean;
}) {
  const { ready } = siteCopy[locale];
  return (
    <ol role="list">
      {ready.steps.map((step, index) => (
        <li className="ready-step" key={step.shortTitle}>
          <Icon name={readyIcons[index]} />
          <div>
            <h3>{step.shortTitle}</h3>
            <p>
              <Rich>
                {index === 1 && isC109
                  ? ready.shortCatalogDetailC109
                  : step.shortDetail}
              </Rich>
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function StoreButton({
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

/** Invitations keep their URL fragment-free and offer only the App Store. */
export function SiteFooter({
  locale,
  testFlightURL,
  showSample = true,
  linkHome = false,
}: {
  locale: SiteLocale;
  testFlightURL?: string;
  showSample?: boolean;
  linkHome?: boolean;
}) {
  const { home } = siteCopy[locale];
  // The privacy policy has a Japanese and an English part.
  const privacyURL = locale === "ja" ? "/privacy/" : "/privacy/#english";
  return (
    <footer className="home-footer">
      <a
        className="home-wordmark"
        href={linkHome ? homePath(locale) : "#top"}
        aria-label={linkHome ? home.nav.homeLabel : home.footer.topLabel}
      >
        <BrandMark />
        <span>{siteName(locale)}</span>
      </a>
      <nav aria-label={home.footer.navigationLabel}>
        <a href={privacyURL}>{home.footer.privacy}</a>
        {locale === "ja" ? (
          <a href={offlineGuidePath}>通信できないときの使い方</a>
        ) : null}
        {testFlightURL ? (
          <a href={testFlightURL}>{home.footer.testFlight}</a>
        ) : null}
        <a href="https://webcatalog.circle.ms/" rel="noopener">
          {home.footer.catalog}
        </a>
        <a href="https://github.com/ProjectAnni/cominavi">GitHub</a>
      </nav>
      {showSample ? <p>{home.footer.sample}</p> : null}
      <p>{home.footer.trademark}</p>
    </footer>
  );
}
