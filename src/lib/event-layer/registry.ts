/**
 * Data layer for the event layer (cominavi/cominavi#77).
 *
 * Each Comiket's event layer is a static file in `./data/comiket-<N>.json`,
 * checked against the verbatim v1 JSON Schemas in `./schema/` by the test
 * suite (`tests/event-layer.test.ts`). The Worker does not validate at run
 * time: a file reaches production only after the deploy workflow's tests pass.
 *
 * A correction is a pull request that edits the data file (bump `publishedAt`,
 * and `informationAsOf` when the official information is newer), then a deploy.
 * A new Comiket is a new data file plus one line in `publishedEventLayers`.
 */
import comiket109 from "./data/comiket-109.json";

/** The top-level members every v1 event layer has; features stay opaque here. */
export interface EventLayerDocument {
  type: "FeatureCollection";
  schema: "cominavi.event-layer";
  schemaVersion: 1;
  comiketNo: number;
  publishedAt: string;
  informationAsOf: string;
  days: Array<{ day: number; date: string }>;
  tickets: unknown[];
  pending: Array<{ what: string; expectedBy?: string }>;
  features: unknown[];
}

/** One served representation: the exact bytes and their strong ETag. */
export interface EventLayerRepresentation {
  comiketNo: number;
  document: EventLayerDocument;
  body: Uint8Array<ArrayBuffer>;
  etag: string;
}

export interface EventLayerRegistry {
  comiketNumbers(): number[];
  find(comiketNo: number): Promise<EventLayerRepresentation | undefined>;
}

/** Every published event layer. Keep in step with the files in `./data/`. */
export const publishedEventLayers: readonly EventLayerDocument[] = [
  comiket109 as EventLayerDocument,
];

/**
 * Builds a registry over the given documents. The served bytes and their
 * SHA-256 ETag are computed once per document, on first use, and reused for
 * every later request in the isolate.
 */
export function createEventLayerRegistry(
  documents: readonly EventLayerDocument[],
): EventLayerRegistry {
  const documentsByNumber = new Map<number, EventLayerDocument>();
  for (const document of documents) {
    if (documentsByNumber.has(document.comiketNo)) {
      throw new Error(`Two event layers claim Comiket ${document.comiketNo}.`);
    }
    documentsByNumber.set(document.comiketNo, document);
  }
  const representations = new Map<number, Promise<EventLayerRepresentation>>();

  return {
    comiketNumbers: () => [...documentsByNumber.keys()].sort((a, b) => a - b),
    find(comiketNo) {
      const document = documentsByNumber.get(comiketNo);
      if (document === undefined) return Promise.resolve(undefined);
      let representation = representations.get(comiketNo);
      if (representation === undefined) {
        representation = representEventLayer(document);
        representations.set(comiketNo, representation);
      }
      return representation;
    },
  };
}

export const eventLayerRegistry =
  createEventLayerRegistry(publishedEventLayers);

async function representEventLayer(
  document: EventLayerDocument,
): Promise<EventLayerRepresentation> {
  const body = new TextEncoder().encode(JSON.stringify(document));
  const digest = await crypto.subtle.digest("SHA-256", body);
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return {
    comiketNo: document.comiketNo,
    document,
    body,
    etag: `"sha256-${hex}"`,
  };
}
