import type { APIRoute } from "astro";
import {
  homeAlternates,
  homePath,
  offlineGuidePath,
  siteLocales,
} from "../components/pages/site-locale";

export const prerender = true;

// The public pages: the homepage in each language, the guide, and the privacy
// policy.
// Invitations are private links and never appear here.
export const GET: APIRoute = ({ site }) => {
  const absolute = (path: string) => new URL(path, site).href;
  const alternates = homeAlternates()
    .map(
      ({ hreflang, path }) =>
        `<xhtml:link rel="alternate" hreflang="${hreflang}" href="${absolute(path)}"/>`,
    )
    .join("");
  const urls = [
    ...siteLocales.map(
      (locale) =>
        `<url><loc>${absolute(homePath(locale))}</loc>${alternates}</url>`,
    ),
    `<url><loc>${absolute(offlineGuidePath)}</loc></url>`,
    `<url><loc>${absolute("/privacy/")}</loc></url>`,
  ];
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls.join("")}</urlset>\n`,
    { headers: { "Content-Type": "application/xml; charset=utf-8" } },
  );
};
