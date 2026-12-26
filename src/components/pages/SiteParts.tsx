import React from "react";
import { Rich } from "./RichText";
import { siteCopy } from "./site-copy";
import { offlineGuidePath, type SiteLocale } from "./site-locale";

// Parts that the homepage and the guide share. `src/home.css` styles them.

export type IconName =
  | "check"
  | "chevron-down"
  | "download"
  | "external-link"
  | "globe"
  | "list-checks"
  | "log-in"
  | "map"
  | "search"
  | "users";

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" aria-hidden="true">
      <use href={`#icon-${name}`} />
    </svg>
  );
}

export function BrandMark() {
  return (
    <svg className="brand-mark" aria-hidden="true">
      <use href="#brand-cominavi" />
    </svg>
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

/** The same footer on each page. `#top` is the first section of the page. */
export function SiteFooter({
  locale,
  testFlightURL,
}: {
  locale: SiteLocale;
  testFlightURL: string;
}) {
  const { home } = siteCopy[locale];
  const brandName = locale === "ja" ? "コミナビ" : "ComiNavi";
  // The privacy policy has a Japanese and an English part.
  const privacyURL = locale === "ja" ? "/privacy/" : "/privacy/#english";
  return (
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
        {locale === "ja" ? (
          <a href={offlineGuidePath}>通信できないときの使い方</a>
        ) : null}
        <a href={testFlightURL}>{home.footer.testFlight}</a>
        <a href="https://webcatalog.circle.ms/" rel="noopener">
          {home.footer.catalog}
        </a>
        <a href="https://github.com/ProjectAnni/cominavi">GitHub</a>
      </nav>
      <p>{home.footer.sample}</p>
      <p>{home.footer.trademark}</p>
    </footer>
  );
}
