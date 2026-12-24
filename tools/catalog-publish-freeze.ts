/**
 * Times when no catalog version may become active. A publication makes every
 * installed app download the whole catalog again (523 MB for Comiket 109) and
 * makes the tag overlay unavailable until the collector publishes a new one,
 * so none may start while people are at the event.
 *
 * `from` is included and `until` is not. Add a window here before each event.
 */
export const catalogPublishFreezes: readonly CatalogPublishFreeze[] = [
  {
    reason: "Comiket 109 (2026-12-29 to 2026-12-31)",
    // The evening before day 1, to one hour after the circles close on day 3.
    from: "2026-12-28T18:00:00+09:00",
    until: "2026-12-31T17:00:00+09:00",
  },
];

export interface CatalogPublishFreeze {
  reason: string;
  from: string;
  until: string;
}

export const ignorePublishFreezeFlag = "--ignore-publish-freeze";

export function activeCatalogPublishFreeze(
  now: Date,
  freezes: readonly CatalogPublishFreeze[] = catalogPublishFreezes,
): CatalogPublishFreeze | null {
  const time = now.getTime();
  if (!Number.isFinite(time)) throw new Error("The current time is invalid.");
  for (const freeze of freezes) {
    const from = Date.parse(freeze.from);
    const until = Date.parse(freeze.until);
    if (!Number.isFinite(from) || !Number.isFinite(until) || from >= until) {
      throw new Error(`The publish freeze "${freeze.reason}" is invalid.`);
    }
    if (time >= from && time < until) return freeze;
  }
  return null;
}

export class CatalogPublishFreezeError extends Error {}

/**
 * Throws inside a freeze unless the operator chose to ignore it.
 * `beforeActivation` is the check of a publication that started before the
 * freeze: its uploads were sent, and only the activation is held back.
 */
export function assertCatalogPublishAllowed(
  now: Date,
  ignoreFreeze: boolean,
  freezes: readonly CatalogPublishFreeze[] = catalogPublishFreezes,
  beforeActivation = false,
): void {
  const freeze = activeCatalogPublishFreeze(now, freezes);
  if (!freeze || ignoreFreeze) return;
  throw new CatalogPublishFreezeError(
    `Catalog publication is frozen for ${freeze.reason}, from ${freeze.from} until ${freeze.until}. ${
      beforeActivation
        ? "The files were uploaded, but no version became active."
        : "Nothing was sent."
    } A publication now makes every installed app download the whole catalog again. If it must happen, repeat the command with ${ignorePublishFreezeFlag}.`,
  );
}
