import { z } from "zod";
import { loadPostShinagakiAnalysis } from "../../lib/server/shinagaki-analysis";
import { conditionalGetSpec } from "../conditional-get";
import { publicProcedure } from "../core";

// The public reading of the imported お品書き analysis (migration 0010,
// `pnpm shinagaki:prepare`). Vocabulary fields are plain strings, not enums:
// the labeling contract may add values, and a client generated from a closed
// enum would then reject the whole response. Objects stay open for the same
// reason. An absent value is left out; nothing is null.

const priceSchema = z
  .number()
  .int()
  .nonnegative()
  .describe("Japanese yen. 0 is a free item.");
const confidenceSchema = z.number().min(0).max(1);
const dayNumberSchema = z
  .number()
  .int()
  .min(1)
  .max(9)
  .describe("Day of the event, 1 for the first day.");

const productSchema = z.object({
  id: z
    .string()
    .describe("Unique in this analysis; offers refer to it. Not stable."),
  name: z.string().optional().describe("The item name as the circle wrote it."),
  nameZhHans: z.string().optional(),
  releaseStatus: z.string().describe("new, existing, reprint, or unknown."),
  category: z
    .string()
    .describe(
      "book, merchandise, digital, bonus, free_distribution, or other.",
    ),
  productType: z
    .string()
    .optional()
    .describe("The item type in Japanese as the circle words it."),
  medium: z
    .string()
    .describe(
      "manga, novel, illustration, photo, music, game, mixed, other, or unknown.",
    ),
  origin: z.string().describe("original, fanwork, mixed, or unknown."),
  franchise: z.string().optional().describe("The source work of a fanwork."),
  otherFranchises: z.array(z.string()),
  characters: z.array(z.string()),
  pairings: z.array(z.string()),
  contentTags: z
    .array(z.string())
    .describe(
      "Labels the circle printed: bl, yuri, nl, yume, all_characters, gag, serious, cosplay.",
    ),
  ageRating: z.string().describe("all_ages, R15, R18, or unknown."),
  priceJPY: priceSchema.optional(),
  soldSeparately: z
    .boolean()
    .optional()
    .describe(
      "False when the item is only sold as part of an offer. Absent when not known.",
    ),
  size: z.string().optional(),
  pageCount: z.number().int().nonnegative().optional(),
  quantityLimit: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("The most one buyer may take."),
  saleDays: z
    .array(dayNumberSchema)
    .describe("Days the item is sold on. Empty means the circle's own day."),
  venueOnly: z.boolean().optional(),
  mailOrder: z
    .string()
    .describe("available, planned, unavailable, or unknown."),
  availability: z
    .string()
    .describe("available, limited, sold_out, or unknown."),
  confidence: confidenceSchema,
});

const offerSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  nameZhHans: z.string().optional(),
  type: z
    .string()
    .describe("single, bundle, complete_set, random, choose_n, or other."),
  priceJPY: priceSchema.optional(),
  contents: z.array(
    z.object({
      productID: z.string(),
      quantity: z.number().int().nonnegative(),
      role: z.string().describe("main, included, bonus, or optional."),
    }),
  ),
  condition: z.string().optional().describe("What a buyer must do to get it."),
  quantityLimit: z.number().int().nonnegative().optional(),
  confidence: confidenceSchema,
});

const analysisSchema = z.object({
  model: z.string().describe("The model that read the images."),
  status: z.string().describe("complete, partial, or insufficient."),
  confidence: confidenceSchema,
  usable: z
    .boolean()
    .describe(
      "False when the post is not the item list of its circle for this event, or nothing was read. Do not show the items of an analysis that is not usable. The judgement was made for the circles the post had when the analysis was imported; a later import renews it.",
    ),
  verdict: z
    .string()
    .optional()
    .describe(
      "menu, partial_menu, announcement, not_menu, or unreadable. Absent for analyses made before Comiket 109.",
    ),
  summary: z
    .object({
      ja: z.string().optional(),
      zhHans: z.string().optional(),
      en: z.string().optional(),
    })
    .optional()
    .describe("One line per language."),
  printed: z
    .object({
      day: dayNumberSchema.optional(),
      hall: z.string().optional(),
      space: z.string().optional(),
    })
    .describe(
      "The day, hall, and space as the item list prints them. The catalog stays the authority for where a circle is.",
    ),
  otherSpaces: z
    .array(
      z.object({
        day: dayNumberSchema.optional(),
        space: z.string(),
        role: z.string().describe("consignment, joint, or second_space."),
      }),
    )
    .describe("Other spaces where the items are also sold."),
  paymentMethods: z
    .array(z.string())
    .describe("cash, paypay, credit_card, ic_card, or other_cashless."),
  hasR18: z.boolean().describe("True when an item is marked R18."),
  conflictCount: z
    .number()
    .int()
    .nonnegative()
    .describe("How many readings the image and the post text disagree on."),
  products: z.array(productSchema),
  offers: z.array(offerSchema),
});

const postShinagakiAnalysisSchema = z.object({
  eventNumber: z.number().int().positive().max(10_000),
  postID: z.string().describe("The X post that was read."),
  revision: z
    .string()
    .regex(/^(?:none|[0-9a-f]{64})$/)
    .describe("The event's active analysis import; none before the first."),
  analysis: analysisSchema
    .optional()
    .describe("Absent when the active import has nothing for the post."),
});

export const getPostShinagakiAnalysis = publicProcedure
  .use(conditionalGetSpec("The analysis of the post, when there is one."))
  .route({
    method: "GET",
    path: "/api/v2/events/{eventNumber}/posts/{postID}/shinagaki-analysis",
    operationId: "getPostShinagakiAnalysis",
    summary: "Get the item list analysis of one post",
    description:
      "Returns what a model read from one item list (お品書き) post: items, prices, sets, age rating, source work, payment methods, and one-line summaries. Use the `post.id` of a realtime update whose stateKind is shinagaki, and show the analysis beside that post, for every circle the updates attach it to. A post without an analysis, and an event without an import, return 200 without `analysis`. The analysis is machine-read: show it beside the post image, not in place of it. The response has a strong ETag and `Cache-Control: public, max-age=300`; a request whose If-None-Match matches returns 304 with no body. Requests with a query string are not cached.",
    tags: ["Realtime"],
    inputStructure: "detailed",
  })
  .input(
    z.object({
      params: z.object({
        eventNumber: z.string().regex(/^(?:[1-9]\d{0,3}|10000)$/),
        postID: z.string().regex(/^[1-9]\d{0,23}$/),
      }),
    }),
  )
  .output(postShinagakiAnalysisSchema)
  .handler(async ({ context, input }) =>
    loadPostShinagakiAnalysis(
      context.env.COMINAVI_DB,
      Number(input.params.eventNumber),
      input.params.postID,
    ),
  );

export const shinagakiAnalysisRouter = {
  getForPost: getPostShinagakiAnalysis,
};
