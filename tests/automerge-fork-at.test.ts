import * as Automerge from "@automerge/automerge";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { forkPlanDocument } from "../src/lib/server/plan-document";
import type { PlanDocument } from "../src/lib/server/plan-document";
import {
  forkAtPanics,
  turnTakingFixture,
  turnTakingHistory,
} from "./turn-taking-history";

// Automerge 3.2.6 `fork_at` panics on the history of two devices that edit in
// turn; see replayHistory in src/lib/server/plan-document.ts.

test("no source file can call Automerge fork_at", () => {
  const calls = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(ts|tsx|astro)$/.test(name))
    .flatMap((name) => {
      const source = readFileSync(join("src", name), "utf8");
      if (!source.includes("@automerge/automerge")) return [];
      // `clone` is `fork_at` for a view and for a document that is out of
      // date, so only forkPlanDocument, which checks for that, may call it.
      // The other names reach `fork_at` or `fork` directly.
      const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      return Array.from(
        code.matchAll(
          /\b(?:clone|fork|forkAt|fork_at)\b["'`\]]*\s*(?:<[^()]*>\s*)?[(,}]/g,
        ),
        ([call]) => `${name}: ${call}`,
      );
    });
  assert.deepEqual(calls, ["lib/server/plan-document.ts: clone("]);
  assert.match(
    forkPlanDocument.toString(),
    /replayHistory[\s\S]*Automerge\.clone\(/,
  );
});

test("the turn-taking fixture is the history that makes fork_at panic", () => {
  const saved = new Uint8Array(readFileSync(turnTakingFixture));
  assert.deepEqual(saved, Automerge.save(turnTakingHistory()));
  const document = Automerge.load<PlanDocument>(saved);
  assert.equal(forkAtPanics(document, Automerge.getHeads(document)), true);
  // In a process of its own: a panic damages the WebAssembly instance. If this
  // fails after an Automerge update, fork_at may be repaired.
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import * as Automerge from "@automerge/automerge";
       import { readFileSync } from "node:fs";
       const document = Automerge.load(new Uint8Array(readFileSync("${turnTakingFixture}")));
       const view = Automerge.view(document, Automerge.getHeads(document));
       try { Automerge.clone(view); console.log("no panic"); }
       catch (error) { console.log(error instanceof WebAssembly.RuntimeError); }`,
    ],
    { encoding: "utf8" },
  );
  assert.equal(child.stdout.trim(), "true", child.stderr);
});
