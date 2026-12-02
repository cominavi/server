#!/usr/bin/env node
// Test entrypoint behind `pnpm test`, `pnpm test:ci`, `pnpm test:agent`, and
// `pnpm test:perf`. Plain JavaScript on purpose: it must run, and fail with a
// clear message, on any Node version before tsx or the suite is loaded.
//
//   node tools/run-tests.mjs [--agent] [--perf] [file | name ...] [node --test flags]
//
// - No file arguments: every tests/*.test.ts (or tests/perf/*.test.ts with --perf).
// - A file argument may be a path or a bare name: `favorites` means
//   tests/favorites.test.ts.
// - --agent: concise reporter (failures plus one summary line).
// - --perf: the opt-in wall-clock lane, run serially.
// - Anything else starting with "-" goes to `node --test` unchanged, e.g.
//   --test-name-pattern="refresh", --test-concurrency=1, --test-randomize.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const flagsWithSeparateValues = new Set([
  "--test-name-pattern",
  "--test-skip-pattern",
  "--test-concurrency",
  "--test-timeout",
  "--test-random-seed",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-shard",
]);

checkNodeVersion();

let agent = false;
let perf = false;
const files = [];
const nodeFlags = [];
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const argument = argv[index];
  if (argument === "--") continue;
  if (argument === "--agent") agent = true;
  else if (argument === "--perf") perf = true;
  else if (argument.startsWith("-")) {
    nodeFlags.push(argument);
    if (flagsWithSeparateValues.has(argument) && index + 1 < argv.length)
      nodeFlags.push(argv[++index]);
  } else files.push(resolveTestFile(argument));
}

const testDirectory = perf ? "tests/perf" : "tests";
const selected = files.length > 0 ? files : listTestFiles(testDirectory);
const flags = [...nodeFlags];
if (perf && !hasFlag(flags, "--test-concurrency"))
  flags.push("--test-concurrency=1");
// A hung test should fail with a name, not stall an agent or CI job until the
// job timeout. The slowest default-suite test takes ~20s on a loaded machine.
if (!hasFlag(flags, "--test-timeout")) flags.push("--test-timeout=180000");
if (agent && !hasFlag(flags, "--test-reporter"))
  flags.push(
    "--test-reporter=./tools/test-reporter.mjs",
    "--test-reporter-destination=stdout",
  );

const tsxCLI = createRequire(import.meta.url).resolve("tsx/cli");
const child = spawn(
  process.execPath,
  [tsxCLI, "--test", ...flags, ...selected],
  {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      // tsx 4.19 calls module.register(), which Node 26 deprecates; the warning
      // is repeated by every test-file process and is not actionable here.
      NODE_OPTIONS: [process.env.NODE_OPTIONS, "--disable-warning=DEP0205"]
        .filter(Boolean)
        .join(" "),
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});

function checkNodeVersion() {
  const expected = readFileSync(join(root, ".node-version"), "utf8").trim();
  const actual = process.versions.node;
  if (actual === expected.replace(/^v/, "")) return;
  process.stderr.write(
    [
      `Wrong Node.js version: this repo requires ${expected} (.node-version), but this is ${actual}.`,
      "Tests are not reliable on other versions: e.g. Node 22 fails ~16 tests with",
      '"column index out of range" and "Catalog artifacts require Node.js 26.3.0".',
      "Switch first, for example: `fnm use` or `nvm use` in the repo root.",
      "",
    ].join("\n"),
  );
  process.exit(1);
}

function resolveTestFile(argument) {
  const candidates = [
    argument,
    join("tests", argument),
    join("tests", `${argument}.test.ts`),
    join("tests", "perf", `${argument}.test.ts`),
  ];
  for (const candidate of candidates)
    if (existsSync(join(root, candidate)) && candidate.endsWith(".ts"))
      return relative(root, join(root, candidate));
  process.stderr.write(
    `No test file matches "${argument}". Pass a path such as tests/favorites.test.ts or a bare name such as favorites.\n`,
  );
  process.exit(1);
}

function listTestFiles(directory) {
  return readdirSync(join(root, directory))
    .filter((name) => name.endsWith(".test.ts"))
    .sort()
    .map((name) => join(directory, name));
}

function hasFlag(flags, name) {
  return flags.some((flag) => flag === name || flag.startsWith(`${name}=`));
}
