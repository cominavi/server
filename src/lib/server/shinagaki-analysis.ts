import { and, eq } from "drizzle-orm";

import { createDatabase } from "../db/client";
import { shinagakiAnalysisHeads, shinagakiAnalysisRecords } from "../db/schema";

// The public projection of an imported お品書き analysis.
//
// Two generations of results are stored as raw JSON: the C108 import
// (gpt/gemini, no contract id) and `cominavi-shinagaki-label/2` from
// cominavi/collector `labeling/`. Both keep the same top-level keys, so one
// reader serves both. Clients never see the stored JSON: it holds free text
// the models wrote for reviewers (evidence, visual descriptions) and, in the
// C108 generation, circle and pen names that only the catalog may state.
//
// The analysis is served by post, not by circle. The crawler can attach one
// post to several circles (both halves of a table, one account on two days)
// and can move it later; the stored `wc_id` is only the circle the post had
// when it was imported. A client shows the analysis beside the post, wherever
// the realtime updates currently put that post.
//
// Every value is read defensively. A field of the wrong type is left out
// instead of failing the response, because one malformed record must not hide
// the other analyses of the circle.

export interface ShinagakiAnalysisProduct {
  id: string;
  name?: string;
  nameZhHans?: string;
  releaseStatus: string;
  category: string;
  productType?: string;
  medium: string;
  origin: string;
  franchise?: string;
  otherFranchises: string[];
  characters: string[];
  pairings: string[];
  contentTags: string[];
  ageRating: string;
  priceJPY?: number;
  soldSeparately?: boolean;
  size?: string;
  pageCount?: number;
  quantityLimit?: number;
  saleDays: number[];
  venueOnly?: boolean;
  mailOrder: string;
  availability: string;
  confidence: number;
}

export interface ShinagakiAnalysisOffer {
  id: string;
  name?: string;
  nameZhHans?: string;
  type: string;
  priceJPY?: number;
  contents: Array<{ productID: string; quantity: number; role: string }>;
  condition?: string;
  quantityLimit?: number;
  confidence: number;
}

export interface ShinagakiAnalysis {
  model: string;
  status: string;
  confidence: number;
  usable: boolean;
  verdict?: string;
  summary?: { ja?: string; zhHans?: string; en?: string };
  printed: { day?: number; hall?: string; space?: string };
  otherSpaces: Array<{ day?: number; space: string; role: string }>;
  paymentMethods: string[];
  hasR18: boolean;
  conflictCount: number;
  products: ShinagakiAnalysisProduct[];
  offers: ShinagakiAnalysisOffer[];
}

export interface PostShinagakiAnalysis {
  eventNumber: number;
  postID: string;
  revision: string;
  analysis?: ShinagakiAnalysis;
}

export interface ShinagakiAnalysisRecord {
  model: string;
  status: string;
  overallConfidence: number;
  conflictCount: number;
  resultJSON: string;
}

// The analysis of one post in the event's active import. `revision` is "none"
// while the event has no import; `analysis` is absent when the post has none.
export async function loadPostShinagakiAnalysis(
  d1: D1Database,
  eventNumber: number,
  postID: string,
): Promise<PostShinagakiAnalysis> {
  const database = createDatabase(d1);
  // The head row comes back even when the post has no record, so "no import
  // yet" and "nothing for this post" stay distinguishable.
  const [row] = await database
    .select({
      revision: shinagakiAnalysisHeads.revision,
      model: shinagakiAnalysisRecords.model,
      status: shinagakiAnalysisRecords.status,
      overallConfidence: shinagakiAnalysisRecords.overallConfidence,
      conflictCount: shinagakiAnalysisRecords.conflictCount,
      resultJSON: shinagakiAnalysisRecords.resultJSON,
    })
    .from(shinagakiAnalysisHeads)
    .leftJoin(
      shinagakiAnalysisRecords,
      and(
        eq(
          shinagakiAnalysisRecords.eventNumber,
          shinagakiAnalysisHeads.eventNumber,
        ),
        eq(shinagakiAnalysisRecords.revision, shinagakiAnalysisHeads.revision),
        eq(shinagakiAnalysisRecords.postID, postID),
      ),
    )
    .where(eq(shinagakiAnalysisHeads.eventNumber, eventNumber))
    .limit(1);
  if (row === undefined) return { eventNumber, postID, revision: "none" };
  if (
    row.model === null ||
    row.status === null ||
    row.overallConfidence === null ||
    row.conflictCount === null ||
    row.resultJSON === null
  ) {
    return { eventNumber, postID, revision: row.revision };
  }
  return {
    eventNumber,
    postID,
    revision: row.revision,
    analysis: normalizeShinagakiAnalysis({
      model: row.model,
      status: row.status,
      overallConfidence: row.overallConfidence,
      conflictCount: row.conflictCount,
      resultJSON: row.resultJSON,
    }),
  };
}

export function normalizeShinagakiAnalysis(
  record: ShinagakiAnalysisRecord,
): ShinagakiAnalysis {
  const result = objectOf(parseJSON(record.resultJSON));
  const event = objectOf(result.event);
  const derived = objectOf(result.derived);
  const summary = objectOf(result.summary);
  const products = arrayOf(result.products).flatMap(normalizeProduct);
  const offers = arrayOf(result.offers).flatMap(normalizeOffer);
  const verdict = textOf(result.verdict);
  const summaryValue = dropUndefined({
    ja: textOf(summary.ja),
    zhHans: textOf(summary.zh_hans),
    en: textOf(summary.en),
  });
  return dropUndefined({
    model: record.model,
    status: record.status,
    confidence: unitInterval(record.overallConfidence),
    // The labeling harness states whether the post is this circle's menu for
    // this event. The C108 generation has no such verdict; there a record is
    // usable when something was read, even if that is only a set.
    usable:
      typeof derived.usable === "boolean"
        ? derived.usable
        : record.status !== "insufficient" &&
          products.length + offers.length > 0,
    verdict,
    summary: Object.keys(summaryValue).length === 0 ? undefined : summaryValue,
    printed: dropUndefined({
      day: dayOf(event.day_number),
      hall: textOf(event.area_or_hall),
      space: textOf(event.booth_code),
    }),
    otherSpaces: arrayOf(result.other_spaces).flatMap((value) => {
      const space = objectOf(value);
      const code = textOf(space.booth_code);
      return code === undefined
        ? []
        : [
            dropUndefined({
              day: dayOf(space.day_number),
              space: code,
              role: textOf(space.role) ?? "unknown",
            }),
          ];
    }),
    paymentMethods: textsOf(result.payment_methods),
    hasR18: products.some((product) => product.ageRating === "R18"),
    conflictCount: countOf(record.conflictCount) ?? 0,
    products,
    offers,
  });
}

function normalizeProduct(value: unknown): ShinagakiAnalysisProduct[] {
  const product = objectOf(value);
  const id = textOf(product.id);
  if (id === undefined) return [];
  const franchise = objectOf(product.franchise);
  const specifications = objectOf(product.specifications);
  const sales = objectOf(product.sales_conditions);
  return [
    dropUndefined({
      id,
      name: textOf(product.name_original),
      nameZhHans: textOf(product.name_zh),
      releaseStatus: textOf(product.release_status) ?? "unknown",
      category: textOf(product.category) ?? "other",
      productType: textOf(product.product_type),
      medium: textOf(product.content_medium) ?? "unknown",
      origin: textOf(product.original_or_fanwork) ?? "unknown",
      franchise: textOf(franchise.name),
      otherFranchises: namesOf(product.other_franchises),
      characters: namesOf(product.characters),
      pairings: namesOf(product.pairings),
      contentTags: textsOf(product.content_tags),
      ageRating: textOf(product.age_rating) ?? "unknown",
      priceJPY: countOf(product.price_jpy),
      // Only the C108 generation states this; the newer contract puts an item
      // that is not sold alone in an offer.
      soldSeparately:
        typeof product.standalone_available === "boolean"
          ? product.standalone_available
          : undefined,
      size: textOf(specifications.size),
      pageCount: countOf(specifications.page_count),
      quantityLimit: countOf(sales.quantity_limit),
      saleDays: arrayOf(sales.sale_days).flatMap((day) => {
        const number = dayOf(day);
        return number === undefined ? [] : [number];
      }),
      venueOnly:
        typeof sales.venue_only === "boolean" ? sales.venue_only : undefined,
      mailOrder: textOf(sales.mail_order) ?? "unknown",
      availability: textOf(sales.availability) ?? "unknown",
      confidence: unitInterval(product.confidence),
    }),
  ];
}

function normalizeOffer(value: unknown): ShinagakiAnalysisOffer[] {
  const offer = objectOf(value);
  const id = textOf(offer.id);
  if (id === undefined) return [];
  return [
    dropUndefined({
      id,
      name: textOf(offer.name_original),
      nameZhHans: textOf(offer.name_zh),
      type: textOf(offer.type) ?? "other",
      priceJPY: countOf(offer.price_jpy),
      contents: arrayOf(offer.contents).flatMap((value) => {
        const content = objectOf(value);
        const productID = textOf(content.product_id);
        return productID === undefined
          ? []
          : [
              {
                productID,
                quantity: countOf(content.quantity) ?? 1,
                role: textOf(content.role) ?? "included",
              },
            ];
      }),
      condition: textOf(offer.purchase_condition),
      quantityLimit: countOf(offer.quantity_limit),
      confidence: unitInterval(offer.confidence),
    }),
  ];
}

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// A non-empty string, trimmed. The stored results use `null` and, in the
// C108 generation, sometimes an empty string for "not printed".
function textOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function textsOf(value: unknown): string[] {
  return arrayOf(value).flatMap((item) => {
    const text = textOf(item);
    return text === undefined ? [] : [text];
  });
}

// Names as plain strings. The C108 generation wraps each character and
// pairing in an object with `name`.
function namesOf(value: unknown): string[] {
  const names = arrayOf(value).flatMap((item) => {
    const name = textOf(item) ?? textOf(objectOf(item).name);
    return name === undefined ? [] : [name];
  });
  return [...new Set(names)];
}

// A count or a price: a non-negative integer.
function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function dayOf(value: unknown): number | undefined {
  const day = countOf(value);
  return day !== undefined && day >= 1 && day <= 9 ? day : undefined;
}

function unitInterval(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : 0;
}

type DropUndefined<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<
    T[K],
    undefined
  >;
};

// The contract has no nullable field: a value that is absent is left out.
function dropUndefined<T extends Record<string, unknown>>(
  value: T,
): DropUndefined<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as DropUndefined<T>;
}
