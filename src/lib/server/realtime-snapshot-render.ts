import type { CrawlerEvent } from "./crawler-ingest";

/**
 * The public reset feed sends one complete snapshot in a single response
 * (shipped iOS rejects a paged reset). Building that body per request parsed
 * and re-validated the whole snapshot, which cost seconds of CPU and more
 * memory than an isolate has at Comiket scale. The body's snapshot part
 * depends only on the publication, so it is rendered once per publication
 * into R2 and streamed afterwards.
 *
 * A locally rendered cache entry can be rebuilt on demand. A streamed
 * publication instead keeps both immutable objects for the version's life.
 */

const renderedSnapshotContentType =
  "application/vnd.cominavi.realtime-reset-updates-v1+json";
/**
 * Part of every object key. Increase it with any change to the JSON this
 * service emits for an update, so that objects rendered by older code are
 * not served as the new format.
 */
const rendererVersion = "1";
/** Covers every renderer version, so cleanup also removes older formats. */
export const renderedSnapshotObjectPrefix = "crawler-realtime-rendered/";
export const streamedSnapshotPrefix = "crawler-realtime/streamed-v1/";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** Serializes one snapshot event as its public update JSON object. */
export type SnapshotUpdateSerializer = (
  event: CrawlerEvent,
  publicationCursor: number,
) => string;

export interface RenderedSnapshotIdentity {
  eventNumber: number;
  revision: string;
  publicationCursor: number;
  sourceKey?: string;
}

export interface RenderedSnapshotMetadata {
  /** SHA-256 of the rendered bytes; it feeds the response ETag. */
  sha256: string;
  byteCount: number;
  updateCount: number;
  /** Empty when the snapshot has no events. */
  firstEventKey: string;
  lastEventKey: string;
}

export interface RenderedSnapshot extends RenderedSnapshotMetadata {
  /** Comma-separated update objects without the enclosing brackets. */
  bytes: Uint8Array;
}

export interface StoredRenderedSnapshot extends RenderedSnapshotMetadata {
  body: ReadableStream<Uint8Array>;
}

/** The cursor is part of the key because every update embeds it. */
export function renderedSnapshotObjectKey(
  identity: RenderedSnapshotIdentity,
): string {
  if (identity.sourceKey?.startsWith(streamedSnapshotPrefix))
    return identity.sourceKey + ".updates";
  return `${renderedSnapshotObjectPrefix}v${rendererVersion}/events/${identity.eventNumber}/sha256/${identity.revision}/cursor-${identity.publicationCursor}.json`;
}

/**
 * Room for what an update adds to its stored event: the cursor, a copy of the
 * post time and the circle name, which is empty when the event has none.
 */
const addedBytesPerUpdate = 64;

/**
 * The first buffer size for a render. With enough room the render writes into
 * one buffer; a buffer that grows exists twice during the copy.
 */
export function renderedSnapshotCapacity(stored: {
  byteCount: number;
  updateCount: number;
}): number {
  return stored.byteCount + stored.updateCount * addedBytesPerUpdate;
}

/**
 * Renders events in their given order, which must be ascending by event key
 * in code-unit order. That is the order a validated snapshot stores and the
 * order shipped iOS requires among updates that share a cursor.
 */
export async function renderSnapshotUpdates(
  events: Iterable<CrawlerEvent>,
  publicationCursor: number,
  serialize: SnapshotUpdateSerializer,
  capacityHint = 1 << 20,
): Promise<RenderedSnapshot> {
  const sink = new ByteSink(capacityHint);
  let updateCount = 0;
  let firstEventKey = "";
  let lastEventKey = "";
  for (const event of events) {
    if (updateCount === 0) firstEventKey = event.eventKey;
    else if (!(lastEventKey < event.eventKey)) {
      throw new Error("Snapshot events are not in ascending event key order.");
    }
    lastEventKey = event.eventKey;
    if (updateCount > 0) sink.append(",");
    sink.append(serialize(event, publicationCursor));
    updateCount += 1;
  }
  const bytes = sink.bytes();
  return {
    bytes,
    sha256: await sha256Hex(bytes),
    byteCount: bytes.byteLength,
    updateCount,
    firstEventKey,
    lastEventKey,
  };
}

/**
 * Yields the UTF-8 bytes of each element of the top-level `events` array of
 * a stored snapshot, so a caller can parse one event at a time instead of
 * holding the parsed snapshot. The input is JSON this service wrote.
 */
export function* snapshotEventSlices(
  snapshot: Uint8Array,
): Generator<Uint8Array> {
  const quote = 0x22;
  const backslash = 0x5c;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  let lastTopLevelString = "";
  let inEvents = false;
  let elementStart = -1;
  for (let index = 0; index < snapshot.length; index += 1) {
    const byte = snapshot[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (byte === backslash) escaped = true;
      else if (byte === quote) {
        inString = false;
        if (depth === 1 && !inEvents) {
          lastTopLevelString = decoder.decode(
            snapshot.subarray(stringStart + 1, index),
          );
        }
      }
      continue;
    }
    if (byte === quote) {
      inString = true;
      stringStart = index;
    } else if (byte === 0x7b /* { */ || byte === 0x5b /* [ */) {
      if (depth === 1 && byte === 0x5b && lastTopLevelString === "events") {
        inEvents = true;
      } else if (inEvents && depth === 2 && elementStart < 0) {
        elementStart = index;
      }
      depth += 1;
    } else if (byte === 0x7d /* } */ || byte === 0x5d /* ] */) {
      depth -= 1;
      if (inEvents && depth === 2 && elementStart >= 0) {
        yield snapshot.subarray(elementStart, index + 1);
        elementStart = -1;
      } else if (inEvents && depth === 1) {
        return;
      }
    }
  }
  if (depth !== 0 || inString || inEvents) {
    throw new Error("The stored snapshot is not complete JSON.");
  }
}

export function decodeSnapshotEventSlice(slice: Uint8Array): unknown {
  return JSON.parse(decoder.decode(slice));
}

export async function storeRenderedSnapshot(
  bucket: R2Bucket,
  identity: RenderedSnapshotIdentity,
  rendered: RenderedSnapshot,
): Promise<void> {
  await bucket.put(
    renderedSnapshotObjectKey(identity),
    rendered.bytes,
    renderedSnapshotMetadata(identity, rendered),
  );
}

export function renderedSnapshotMetadata(
  identity: RenderedSnapshotIdentity,
  rendered: RenderedSnapshotMetadata,
) {
  return {
    httpMetadata: { contentType: renderedSnapshotContentType },
    customMetadata: {
      rendererVersion,
      eventNumber: String(identity.eventNumber),
      revision: identity.revision,
      publicationCursor: String(identity.publicationCursor),
      sha256: rendered.sha256,
      updateCount: String(rendered.updateCount),
      firstEventKey: rendered.firstEventKey,
      lastEventKey: rendered.lastEventKey,
    },
  };
}

/** Returns null when no usable rendered object exists for this identity. */
export async function openRenderedSnapshot(
  bucket: R2Bucket,
  identity: RenderedSnapshotIdentity,
  expectedUpdateCount: number,
): Promise<StoredRenderedSnapshot | null> {
  const object = await bucket.get(renderedSnapshotObjectKey(identity));
  if (!object) return null;
  const metadata = usableMetadata(object, identity, expectedUpdateCount);
  if (!metadata) {
    await object.body.cancel().catch(() => undefined);
    return null;
  }
  return { ...metadata, body: object.body };
}

export async function hasRenderedSnapshot(
  bucket: R2Bucket,
  identity: RenderedSnapshotIdentity,
  expectedUpdateCount: number,
): Promise<boolean> {
  const object = await bucket.head(renderedSnapshotObjectKey(identity));
  return (
    object !== null &&
    usableMetadata(object, identity, expectedUpdateCount) !== null
  );
}

function usableMetadata(
  object: R2Object,
  identity: RenderedSnapshotIdentity,
  expectedUpdateCount: number,
): RenderedSnapshotMetadata | null {
  const metadata = object.customMetadata ?? {};
  if (
    (identity.sourceKey?.startsWith(streamedSnapshotPrefix) &&
      (!object.checksums.sha256 ||
        Buffer.from(object.checksums.sha256).toString("hex") !==
          metadata.sha256)) ||
    metadata.rendererVersion !== rendererVersion ||
    metadata.eventNumber !== String(identity.eventNumber) ||
    metadata.revision !== identity.revision ||
    metadata.publicationCursor !== String(identity.publicationCursor) ||
    metadata.updateCount !== String(expectedUpdateCount) ||
    !/^[0-9a-f]{64}$/.test(metadata.sha256 ?? "") ||
    typeof metadata.firstEventKey !== "string" ||
    typeof metadata.lastEventKey !== "string"
  ) {
    return null;
  }
  return {
    sha256: metadata.sha256!,
    byteCount: object.size,
    updateCount: expectedUpdateCount,
    firstEventKey: metadata.firstEventKey,
    lastEventKey: metadata.lastEventKey,
  };
}

/** Appends UTF-8 text to one growing buffer instead of keeping the strings. */
export class ByteSink {
  private buffer: Uint8Array;
  private length = 0;

  constructor(capacity: number) {
    this.buffer = new Uint8Array(Math.max(capacity, 1024));
  }

  append(text: string): void {
    for (let rest = text; ;) {
      const { read, written } = encoder.encodeInto(
        rest,
        this.buffer.subarray(this.length),
      );
      this.length += written;
      if (read === rest.length) return;
      rest = rest.slice(read);
      // One UTF-16 code unit encodes to at most three UTF-8 bytes.
      const grown = new Uint8Array(
        Math.max(
          this.length + rest.length * 3,
          Math.ceil(this.buffer.length * 1.25),
        ),
      );
      grown.set(this.buffer.subarray(0, this.length));
      this.buffer = grown;
    }
  }

  bytes(): Uint8Array {
    return this.buffer.subarray(0, this.length);
  }
}

async function sha256Hex(value: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    value as Uint8Array<ArrayBuffer>,
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
