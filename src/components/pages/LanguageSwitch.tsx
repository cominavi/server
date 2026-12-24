import React from "react";
import {
  homePath,
  siteLocaleNames,
  siteLocales,
  type SiteLocale,
} from "./site-locale";

type LanguageSwitchProps = {
  current: SiteLocale;
  label: string;
  /**
   * `routes`: each language is a link to its own homepage.
   * `preference`: the page has one URL for every language (the invitation
   * page). Each language is a button; `scripts/language-switch.ts` stores the
   * choice and reloads the page. The control stays hidden without the script.
   */
  mode: "routes" | "preference";
};

/**
 * The visible language control: a disclosure that lists every language under
 * its own name.
 */
export default function LanguageSwitch({
  current,
  label,
  mode,
}: LanguageSwitchProps) {
  return (
    <details
      className="lang-switch"
      data-language-switch
      hidden={mode === "preference"}
    >
      <summary aria-label={`${label}: ${siteLocaleNames[current]}`}>
        <svg aria-hidden="true">
          <use href="#icon-globe" />
        </svg>
        <span lang={current}>{siteLocaleNames[current]}</span>
        <svg className="lang-switch__chevron" aria-hidden="true">
          <use href="#icon-chevron-down" />
        </svg>
      </summary>
      <ul aria-label={label}>
        {siteLocales.map((locale) => {
          const name = (
            <>
              <span>{siteLocaleNames[locale]}</span>
              {locale === current ? (
                <svg aria-hidden="true">
                  <use href="#icon-check" />
                </svg>
              ) : null}
            </>
          );
          return (
            <li key={locale}>
              {mode === "routes" ? (
                <a
                  href={homePath(locale)}
                  hrefLang={locale}
                  lang={locale}
                  aria-current={locale === current ? "page" : undefined}
                >
                  {name}
                </a>
              ) : (
                <button
                  type="button"
                  lang={locale}
                  aria-current={locale === current ? "true" : undefined}
                  data-set-language={locale}
                >
                  {name}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
