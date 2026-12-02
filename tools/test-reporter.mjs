// Concise node:test reporter for agent and terminal loops: prints nothing for
// passing tests, one block per failure, and a single summary line at the end.
// Used by `pnpm test:agent`; `pnpm test` and `pnpm test:ci` keep Node's default
// spec reporter.
import { relative, resolve } from "node:path";

const maximumStackLines = 12;
const maximumStderrLines = 30;

/** @param {AsyncIterable<{ type: string; data: any }>} source */
export default async function* conciseReporter(source) {
  /** @type {Map<string, string>} */
  const stderrByFile = new Map();
  for await (const event of source) {
    const { type, data } = event;
    if (type === "test:stderr" && data.file) {
      // Chunks are not line-aligned, and stderr events name the file relative
      // to cwd while failure events use an absolute path.
      const key = resolve(data.file);
      stderrByFile.set(key, (stderrByFile.get(key) ?? "") + data.message);
    } else if (type === "test:fail") {
      const error = data.details?.error;
      // A parent that failed only because a subtest failed adds no information.
      if (error?.failureType === "subtestsFailed") continue;
      const stderr = (stderrByFile.get(resolve(data.file ?? "")) ?? "")
        .split("\n")
        .filter(isUsefulStderr)
        .slice(-maximumStderrLines);
      yield formatFailure(data, error, stderr);
    } else if (type === "test:summary" && data.file === undefined) {
      yield formatSummary(data);
    }
  }
}

function formatFailure(data, error, stderr) {
  const file = data.file
    ? relative(process.cwd(), data.file)
    : "<unknown file>";
  const cause = error?.cause ?? error;
  const lines = [`FAIL ${file} > ${data.name}`];
  const detail =
    typeof cause?.stack === "string"
      ? trimStack(cause.stack)
      : String(cause?.message ?? cause ?? "unknown failure");
  lines.push(indent(detail));
  // A file that crashes outside a test (syntax error, bad import, top-level
  // throw) only reports "test failed"; its stderr has the reason.
  const hasStack = typeof cause?.stack === "string";
  if (!hasStack && stderr.length > 0) {
    lines.push("  stderr:");
    lines.push(indent(stderr.join("\n"), 4));
  }
  return `${lines.join("\n")}\n\n`;
}

function formatSummary(data) {
  const counts = data.counts ?? {};
  const seconds = ((data.duration_ms ?? 0) / 1000).toFixed(1);
  const status = data.success === false || counts.failed ? "FAIL" : "PASS";
  return (
    `${status} tests ${counts.tests ?? 0}, pass ${counts.passed ?? 0}, ` +
    `fail ${counts.failed ?? 0}, cancelled ${counts.cancelled ?? 0}, ` +
    `skipped ${counts.skipped ?? 0}, todo ${counts.todo ?? 0} (${seconds}s)\n`
  );
}

function trimStack(stack) {
  const lines = stack.split("\n");
  const kept = lines.filter(
    (line) => !/\(node:|at node:|node_modules[\\/]/.test(line),
  );
  return kept.slice(0, maximumStackLines).join("\n").trimEnd();
}

function isUsefulStderr(line) {
  if (line.trim() === "") return false;
  // tsx 4.19 on Node 26 warns about module.register() in every child process.
  return !/DEP0205|module\.register\(\)|--trace-deprecation/.test(line);
}

function indent(text, spaces = 2) {
  const pad = " ".repeat(spaces);
  return text
    .split("\n")
    .map((line) => pad + line)
    .join("\n");
}
