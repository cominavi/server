import * as Automerge from "@automerge/automerge";
import { sha256Hex } from "./auth-sessions";
import {
  applyPlanOperation,
  canonicalJSON,
  changeAncestry,
  forkPlanDocument,
  freePlanDocument,
  isParentResolution,
  PlanDocumentError,
  replayHistory,
  type PlanDocument,
  type PlanOperation,
} from "./plan-document";

type Document = Automerge.Doc<PlanDocument>;
type Handle = ReturnType<typeof Automerge.getBackend>;
type Change = Pick<
  ReturnType<typeof Automerge.getChangesMetaSince>[number],
  "hash" | "deps" | "startOp" | "time"
>;

/**
 * Writes the edits that a parent resolution hid once more, on the copy that
 * the plan shows (cominavi/server#72).
 *
 * A resolution replaces the copies of a circle or need by a new object. An
 * edit that is concurrent with it went to an old object. The repeat is an
 * ordinary v1 operation of the same member, so the released clients accept and
 * show it. It depends on the edit, on the resolution and on nothing else: an
 * edit of the new object by a third device stays concurrent with it, and the
 * clients ask about these two as they do about any other two edits.
 *
 * `known` is the ledger before this frame. Only a pair of an edit and a
 * resolution that is new since then is looked at. The result is on a handle of
 * its own, or null when there is nothing to repeat.
 */
export async function carryLateEdits(
  document: Document,
  known: PlanDocument["operations"],
  maximumOperations: number,
): Promise<Document | null> {
  const operations = Object.entries(document.operations);
  const isNew = (operationID: string) => !Object.hasOwn(known, operationID);
  const resolutions = operations.filter(([, operation]) =>
    isParentResolution(operation),
  );
  const edits = operations.flatMap(([operationID, operation]) => {
    if (
      isParentResolution(operation) ||
      operation.type === "shared_plan.circle.presence.v1"
    )
      return [];
    const candidates = resolutions.filter(([, resolution]) =>
      replacesParentOf(resolution, operation),
    );
    return isNew(operationID)
      ? candidates.length > 0
        ? [{ operationID, operation, candidates }]
        : []
      : candidates.some(([resolutionID]) => isNew(resolutionID))
        ? [{ operationID, operation, candidates }]
        : [];
  });
  if (edits.length === 0) return null;

  const history = Automerge.getChangesMetaSince(document, []);
  const position = new Map(history.map(({ hash }, index) => [hash, index]));
  const changes = new Map<string, Change>(
    history.map((change) => [change.hash, change]),
  );
  const changeOf = new Map(
    history.map((change) => [
      (change.message ?? "").slice("operation:".length),
      change.hash,
    ]),
  );
  const ancestry = changeAncestry(history);
  const knows = (later: string, earlier: string) =>
    ancestry.descendsFromBoth(later, earlier, earlier);

  // The repeat of an operation has a fixed ID, so one is never made twice, and
  // the original of a repeat can be found.
  const wcIDs = new Set(edits.map(({ operation }) => operation.payload.wcID));
  const repeatOf = new Map<string, string>();
  const originalOf = new Map<string, string>();
  for (const [operationID, operation] of operations) {
    if (!wcIDs.has(operation.payload.wcID)) continue;
    const repeatID = await repeatOperationID(operationID);
    repeatOf.set(operationID, repeatID);
    if (changeOf.has(repeatID)) originalOf.set(repeatID, operationID);
  }

  const targets = new Map<string, string | undefined>();
  const targetOf = (edit: string): string | undefined => {
    if (!targets.has(edit))
      targets.set(edit, writtenObject(document, changes.get(edit)!));
    return targets.get(edit);
  };
  const replaced = new Map<string, Set<string>>();
  /**
   * True when the object that `resolution` wrote has the effect of `edit`: a
   * copy that it combined had it, from the edit itself or from an earlier
   * resolution.
   */
  const contains = (
    resolution: string,
    edit: string,
    wcID: string,
    candidates: readonly string[],
  ): boolean => {
    if (!knows(resolution, edit)) return false;
    let copies = replaced.get(resolution);
    if (!copies) {
      copies = shownObjects(document, wcID, changes.get(resolution)!.deps);
      replaced.set(resolution, copies);
    }
    return (
      copies.has(targetOf(edit) ?? "") ||
      candidates.some(
        (other) =>
          knows(resolution, other) && contains(other, edit, wcID, candidates),
      )
    );
  };

  const live = new Map<string, Set<string>>();
  const late = edits
    .flatMap(({ operationID, operation, candidates }) => {
      if (changeOf.has(repeatOf.get(operationID)!)) return [];
      const hash = changeOf.get(operationID)!;
      const wcID = String(operation.payload.wcID);
      const candidateHashes = candidates.map(([id]) => changeOf.get(id)!);
      if (candidateHashes.every((resolution) => knows(hash, resolution)))
        return [];
      const versions = [hash];
      for (
        let original = originalOf.get(operationID);
        original;
        original = originalOf.get(original)
      )
        versions.push(changeOf.get(original)!);
      const missing = candidateHashes.filter(
        (resolution) =>
          !knows(hash, resolution) &&
          !versions.some((version) =>
            contains(resolution, version, wcID, candidateHashes),
          ),
      );
      if (missing.length === 0) return [];
      const shown = live.get(wcID) ?? shownObjects(document, wcID);
      live.set(wcID, shown);
      const target = targetOf(hash);
      return target && !shown.has(target)
        ? [{ operationID, operation, hash, missing, target }]
        : [];
    })
    .sort(
      (left, right) => position.get(left.hash)! - position.get(right.hash)!,
    );
  if (late.length === 0 || operations.length + late.length > maximumOperations)
    return null;

  // A fork, because applyChanges moves the handle that it writes to.
  let working = forkPlanDocument(document);
  let carried = 0;
  // One branch serves a whole offline batch, because each edit of it depends
  // on the one before.
  let branch: Document | undefined;
  let branchChanges = new Set<string>();
  try {
    for (const edit of late) {
      const repeatID = repeatOf.get(edit.operationID)!;
      const heads = [edit.hash, ...edit.missing];
      for (const operationID of repeatOf.keys()) {
        if (!knows(edit.hash, changeOf.get(operationID)!)) continue;
        for (
          let next = repeatOf.get(operationID);
          next && changeOf.has(next);
          next = repeatOf.get(next)
        )
          heads.push(changeOf.get(next)!);
      }
      const wanted = withAncestors(heads, changes);
      if (branch && isSubset(branchChanges, wanted)) {
        const handle = Automerge.getBackend(working);
        const missing = Array.from(changes.keys()).filter(
          (hash) => wanted.has(hash) && !branchChanges.has(hash),
        );
        if (missing.length > 0)
          [branch] = Automerge.applyChanges(
            branch,
            missing.map((hash) => handle.getChangeByHash(hash)!),
          );
      } else {
        freePlanDocument(branch);
        branch = undefined;
        // A new actor: a change depends on every earlier change of its actor,
        // and this branch does not have the repeats of another branch.
        branch = replayHistory(working, heads, randomActorID());
      }
      branchChanges = wanted;
      const payload = repeatPayload(
        working,
        branch,
        edit.operation,
        edit.target,
        changes.get(edit.hash)!.deps,
      );
      if (!payload) continue;
      try {
        branch = Automerge.change(
          branch,
          {
            message: `operation:${repeatID}`,
            time: changes.get(edit.hash)!.time,
          },
          (draft) =>
            applyPlanOperation(draft, repeatID, {
              type: edit.operation.type,
              actorUserID: String(edit.operation.actorUserID),
              payload,
            }),
        );
      } catch (error) {
        // For example a wanted quantity of a need that the resolution removed.
        if (error instanceof PlanDocumentError) continue;
        throw error;
      }
      const bytes = Automerge.getLastLocalChange(branch)!;
      const added = Automerge.decodeChange(bytes);
      [working] = Automerge.applyChanges(working, [bytes]);
      changes.set(added.hash, added);
      changeOf.set(repeatID, added.hash);
      branchChanges.add(added.hash);
      carried += 1;
    }
  } catch (error) {
    freePlanDocument(working);
    throw error;
  } finally {
    freePlanDocument(branch);
  }
  if (carried > 0) return working;
  freePlanDocument(working);
  return null;
}

function replacesParentOf(
  resolution: PlanOperation,
  edit: PlanOperation,
): boolean {
  return (
    edit.payload.wcID === resolution.payload.wcID &&
    (resolution.type === "shared_plan.circle.resolve_parent.v1" ||
      edit.payload.needID === resolution.payload.needID)
  );
}

/**
 * What the repeat of `operation` writes, or null when there is nothing to
 * carry. `target` is the object that the member edited and `seen` the state
 * that the member edited; `branch` has the copy that the plan shows now.
 */
function repeatPayload(
  document: Document,
  branch: Document,
  operation: PlanOperation,
  target: string,
  seen: string[],
): PlanOperation["payload"] | null {
  const handle = Automerge.getBackend(document);
  const payload = structuredClone(
    JSON.parse(canonicalJSON(operation.payload)),
  ) as PlanOperation["payload"];
  const circle = branch.circles[String(payload.wcID)];
  if (circle?.presence.state !== "active") return null;
  const need =
    typeof payload.needID === "string"
      ? circle.needs[payload.needID]
      : undefined;
  switch (operation.type) {
    case "shared_plan.circle.memo.splice.v1": {
      const text = String(payload.text);
      if (handle.text(target, seen) === circle.memo) return payload;
      // The position is one of another text. Keep what the member wrote, and
      // delete nothing.
      if (text.length === 0) return null;
      return {
        ...payload,
        index: Array.from(circle.memo).length,
        deleteCount: 0,
        text: circle.memo.length > 0 ? `\n${text}` : text,
      };
    }
    case "shared_plan.need.create.v1":
      return need?.presence.state === "active" ? null : payload;
    case "shared_plan.need.delete.v1":
      // Someone else changed the need, for example bought it: keep it, as the
      // clients do for a removal against a purchase.
      return need?.presence.state === "active" &&
        needContent(handle.materialize(target, seen)) === needContent(need)
        ? payload
        : null;
    case "shared_plan.need.fulfilled_quantity.v1": {
      if (need?.presence.state !== "active") return null;
      // The copy can have a purchase that this member did not know. Count
      // both. The clients ask a person about two concurrent purchases. Here
      // they cannot, because the resolution wrote one value (open point).
      const before = Number(handle.get(target, "fulfilledQuantity", seen) ?? 0);
      const quantity =
        need.fulfilledQuantity + Number(payload.fulfilledQuantity) - before;
      const fulfilledQuantity = Math.min(999, Math.max(0, quantity));
      return fulfilledQuantity === need.fulfilledQuantity
        ? null
        : { ...payload, fulfilledQuantity };
    }
    case "shared_plan.need.wanted_quantity.v1":
      return need?.presence.state !== "active" ||
        need.wantedQuantity === payload.wantedQuantity
        ? null
        : payload;
    case "shared_plan.need.buyer_allocation.v1":
      return need?.presence.state !== "active" ||
        (need.buyerAllocations[String(payload.buyerUserID)] ?? 0) ===
          payload.quantity
        ? null
        : payload;
    case "shared_plan.circle.communication.set.v1":
      return canonicalJSON(circle.communicationState[String(payload.key)]) ===
        canonicalJSON(payload.value)
        ? null
        : payload;
    default:
      return null;
  }
}

/** A need without the operation that last set its presence. */
function needContent(need: unknown): string {
  const { presence: _presence, ...content } = need as Record<string, unknown>;
  return canonicalJSON(content);
}

/** Every object of a circle that a document path reaches, in each copy. */
function shownObjects(
  document: Document,
  wcID: string,
  heads?: string[],
): Set<string> {
  const handle = Automerge.getBackend(document);
  const result = new Set<string>();
  const add = (object: string, key: string): string[] =>
    handle.getAll(object, key, heads).flatMap(([type, value]) => {
      if (type !== "map" && type !== "text") return [];
      result.add(String(value));
      return [String(value)];
    });
  const circles = Automerge.getObjectId(document.circles)!;
  for (const circle of add(circles, wcID)) {
    add(circle, "memo");
    add(circle, "communicationState");
    for (const needs of add(circle, "needs"))
      for (const needID of handle.keys(needs, heads))
        for (const need of add(needs, needID)) add(need, "buyerAllocations");
  }
  return result;
}

/** The object of the plan content that a change wrote to. */
function writtenObject(document: Document, change: Change): string | undefined {
  const handle: Handle = Automerge.getBackend(document);
  const operations = Automerge.getObjectId(document.operations);
  // An object that the change itself made has a counter from startOp on.
  return Automerge.decodeChange(handle.getChangeByHash(change.hash)!).ops.find(
    ({ obj }) =>
      obj !== operations && Number.parseInt(obj, 10) < change.startOp,
  )?.obj;
}

function withAncestors(
  heads: readonly string[],
  changes: ReadonlyMap<string, Change>,
): Set<string> {
  const result = new Set<string>();
  const pending = heads.slice();
  while (pending.length > 0) {
    const hash = pending.pop()!;
    if (result.has(hash)) continue;
    result.add(hash);
    pending.push(...changes.get(hash)!.deps);
  }
  return result;
}

function isSubset(part: ReadonlySet<string>, whole: ReadonlySet<string>) {
  for (const value of part) if (!whole.has(value)) return false;
  return true;
}

async function repeatOperationID(operationID: string): Promise<string> {
  const hash = await sha256Hex(`cominavi.shared-plan.repeat.v1:${operationID}`);
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `4${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join("-");
}

function randomActorID(): string {
  return crypto.randomUUID().replaceAll("-", "");
}
