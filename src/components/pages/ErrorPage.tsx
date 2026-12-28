import React from "react";
import { Heading, Icon, SiteFooter, SiteHeader } from "./SiteParts";

export default function ErrorPage({ status }: { status: 404 | 500 }) {
  return (
    <main className="home">
      <section className="home-hero" id="top">
        <SiteHeader locale="ja">
          <a href="/en/" lang="en" hrefLang="en">
            <Icon name="globe" />
            English home
          </a>
        </SiteHeader>
        <div className="error-copy">
          <p className="home-hero__badge">
            <Icon name={status === 404 ? "search" : "triangle-alert"} />
            {status}
          </p>
          <h1>
            <Heading>
              {status === 404
                ? "ページが|{{見つかりません。}}"
                : "ページを|{{開けませんでした。}}"}
            </Heading>
          </h1>
          <p lang="en">
            {status === 404
              ? "Page not found."
              : "We couldn’t load this page. Please try again later."}
          </p>
          <a className="home-action" href="/">
            コミナビのホームへ
            <Icon name="arrow-right" />
          </a>
        </div>
      </section>
      <SiteFooter locale="ja" showSample={false} />
    </main>
  );
}
