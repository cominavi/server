import { oo } from "@orpc/openapi";
import { os } from "@orpc/server";
import { z } from "zod";
import {
  eventLayerNotFoundError,
  parseEventLayerComiketNo,
} from "../../lib/event-layer/http";
import { eventLayerRegistry } from "../../lib/event-layer/registry";
import { publicProcedure } from "../core";

// The OpenAPI contract for the event layer. In production the Hono route in
// `src/api/app.ts` answers first and serves the precomputed bytes with an
// ETag (`src/lib/event-layer/http.ts`); this procedure documents the
// operation and returns the same document to direct oRPC callers.
//
// The exact document contract is the v1 JSON Schema owned by cominavi/ios
// (`src/lib/event-layer/schema/event-layer.v1.schema.json`); this zod schema
// describes the envelope and leaves feature properties open.

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const eventLayerSchema = z
  .object({
    type: z.literal("FeatureCollection"),
    schema: z.literal("cominavi.event-layer"),
    schemaVersion: z
      .literal(1)
      .describe("Clients ignore a file with a higher version than they know."),
    comiketNo: z.number().int().min(100),
    publishedAt: z
      .string()
      .describe("When this version of the file was made (ISO 8601)."),
    informationAsOf: dateSchema.describe(
      "The date of the newest official information in the file.",
    ),
    days: z.array(z.object({ day: z.number().int().min(1), date: dateSchema })),
    tickets: z.array(z.looseObject({ id: z.string() })),
    pending: z.array(
      z.object({ what: z.string().min(1), expectedBy: dateSchema.optional() }),
    ),
    features: z.array(
      z.looseObject({
        type: z.literal("Feature"),
        // A GeoJSON geometry, or null for `hallUse`. Left open because the
        // generated clients do not support null-only schema branches.
        geometry: z
          .unknown()
          .describe("A GeoJSON geometry, or null for a hallUse feature."),
        properties: z.looseObject({
          id: z.string(),
          class: z.enum(["hallUse", "area", "entrance", "queueArea", "route"]),
          source: z.looseObject({ kind: z.enum(["official", "officialX"]) }),
          checkedOn: dateSchema,
        }),
      }),
    ),
  })
  .describe(
    "A GeoJSON FeatureCollection: https://cominavi.net/schema/map/event-layer.v1.schema.json",
  );
// oRPC applies operation extenders from middlewares and errors, not from a
// wrapped procedure, so the conditional-request documentation is a no-op
// middleware.
const conditionalGetSpec = oo.spec(
  os.middleware(async ({ next }) => next()),
  (operation) => ({
    ...operation,
    parameters: [
      ...(operation.parameters ?? []),
      {
        name: "If-None-Match",
        in: "header",
        required: false,
        description: "An ETag from an earlier response.",
        schema: { type: "string" },
      },
    ],
    responses: {
      ...operation.responses,
      "200": {
        ...(operation.responses?.["200"] as object | undefined),
        description: "The event layer.",
        headers: {
          ETag: {
            description: "Strong ETag of the response bytes.",
            schema: { type: "string" },
          },
          "Cache-Control": { schema: { type: "string" } },
        },
      },
      "304": {
        description: "The client's copy is current.",
        headers: {
          ETag: { schema: { type: "string" } },
        },
      },
    },
  }),
);

export const getEventLayer = publicProcedure
  .use(conditionalGetSpec)
  .route({
    method: "GET",
    path: "/api/v2/event-layers/{comiketNo}",
    operationId: "getEventLayer",
    summary: "Get the event layer for one Comiket",
    description:
      "Returns the event layer: halls in use, event areas, entrances by ticket, queue areas and official routes, each with its official source and check date. The response has a strong ETag and `Cache-Control: public, max-age=300`; a request whose If-None-Match matches the current ETag returns 304 with no body.",
    tags: ["Map"],
    inputStructure: "detailed",
  })
  .input(
    z.object({
      params: z.object({
        comiketNo: z.string().regex(/^[1-9]\d{0,3}$/),
      }),
    }),
  )
  .output(eventLayerSchema)
  .handler(async ({ input }) => {
    const comiketNo = parseEventLayerComiketNo(input.params.comiketNo);
    const representation = await eventLayerRegistry.find(comiketNo);
    if (representation === undefined) throw eventLayerNotFoundError(comiketNo);
    return representation.document as z.infer<typeof eventLayerSchema>;
  });

export const eventLayersRouter = {
  get: getEventLayer,
};
