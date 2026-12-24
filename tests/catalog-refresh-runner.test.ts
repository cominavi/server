import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { authenticateCatalogPublisherRequest } from "../src/lib/server/catalog-publisher-auth";
import { CatalogPublishFreezeError } from "../tools/catalog-publish-freeze";
import {
  parseCatalogPublisherArguments,
  publishCatalog,
  publisherIdempotencyKey,
  validatePublisherBaseURL,
} from "../tools/publish-catalog";
import {
  assertCatalogBuilderRuntime,
  parseCatalogImportArguments,
} from "../tools/catalog-import";
import {
  createCatalogImageFixture,
  createCatalogMainFixture,
} from "./catalog-source-fixture";
import {
  decompressGzipArchive,
  downloadPrivateSource,
  acquireCatalogRefreshRunLock,
  catalogRefreshExitStatus,
  parseCatalogRefreshArguments,
  renewRefresh,
  runCatalogRefresh,
  verifyArchiveMD5Pair,
  type CatalogRefreshRunEvent,
} from "../tools/run-catalog-refresh";

test("publisher commands require HTTPS and never send authority to arbitrary HTTP", () => {
  assert.equal(
    validatePublisherBaseURL("https://catalog.example").protocol,
    "https:",
  );
  assert.equal(
    validatePublisherBaseURL("http://127.0.0.1:8787").protocol,
    "http:",
  );
  assert.throws(() => validatePublisherBaseURL("http://catalog.example"));
  assert.throws(() =>
    validatePublisherBaseURL("https://user:secret@catalog.example"),
  );
});

test("the server accepts the longest scheduled upload key", async () => {
  const secret = "s".repeat(64);
  const idempotencyKey = publisherIdempotencyKey(
    {
      claimID: randomUUID(),
      leaseID: randomUUID(),
      sourceMD5Hint: `${"a".repeat(32)}:${"b".repeat(32)}`,
    },
    `upload:create:source-image:${randomUUID()}`,
  );
  const body = "{}";
  const timestamp = String(Math.floor(Date.now() / 1_000));
  const digest = createHash("sha256").update(body).digest("hex");
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}\n${idempotencyKey}\nPOST\n/upload\n${digest}`)
    .digest("hex");
  const authenticated = await authenticateCatalogPublisherRequest(
    new Request("https://catalog.example/upload", {
      method: "POST",
      headers: {
        "Idempotency-Key": idempotencyKey,
        "X-ComiNavi-Timestamp": timestamp,
        "X-ComiNavi-Signature": `v1=${signature}`,
      },
      body,
    }),
    { manual: "m".repeat(64), scheduled: secret },
  );
  assert.equal(authenticated.signerScope, "scheduled");
});

test("scheduled upload keys differ by lease and by source", () => {
  const authority = {
    claimID: randomUUID(),
    leaseID: randomUUID(),
    sourceMD5Hint: `${"a".repeat(32)}:${"b".repeat(32)}`,
  };
  const key = publisherIdempotencyKey(authority, "publish");
  assert.notEqual(
    key,
    publisherIdempotencyKey({ ...authority, leaseID: randomUUID() }, "publish"),
  );
  assert.notEqual(
    key,
    publisherIdempotencyKey(
      {
        ...authority,
        sourceMD5Hint: `${"a".repeat(32)}:${"c".repeat(32)}`,
      },
      "publish",
    ),
  );
});

test("manual SQLite tools reject ambiguous provider archive MD5 flags", () => {
  assert.throws(() =>
    parseCatalogImportArguments([
      "--main",
      "main.sqlite",
      "--image",
      "image.sqlite",
      "--source-md5-hint",
      `${"a".repeat(32)}:${"b".repeat(32)}`,
    ]),
  );
  assert.throws(() =>
    parseCatalogPublisherArguments([
      "--base-url",
      "https://catalog.example",
      "--claim-id",
      "11111111-1111-4111-8111-111111111111",
      "--main",
      "main.sqlite",
      "--image",
      "image.sqlite",
      "--output",
      "derived.sqlite",
      "--state",
      "state.json",
      "--source-md5-hint",
      `${"a".repeat(32)}:${"b".repeat(32)}`,
    ]),
  );
});

test("catalog builder refuses a SQLite runtime outside the pinned Node release", () => {
  assert.doesNotThrow(() => assertCatalogBuilderRuntime("26.3.0"));
  assert.throws(
    () => assertCatalogBuilderRuntime("26.4.0"),
    /Node\.js 26\.3\.0/,
  );
});

test("source downloads resume an exact prefix with Range and a reminted URL", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cominavi-download-test-"));
  try {
    const path = join(directory, "source.sqlite.gz");
    writeFileSync(path, "hello ", { mode: 0o600 });
    writeFileSync(
      `${path}.download.json`,
      JSON.stringify({ validator: '"v1"', totalBytes: 11, complete: false }),
      { mode: 0o600 },
    );
    let minted = 0;
    let fetched = 0;
    await downloadPrivateSource(
      async () => {
        minted += 1;
        return `https://downloads.example/fresh-${minted}`;
      },
      path,
      async (_input, init) => {
        fetched += 1;
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("Range"), "bytes=6-");
        assert.equal(headers.get("If-Range"), '"v1"');
        return new Response("world", {
          status: 206,
          headers: {
            "Content-Range": "bytes 6-10/11",
            "Content-Length": "5",
            ETag: '"v1"',
          },
        });
      },
    );
    assert.equal(readFileSync(path, "utf8"), "hello world");
    assert.equal(minted, 1);
    await downloadPrivateSource(
      async () => {
        throw new Error("a completed restart must not remint or redownload");
      },
      path,
      async () => {
        fetched += 1;
        throw new Error("unexpected fetch");
      },
    );
    assert.equal(fetched, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("provider MD5 covers gzip archives before bounded SQLite decompression", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cominavi-gzip-test-"));
  try {
    const mainBytes = new TextEncoder().encode("SQLite format 3\0main fixture");
    const imageBytes = new TextEncoder().encode(
      "SQLite format 3\0image fixture",
    );
    const mainArchive = Uint8Array.from(gzipSync(mainBytes));
    const imageArchive = Uint8Array.from(gzipSync(imageBytes));
    const mainArchivePath = join(directory, "main.sqlite.gz");
    const imageArchivePath = join(directory, "image.sqlite.gz");
    writeFileSync(mainArchivePath, mainArchive);
    writeFileSync(imageArchivePath, imageArchive);
    const md5 = (bytes: Uint8Array<ArrayBuffer>) =>
      createHash("md5").update(bytes).digest("hex");
    await verifyArchiveMD5Pair(
      mainArchivePath,
      imageArchivePath,
      `${md5(mainArchive)}:${md5(imageArchive)}`,
    );
    await assert.rejects(
      verifyArchiveMD5Pair(
        mainArchivePath,
        imageArchivePath,
        `${"0".repeat(32)}:${md5(imageArchive)}`,
      ),
    );
    const mainPath = join(directory, "main.sqlite");
    const imagePath = join(directory, "image.sqlite");
    await decompressGzipArchive(mainArchivePath, mainPath);
    await decompressGzipArchive(imageArchivePath, imagePath);
    assert.deepEqual(Uint8Array.from(readFileSync(mainPath)), mainBytes);
    assert.deepEqual(Uint8Array.from(readFileSync(imagePath)), imageBytes);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("lease renewal persists and exactly retries one command after response loss", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cominavi-renew-test-"));
  try {
    const activePath = join(directory, "active-refresh.json");
    const active = {
      leaseID: "11111111-1111-4111-8111-111111111111",
      phase: "working" as const,
      jobID: "22222222-2222-4222-8222-222222222222",
    };
    writeFileSync(activePath, JSON.stringify(active), { mode: 0o600 });
    const requests: Array<{ key: string | null; body: string }> = [];
    await renewRefresh(
      "http://127.0.0.1:8787",
      "s".repeat(32),
      active,
      activePath,
      `${"a".repeat(32)}:${"b".repeat(32)}`,
      async (_input, init) => {
        requests.push({
          key: new Headers(init?.headers).get("Idempotency-Key"),
          body: String(init?.body),
        });
        const persisted = JSON.parse(readFileSync(activePath, "utf8")) as {
          pendingRenewalID?: string;
        };
        assert.match(
          persisted.pendingRenewalID ?? "",
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        );
        if (requests.length === 1) throw new Error("response lost");
        return Response.json({ accepted: true, leaseExpiresAt: 9_999 });
      },
    );
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1], requests[0]);
    assert.equal(
      "pendingRenewalID" in
        (JSON.parse(readFileSync(activePath, "utf8")) as object),
      false,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a database of another Comiket stops the job before any publication request", async () => {
  const run = await runRefreshWithSourceComiket({ job: 108, database: 109 });
  assert.equal(run.error, null);
  const retired = run.events.find((event) => "retired" in event);
  assert.ok(retired && "message" in retired);
  assert.equal(retired.jobID, mismatchJobID);
  assert.equal(retired.comiketNo, 108);
  assert.match(
    retired.message,
    /Comiket 108.*contains Comiket 109.*Nothing was uploaded/,
  );
  assert.deepEqual(
    run.paths.filter(
      (path) => path !== "/api/v2/internal/catalog-refresh-jobs",
    ),
    [],
  );
  assert.deepEqual(run.releaseErrorCodes, ["source_comiket_mismatch"]);
  // Only the directory of this job goes; another job can still resume.
  assert.deepEqual(run.jobDirectoriesAfterRun, [otherJobID]);
});

test("the job behind a job of another Comiket starts in the same run", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 108,
    database: 109,
    nextJob: 109,
  });
  // The fixture holds only ComiketInfoWC, so the importer refuses the second
  // job. That refusal proves that the second job passed the Comiket check.
  assert.match(String(run.error), /main catalog/);
  assert.deepEqual(run.releaseErrorCodes, [
    "source_comiket_mismatch",
    "trusted_runner_failed",
    "trusted_runner_failed",
  ]);
  assert.deepEqual(run.leasedJobIDs.slice(0, 2), [mismatchJobID, nextJobID]);
  assert.equal(new Set(run.leaseIDs.slice(0, 2)).size, 2);
  assert.deepEqual(
    run.events
      .filter((event) => "retired" in event)
      .map((event) => event.retired),
    ["source_comiket_mismatch"],
  );
});

test("a mismatched job keeps its files until a replayed release is acknowledged", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 108,
    database: 109,
    firstReleaseIsLost: true,
  });
  assert.match(
    String(run.error),
    /Comiket 108.*contains Comiket 109.*Nothing was uploaded/,
  );
  assert.deepEqual(run.releaseErrorCodes, [
    "source_comiket_mismatch",
    "source_comiket_mismatch",
  ]);
  assert.deepEqual(run.jobDirectoriesAfterRun, [mismatchJobID, otherJobID]);
  assert.deepEqual(run.jobDirectoriesAfterNextRun, [otherJobID]);
  // The run that gets the release through says that it failed a job, so it
  // does not look like a run with no work.
  const [recovered, ...rest] = run.eventsOfNextRun;
  assert.ok(recovered && "message" in recovered);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.jobID, mismatchJobID);
  assert.equal(recovered.comiketNo, 108);
  assert.match(recovered.message, /Comiket 108.*contains Comiket 109/);
  assert.deepEqual(rest, [{ processed: false }]);
  assert.equal(catalogRefreshExitStatus(run.eventsOfNextRun), 3);
});

test("a job whose Comiket number is not a number stops before the comparison", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    jobComiketNoIsText: true,
    nextRunTakesTheSameJob: true,
  });
  assert.match(String(run.error), /Invalid refresh job Comiket number/);
  // No release: a mismatch release would fail a correct job for good.
  assert.deepEqual(run.releases, []);
  assert.equal(run.downloadsInFirstRun, 0);
});

test("an unusable Comiket number is an ordinary failure, not a mismatch", async () => {
  const run = await runRefreshWithSourceComiket({ job: 108, database: null });
  assert.match(String(run.error), /comiketNo/);
  assert.deepEqual(run.releaseErrorCodes, [
    "trusted_runner_failed",
    "trusted_runner_failed",
  ]);
  assert.deepEqual(run.jobDirectoriesAfterNextRun, [mismatchJobID, otherJobID]);
});

test("a database of the job's Comiket passes the Comiket check", async () => {
  // The fixture holds only ComiketInfoWC, so the importer refuses it later.
  const run = await runRefreshWithSourceComiket({ job: 109, database: 109 });
  assert.match(String(run.error), /main catalog/);
  assert.equal(run.releaseErrorCodes[0], "trusted_runner_failed");
});

test("a job whose source changed before the download does not stop the run", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 108,
    database: 109,
    sourceChangedAtFirstLease: true,
    nextJob: 109,
  });
  assert.match(String(run.error), /main catalog/);
  // The service failed the first job itself, so the runner releases nothing
  // for it and takes the next job with a new lease.
  assert.deepEqual(run.leasedJobIDs.slice(0, 1), [nextJobID]);
  assert.equal(new Set(run.leaseIDs.slice(0, 2)).size, 2);
  assert.deepEqual(run.events[0], {
    processed: false,
    retired: "source_changed_before_download",
  });
  assert.equal(
    run.releaseErrorCodes.includes("source_comiket_mismatch"),
    false,
  );
});

test("a run stops when the service offers only jobs that cannot succeed", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 108,
    database: 109,
    sourceChangesAtEveryLease: true,
  });
  assert.match(String(run.error), /5 jobs that cannot succeed/);
  assert.equal(run.leaseIDsOfFirstRun.length, 5);
  assert.equal(new Set(run.leaseIDsOfFirstRun).size, 5);
});

test("a download-only run publishes nothing and puts the job back", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    downloadOnly: true,
  });
  assert.equal(run.error, null);
  assert.deepEqual(
    run.paths.filter(
      (path) => path !== "/api/v2/internal/catalog-refresh-jobs",
    ),
    [],
  );
  assert.deepEqual(run.releaseErrorCodes, ["download_only"]);
  assert.equal(run.events.length, 1);
  const downloaded = run.events[0]!;
  assert.ok("downloaded" in downloaded);
  assert.equal(downloaded.jobID, mismatchJobID);
  assert.equal(downloaded.comiketNo, 109);
  assert.equal(downloaded.sourceUpdatedAt, "2026-12-15T00:00:00.000Z");
  assert.equal(run.comiketNoInDownloadedMain, 109);
  // The files stay for the run that publishes; the lease state does not.
  assert.deepEqual(run.jobDirectoriesAfterRun, [mismatchJobID, otherJobID]);
  assert.equal(run.activeStateExistsAfterRun, false);
  // The job left the queue another way, so the next run found no job. The
  // files of the download-only run go; the directory of another job stays.
  assert.deepEqual(run.jobDirectoriesAfterNextRun, [otherJobID]);
});

test("the files of a download-only run go when the next run takes another job", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    downloadOnly: true,
    nextRunTakesAnotherJob: true,
  });
  assert.equal(run.error, null);
  assert.deepEqual(run.jobDirectoriesAfterRun, [mismatchJobID, otherJobID]);
  // The other job fails in the importer and keeps its own files for a retry.
  assert.match(String(run.nextRunError), /main catalog/);
  assert.deepEqual(run.jobDirectoriesAfterNextRun, [nextJobID, otherJobID]);
});

test("a run publishes the verified archives, not files that changed after a download-only run", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    downloadOnly: true,
    nextRunTakesTheSameJob: true,
    changeDownloadedMainBeforeNextRun: true,
  });
  assert.match(String(run.nextRunError), /main catalog/);
  assert.equal(run.downloadsInNextRun, 0);
  assert.equal(run.mainAfterNextRunIsTheArchive, true);
});

test("a write-ahead log that an editor left is not applied to the files of the next run", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    downloadOnly: true,
    nextRunTakesTheSameJob: true,
    leaveAWriteAheadLogBeforeNextRun: true,
  });
  assert.match(String(run.nextRunError), /main catalog/);
  // The bytes of the file alone do not prove it: SQLite reads the log too.
  assert.equal(run.mainAfterNextRunIsTheArchive, true);
  assert.equal(run.writeAheadLogExistsAfterNextRun, false);
  assert.equal(run.comiketNameInMainAfterNextRun, "Fixture");
});

test("the run after a download-only run does not download the files again", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    downloadOnly: true,
    nextRunTakesTheSameJob: true,
  });
  assert.equal(run.error, null);
  assert.equal(run.downloadsInFirstRun, 2);
  assert.equal(run.downloadsInNextRun, 0);
  // The next run is an ordinary one: it goes on to the importer.
  assert.match(String(run.nextRunError), /main catalog/);
  assert.equal(new Set(run.leaseIDs).size, 2);
});

test("a download-only run retires a job of another Comiket and then downloads", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 108,
    database: 109,
    nextJob: 109,
    downloadOnly: true,
  });
  assert.equal(run.error, null);
  assert.deepEqual(run.releaseErrorCodes, [
    "source_comiket_mismatch",
    "download_only",
  ]);
  assert.deepEqual(
    run.paths.filter(
      (path) => path !== "/api/v2/internal/catalog-refresh-jobs",
    ),
    [],
  );
  assert.deepEqual(run.jobDirectoriesAfterRun, [nextJobID, otherJobID]);
});

test("a download-only run whose release is lost repeats the release and publishes nothing", async () => {
  for (const lost of ["request", "response"] as const) {
    const run = await runRefreshWithSourceComiket({
      job: 109,
      database: 109,
      downloadOnly: true,
      ...(lost === "request"
        ? { firstReleaseIsLost: true }
        : { firstReleaseResponseIsLost: true }),
    });
    assert.match(String(run.error), /response lost/, lost);
    // The lease state stays, so the next run repeats the same release first.
    assert.equal(run.activeStateExistsAfterRun, true, lost);
    assert.deepEqual(
      run.releases,
      [
        {
          jobID: mismatchJobID,
          leaseID: run.leaseIDs[0],
          errorCode: "download_only",
        },
        {
          jobID: mismatchJobID,
          leaseID: run.leaseIDs[0],
          errorCode: "download_only",
        },
      ],
      lost,
    );
    assert.deepEqual(
      run.paths.filter(
        (path) => path !== "/api/v2/internal/catalog-refresh-jobs",
      ),
      [],
      lost,
    );
    assert.deepEqual(run.jobDirectoriesAfterNextRun, [otherJobID], lost);
  }
});

test("the run after a lost download-only release uses a second attempt of the job", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    downloadOnly: true,
    firstReleaseIsLost: true,
    nextRunTakesTheSameJob: true,
  });
  assert.match(String(run.error), /response lost/);
  // The next run is an ordinary one: it goes on to the importer.
  assert.match(String(run.nextRunError), /main catalog/);
  assert.equal(run.attemptsOfFirstJob, 2);
  assert.equal(run.downloadsInNextRun, 0);
  assert.equal(new Set(run.leaseIDs).size, 2);
});

test("the fifth attempt of a job ends it, and the next run removes its files", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    downloadOnly: true,
    attemptsBeforeTheRun: 4,
    nextRunTakesTheSameJob: true,
  });
  assert.equal(run.error, null);
  assert.equal(run.attemptsOfFirstJob, 5);
  assert.deepEqual(run.jobDirectoriesAfterRun, [mismatchJobID, otherJobID]);
  // The service failed the job at its release, so the next lease has no job.
  assert.equal(run.nextRunError, null);
  assert.deepEqual(run.jobDirectoriesAfterNextRun, [otherJobID]);
});

test("a source change during the downloads retires the job without a release", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    sourceChangesDuringTheDownloads: true,
  });
  assert.equal(run.error, null);
  assert.deepEqual(run.releases, []);
  assert.deepEqual(run.events, [
    { processed: false, retired: "source_changed_before_download" },
    { processed: false },
  ]);
  assert.deepEqual(run.jobDirectoriesAfterRun, [otherJobID]);
  assert.equal(run.activeStateExistsAfterRun, false);
});

test("a resumed lease whose source changed removes the files of its job only", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    sourceChangedAtFirstLease: true,
    resumeAWorkingLease: true,
  });
  assert.equal(run.error, null);
  assert.deepEqual(run.releases, []);
  assert.deepEqual(run.events, [
    { processed: false, retired: "source_changed_before_download" },
    { processed: false },
  ]);
  assert.deepEqual(run.jobDirectoriesAfterRun, [otherJobID]);
});

test("the exit status tells a run that only failed a job from a run with no work", () => {
  const retired: CatalogRefreshRunEvent = {
    processed: false,
    retired: "source_comiket_mismatch",
    jobID: mismatchJobID,
    comiketNo: 108,
    message: "",
  };
  const downloaded: CatalogRefreshRunEvent = {
    processed: false,
    downloaded: true,
    jobID: nextJobID,
    comiketNo: 109,
    sourceMD5Hint: "",
    sourceUpdatedAt: null,
    mainPath: "",
    imagePath: "",
  };
  assert.equal(catalogRefreshExitStatus([{ processed: false }]), 0);
  assert.equal(catalogRefreshExitStatus([retired, { processed: false }]), 3);
  assert.equal(catalogRefreshExitStatus([retired, downloaded]), 0);
  assert.equal(
    catalogRefreshExitStatus([
      retired,
      { processed: true, versionID: "c109-v1-x" },
    ]),
    0,
  );
  assert.equal(
    catalogRefreshExitStatus([
      { processed: false, retired: "source_changed_before_download" },
      { processed: false },
    ]),
    0,
  );
});

test("the refresh command line accepts only --download-only as a flag", () => {
  assert.deepEqual(
    parseCatalogRefreshArguments(["https://api.example", "/work"]),
    {
      baseURL: "https://api.example",
      workRoot: "/work",
      downloadOnly: false,
      ignorePublishFreeze: false,
    },
  );
  assert.deepEqual(
    parseCatalogRefreshArguments([
      "https://api.example",
      "/work",
      "--ignore-publish-freeze",
    ]),
    {
      baseURL: "https://api.example",
      workRoot: "/work",
      downloadOnly: false,
      ignorePublishFreeze: true,
    },
  );
  for (const values of [
    ["https://api.example", "/work", "--download-only"],
    ["--download-only", "https://api.example", "/work"],
    ["--", "https://api.example", "/work", "--download-only"],
    ["--download-only", "--", "https://api.example", "/work"],
  ]) {
    assert.equal(parseCatalogRefreshArguments(values).downloadOnly, true);
  }
  // A wrong flag must not become a run that publishes.
  for (const values of [
    ["https://api.example", "/work", "--download_only"],
    ["https://api.example", "/work", "-download-only"],
    ["https://api.example", "/work", "--dry-run"],
    ["https://api.example", "/work", "download-only"],
    ["https://api.example"],
    [],
  ]) {
    assert.throws(() => parseCatalogRefreshArguments(values), /Usage/);
  }
});

// Inside the checked-in freeze for Comiket 109.
const duringComiket109 = () => new Date("2026-12-29T10:30:00+09:00");

test("a run inside a publish freeze takes no job and sends nothing", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    now: duringComiket109,
  });
  assert.ok(run.error instanceof CatalogPublishFreezeError);
  assert.match(String(run.error), /frozen for Comiket 109/);
  assert.deepEqual(run.pathsOfFirstRun, []);
  assert.deepEqual(run.leaseIDsOfFirstRun, []);
  assert.equal(run.downloadsInFirstRun, 0);
});

test("the operator can choose to run inside a publish freeze", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    now: duringComiket109,
    ignorePublishFreeze: true,
  });
  // The run got as far as the importer, which refuses the small fixture.
  assert.match(String(run.error), /main catalog/);
  assert.equal(run.leaseIDsOfFirstRun.length, 1);
});

test("a download-only run is allowed inside a publish freeze", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    now: duringComiket109,
    downloadOnly: true,
  });
  assert.equal(run.error, null);
  assert.deepEqual(run.releaseErrorCodes, ["download_only"]);
  assert.deepEqual(
    run.paths.filter(
      (path) => path !== "/api/v2/internal/catalog-refresh-jobs",
    ),
    [],
  );
});

test("a release that an earlier run owes is sent inside a publish freeze", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 108,
    database: 109,
    firstReleaseIsLost: true,
    nextRunNow: duringComiket109,
  });
  // The second run repeats the release, removes the files, and only then
  // meets the freeze, before it takes another job.
  assert.ok(run.nextRunError instanceof CatalogPublishFreezeError);
  assert.deepEqual(run.releaseErrorCodes, [
    "source_comiket_mismatch",
    "source_comiket_mismatch",
  ]);
  assert.deepEqual(run.jobDirectoriesAfterNextRun, [otherJobID]);
  assert.equal(run.leaseIDs.length, 1);
});

test("a completion that an earlier run owes is sent inside a publish freeze", async () => {
  const run = await runRefreshWithSourceComiket({
    job: 109,
    database: 109,
    now: duringComiket109,
    resumeACompletingState: true,
  });
  // The version is active already; only the job row waits for its end.
  assert.equal(run.error, null);
  assert.deepEqual(run.completions, [
    { jobID: mismatchJobID, versionID: "c109-v1-fixture" },
  ]);
  assert.deepEqual(run.events, [
    { processed: true, versionID: "c109-v1-fixture", replayed: true },
  ]);
  assert.deepEqual(run.leaseIDsOfFirstRun, []);
});

test("a freeze that starts during a publication holds back the activation only", async () => {
  for (const freezeStarts of [true, false]) {
    const directory = mkdtempSync(join(tmpdir(), "cominavi-freeze-test-"));
    const originalFetch = globalThis.fetch;
    const originalSecret = process.env.COMINAVI_CATALOG_PUBLISH_SECRET;
    process.env.COMINAVI_CATALOG_PUBLISH_SECRET = "m".repeat(32);
    const actions: string[] = [];
    globalThis.fetch = async (input, init) => {
      const { action } = JSON.parse(
        new TextDecoder().decode(init?.body as ArrayBuffer),
      ) as { action: string };
      const upload = new URL(String(input)).pathname.endsWith("/multipart");
      actions.push(upload ? `upload:${action}` : action);
      if (action === "status") return Response.json({ state: "absent" });
      if (action === "claim") return Response.json({ claimed: true });
      if (upload) {
        return Response.json({ alreadyComplete: true, uploadID: null });
      }
      return Response.json({});
    };
    // The first reading of the clock is the check before the first request.
    let readings = 0;
    const now = () => {
      readings += 1;
      return new Date(
        freezeStarts && readings > 1
          ? "2026-12-28T18:00:00+09:00"
          : "2026-12-28T17:59:59+09:00",
      );
    };
    try {
      const mainPath = join(directory, "main.sqlite");
      const imagePath = join(directory, "image.sqlite");
      createCatalogMainFixture(mainPath);
      createCatalogImageFixture(imagePath);
      const error = await publishCatalog({
        baseURL: "http://127.0.0.1:8787",
        claimID: randomUUID(),
        mainPath,
        imagePath,
        outputPath: join(directory, "derived.sqlite"),
        statePath: join(directory, "state.json"),
        now,
      }).then(
        () => null,
        (reason: unknown) => reason,
      );
      assert.equal(readings, 2);
      // Everything before the activation was sent in both cases.
      assert.equal(actions.includes("stage"), true);
      assert.equal(actions.includes("ingest"), true);
      if (freezeStarts) {
        assert.ok(error instanceof CatalogPublishFreezeError);
        assert.match(String(error), /no version became active/);
        assert.equal(actions.includes("publish"), false);
      } else {
        assert.equal(error, null);
        assert.equal(actions.at(-1), "publish");
      }
    } finally {
      globalThis.fetch = originalFetch;
      if (originalSecret === undefined) {
        delete process.env.COMINAVI_CATALOG_PUBLISH_SECRET;
      } else {
        process.env.COMINAVI_CATALOG_PUBLISH_SECRET = originalSecret;
      }
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("a manual publication inside a publish freeze sends nothing", async () => {
  const originalFetch = globalThis.fetch;
  const originalSecret = process.env.COMINAVI_CATALOG_PUBLISH_SECRET;
  process.env.COMINAVI_CATALOG_PUBLISH_SECRET = "m".repeat(32);
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    return Response.json({});
  };
  try {
    await assert.rejects(
      publishCatalog({
        baseURL: "http://127.0.0.1:8787",
        claimID: randomUUID(),
        // The freeze stops the command before it opens a file.
        mainPath: "/nonexistent/main.sqlite",
        imagePath: "/nonexistent/image.sqlite",
        outputPath: "/nonexistent/derived.sqlite",
        statePath: "/nonexistent/state.json",
        now: duringComiket109,
      }),
      CatalogPublishFreezeError,
    );
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSecret === undefined) {
      delete process.env.COMINAVI_CATALOG_PUBLISH_SECRET;
    } else {
      process.env.COMINAVI_CATALOG_PUBLISH_SECRET = originalSecret;
    }
  }
});

test("the manual publisher reads the freeze choice as an argument with no value", () => {
  const required = [
    "--base-url",
    "https://catalog.example",
    "--claim-id",
    "11111111-1111-4111-8111-111111111111",
    "--main",
    "main.sqlite",
    "--image",
    "image.sqlite",
    "--output",
    "derived.sqlite",
    "--state",
    "state.json",
  ];
  assert.equal(
    "ignorePublishFreeze" in parseCatalogPublisherArguments(required),
    false,
  );
  for (const args of [
    ["--ignore-publish-freeze", ...required],
    [...required.slice(0, 4), "--ignore-publish-freeze", ...required.slice(4)],
    [...required, "--ignore-publish-freeze"],
  ]) {
    const options = parseCatalogPublisherArguments(args);
    assert.equal(options.ignorePublishFreeze, true);
    assert.equal(options.statePath, "state.json");
  }
});

test("OS advisory locking admits one runner and never wedges on stale file bytes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cominavi-run-lock-test-"));
  try {
    const first = await acquireCatalogRefreshRunLock(directory);
    await assert.rejects(
      acquireCatalogRefreshRunLock(directory),
      /Another catalog refresh runner/,
    );
    await first.release();
    const second = await acquireCatalogRefreshRunLock(directory);
    await second.release();
    writeFileSync(
      join(directory, ".catalog-refresh.lock"),
      "stale-or-truncated-owner-bytes",
      { mode: 0o600 },
    );
    const stale = await acquireCatalogRefreshRunLock(directory);
    await stale.release();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function acquireWhenReleased(directory: string) {
  const deadline = performance.now() + 5_000;
  for (;;) {
    try {
      return await acquireCatalogRefreshRunLock(directory);
    } catch (error) {
      const held =
        error instanceof Error &&
        error.message.startsWith("Another catalog refresh runner");
      if (!held || performance.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

test("an unexpected advisory-lock helper exit is fatal to the owning runner", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cominavi-run-lock-loss-test-"));
  try {
    // Await the loss callback itself rather than polling for a fixed 500ms:
    // the helper's exit event can arrive later than that on a loaded machine.
    // The runner's --test-timeout still fails this test if it never fires.
    let reportLoss!: (error: Error) => void;
    const lost = new Promise<Error>((resolve) => {
      reportLoss = resolve;
    });
    const first = await acquireCatalogRefreshRunLock(directory, reportLoss);
    process.kill(first.helperPID, "SIGKILL");
    assert.match((await lost).message, /exited unexpectedly/);
    // helperPID is the flock/lockf wrapper. The Node helper that holds the
    // lock is its child: it exits only when it sees stdin end, which happens
    // after Node notices the wrapper's exit. On Linux the lock is still held
    // right after the loss callback in almost every run, so wait until the
    // orphaned helper has released it instead of racing it.
    const successor = await acquireWhenReleased(directory);
    await successor.release();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const mismatchJobID = "22222222-2222-4222-8222-222222222222";
const nextJobID = "33333333-3333-4333-8333-333333333333";
const otherJobID = "77777777-7777-4777-8777-777777777777";

// Runs the whole runner against a fake backend and fake provider downloads,
// then runs it once more. The fake backend keeps a queue: a job leaves it
// when the service would fail it for good, and stays after another release.
async function runRefreshWithSourceComiket(comiket: {
  job: number;
  database: number | null;
  /** A second job, for this Comiket, whose database is the same fixture. */
  nextJob?: number;
  /** The service does not receive the first release. */
  firstReleaseIsLost?: boolean;
  /** The service applies the first release; the runner gets no answer. */
  firstReleaseResponseIsLost?: boolean;
  /** Attempts that the first job has used before the run. */
  attemptsBeforeTheRun?: number;
  /** The first replay of a lease finds new provider files. */
  sourceChangesDuringTheDownloads?: boolean;
  /** The run starts from the saved state of a lease that has the first job. */
  resumeAWorkingLease?: boolean;
  /** The run starts from the saved state of a version that is published. */
  resumeACompletingState?: boolean;
  /** The service sends the Comiket number of the job as text. */
  jobComiketNoIsText?: boolean;
  /** An editor in WAL mode changed the main file and left its log. */
  leaveAWriteAheadLogBeforeNextRun?: boolean;
  sourceChangedAtFirstLease?: boolean;
  sourceChangesAtEveryLease?: boolean;
  downloadOnly?: boolean;
  nextRunTakesTheSameJob?: boolean;
  /** The first job leaves the queue and a second one waits. */
  nextRunTakesAnotherJob?: boolean;
  changeDownloadedMainBeforeNextRun?: boolean;
  now?: () => Date;
  nextRunNow?: () => Date;
  ignorePublishFreeze?: boolean;
}): Promise<{
  error: unknown;
  nextRunError: unknown;
  events: CatalogRefreshRunEvent[];
  eventsOfNextRun: CatalogRefreshRunEvent[];
  writeAheadLogExistsAfterNextRun: boolean;
  comiketNameInMainAfterNextRun: string | null;
  paths: string[];
  pathsOfFirstRun: string[];
  releaseErrorCodes: string[];
  releases: Array<{ jobID: string; leaseID: string; errorCode: string }>;
  completions: Array<{ jobID: string; versionID: string }>;
  attemptsOfFirstJob: number;
  leaseIDs: string[];
  leaseIDsOfFirstRun: string[];
  leasedJobIDs: string[];
  downloadsInFirstRun: number;
  downloadsInNextRun: number;
  comiketNoInDownloadedMain: number | null;
  mainAfterNextRunIsTheArchive: boolean;
  activeStateExistsAfterRun: boolean;
  jobDirectoriesAfterRun: string[];
  jobDirectoriesAfterNextRun: string[];
}> {
  const directory = mkdtempSync(join(tmpdir(), "cominavi-comiket-test-"));
  const sourcePath = join(directory, "fixture.sqlite");
  const source = new DatabaseSync(sourcePath);
  source.exec(`CREATE TABLE ComiketInfoWC (comiketNo INTEGER, comiketName TEXT);
    INSERT INTO ComiketInfoWC VALUES (${comiket.database}, 'Fixture');`);
  source.close();
  const archive = Uint8Array.from(gzipSync(readFileSync(sourcePath)));
  const md5 = createHash("md5").update(archive).digest("hex");
  const fixtureJob = (id: string, comiketNo: number) => ({
    id,
    comiketNo: comiket.jobComiketNoIsText
      ? (String(comiketNo) as unknown as number)
      : comiketNo,
    sourceMD5Hint: `${md5}:${md5}`,
    sourceMainURL: "https://downloads.example/main.sqlite.gz",
    sourceImageURL: "https://downloads.example/image.sqlite.gz",
    sourceUpdatedAt: Date.parse("2026-12-15T00:00:00Z") / 1_000,
  });
  const queue = [
    fixtureJob(mismatchJobID, comiket.job),
    ...(comiket.nextJob === undefined
      ? []
      : [fixtureJob(nextJobID, comiket.nextJob)]),
  ];
  // A lease is replayed with the same lease ID during the downloads, and the
  // service answers a replay with the job that the first request leased.
  const jobOfLease = new Map<string, (typeof queue)[number] | null>();
  // As the service does: one lease owns a job from its lease to its release,
  // only that lease can renew or release the job, each lease of a job is one
  // attempt, and a release that is not for another Comiket fails the job at
  // the fifth attempt.
  const leaseOfJob = new Map<string, string>();
  const attempts = new Map<string, number>([
    [mismatchJobID, comiket.attemptsBeforeTheRun ?? 0],
  ]);
  const acknowledgedReleases = new Set<string>();
  const releases: Array<{ jobID: string; leaseID: string; errorCode: string }> =
    [];
  const leasedPairs = new Set<string>();
  const completions: Array<{ jobID: string; versionID: string }> = [];
  const paths: string[] = [];
  const releaseErrorCodes: string[] = [];
  const leaseIDs: string[] = [];
  const leasedJobIDs: string[] = [];
  let downloads = 0;
  let sourceChanges = comiket.sourceChangesAtEveryLease
    ? Number.POSITIVE_INFINITY
    : comiket.sourceChangedAtFirstLease
      ? 1
      : 0;
  let sourceChangesAtReplay = comiket.sourceChangesDuringTheDownloads === true;
  const sourceChanged = () =>
    Response.json(
      {
        error: "catalog_refresh_source_changed",
        message:
          "The provider catalog changed before download; a new job is required.",
      },
      { status: 409 },
    );
  const authorityLost = () =>
    Response.json(
      {
        error: "catalog_refresh_authority_lost",
        message: "The refresh lease is no longer authoritative.",
      },
      { status: 409 },
    );
  const originalFetch = globalThis.fetch;
  const originalSecret = process.env.COMINAVI_CATALOG_SCHEDULED_PUBLISH_SECRET;
  process.env.COMINAVI_CATALOG_SCHEDULED_PUBLISH_SECRET = "s".repeat(32);
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "downloads.example") {
      downloads += 1;
      return new Response(archive);
    }
    paths.push(url.pathname);
    const command = JSON.parse(
      new TextDecoder().decode(init?.body as ArrayBuffer),
    ) as {
      action: string;
      leaseID: string;
      jobID?: string;
      errorCode?: string;
      versionID?: string;
    };
    if (command.action === "lease") {
      if (!jobOfLease.has(command.leaseID)) {
        leaseIDs.push(command.leaseID);
        if (sourceChanges > 0) {
          // The service fails the job and then refuses the lease.
          sourceChanges -= 1;
          if (!comiket.sourceChangesAtEveryLease) queue.shift();
          return sourceChanged();
        }
        const next = queue.find((job) => !leaseOfJob.has(job.id)) ?? null;
        jobOfLease.set(command.leaseID, next);
        if (next) {
          leaseOfJob.set(next.id, command.leaseID);
          attempts.set(next.id, (attempts.get(next.id) ?? 0) + 1);
          leasedPairs.add(`${next.id}:${command.leaseID}`);
          leasedJobIDs.push(next.id);
        }
        return Response.json(next ? { job: next } : {});
      }
      const job = jobOfLease.get(command.leaseID);
      if (!job) return Response.json({});
      if (leaseOfJob.get(job.id) !== command.leaseID) return authorityLost();
      if (sourceChangesAtReplay) {
        sourceChangesAtReplay = false;
        leaseOfJob.delete(job.id);
        queue.splice(queue.indexOf(job), 1);
        return sourceChanged();
      }
      return Response.json({ job });
    }
    if (command.action === "renew") {
      if (leaseOfJob.get(command.jobID ?? "") !== command.leaseID) {
        return authorityLost();
      }
      return Response.json({ accepted: true, leaseExpiresAt: 9_999 });
    }
    if (command.action === "release") {
      const jobID = command.jobID ?? "";
      const errorCode = command.errorCode ?? "";
      releaseErrorCodes.push(errorCode);
      releases.push({ jobID, leaseID: command.leaseID, errorCode });
      const lost = releaseErrorCodes.length === 1;
      if (comiket.firstReleaseIsLost && lost) {
        throw new Error("response lost");
      }
      const receipt = `${jobID}:${command.leaseID}:${errorCode}`;
      if (!acknowledgedReleases.has(receipt)) {
        if (leaseOfJob.get(jobID) !== command.leaseID) return authorityLost();
        leaseOfJob.delete(jobID);
        acknowledgedReleases.add(receipt);
        if (
          errorCode === "source_comiket_mismatch" ||
          (attempts.get(jobID) ?? 0) >= 5
        ) {
          const index = queue.findIndex((job) => job.id === jobID);
          if (index >= 0) queue.splice(index, 1);
        }
      }
      if (comiket.firstReleaseResponseIsLost && lost) {
        throw new Error("response lost");
      }
      return Response.json({ accepted: true });
    }
    if (command.action === "complete") {
      completions.push({
        jobID: command.jobID ?? "",
        versionID: command.versionID ?? "",
      });
      return Response.json({ accepted: true });
    }
    return Response.json({ error: "unexpected_command" }, { status: 400 });
  };
  try {
    const workRoot = join(directory, "work");
    mkdirSync(join(workRoot, otherJobID), { recursive: true });
    if (comiket.resumeACompletingState) {
      writeFileSync(
        join(workRoot, "active-refresh.json"),
        JSON.stringify({
          leaseID: randomUUID(),
          phase: "completing",
          jobID: mismatchJobID,
          versionID: "c109-v1-fixture",
        }),
      );
    }
    if (comiket.resumeAWorkingLease) {
      mkdirSync(join(workRoot, mismatchJobID));
      writeFileSync(join(workRoot, mismatchJobID, "source-main.sqlite.gz"), "");
      writeFileSync(
        join(workRoot, "active-refresh.json"),
        JSON.stringify({
          leaseID: randomUUID(),
          phase: "working",
          jobID: mismatchJobID,
        }),
      );
    }
    const jobDirectories = () =>
      readdirSync(workRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    const events: CatalogRefreshRunEvent[] = [];
    const error = await runCatalogRefresh("http://127.0.0.1:8787", workRoot, {
      downloadOnly: comiket.downloadOnly,
      ignorePublishFreeze: comiket.ignorePublishFreeze,
      // Outside every freeze unless the test sets the clock.
      now: comiket.now ?? (() => new Date("2026-12-24T12:00:00+09:00")),
      report: (event) => events.push(event),
    }).then(
      () => null,
      (reason: unknown) => reason,
    );
    const jobDirectoriesAfterRun = jobDirectories();
    const activeStateExistsAfterRun = readdirSync(workRoot).includes(
      "active-refresh.json",
    );
    const leaseIDsOfFirstRun = [...leaseIDs];
    const pathsOfFirstRun = [...paths];
    const downloadsInFirstRun = downloads;
    let comiketNoInDownloadedMain: number | null = null;
    const downloaded = events.find((event) => "downloaded" in event);
    if (downloaded && "downloaded" in downloaded) {
      const main = new DatabaseSync(downloaded.mainPath, { readOnly: true });
      try {
        comiketNoInDownloadedMain = Number(
          main.prepare("SELECT comiketNo FROM ComiketInfoWC").get()?.comiketNo,
        );
      } finally {
        main.close();
      }
    }
    if (downloaded && "downloaded" in downloaded) {
      if (comiket.changeDownloadedMainBeforeNextRun) {
        const main = new DatabaseSync(downloaded.mainPath);
        main.exec("UPDATE ComiketInfoWC SET comiketName = 'Changed by hand'");
        main.close();
      }
      if (comiket.leaveAWriteAheadLogBeforeNextRun) {
        // An editor that is killed leaves its log. Closing removes the log,
        // so the test keeps a copy and puts it back.
        const walPath = `${downloaded.mainPath}-wal`;
        const main = new DatabaseSync(downloaded.mainPath);
        main.exec(`PRAGMA journal_mode = WAL;
          UPDATE ComiketInfoWC SET comiketName = 'Changed by hand';`);
        const log = readFileSync(walPath);
        main.close();
        assert.ok(log.length > 0);
        writeFileSync(walPath, log);
      }
    }
    if (comiket.nextRunTakesAnotherJob) {
      queue.splice(0, queue.length, fixtureJob(nextJobID, 109));
    } else if (!comiket.nextRunTakesTheSameJob) {
      // The job left the queue another way. Its lease, if one is still open,
      // stays valid for a release that the runner repeats.
      queue.length = 0;
    }
    sourceChanges = 0;
    const eventsOfNextRun: CatalogRefreshRunEvent[] = [];
    const nextRunError = await runCatalogRefresh(
      "http://127.0.0.1:8787",
      workRoot,
      {
        now:
          comiket.nextRunNow ?? (() => new Date("2026-12-24T12:00:00+09:00")),
        report: (event) => eventsOfNextRun.push(event),
      },
    ).then(
      () => null,
      (reason: unknown) => reason,
    );
    if (
      !comiket.nextRunTakesTheSameJob &&
      !comiket.nextRunTakesAnotherJob &&
      !comiket.nextRunNow
    ) {
      assert.equal(nextRunError, null);
    }
    // No request may name a job together with a lease that did not get it.
    for (const release of releases) {
      assert.ok(
        leasedPairs.has(`${release.jobID}:${release.leaseID}`),
        `release of ${release.jobID} with a lease that does not own it`,
      );
    }
    const mainAfterNextRun = join(
      workRoot,
      mismatchJobID,
      "source-main.sqlite",
    );
    const mainAfterNextRunIsTheArchive =
      existsSync(mainAfterNextRun) &&
      readFileSync(mainAfterNextRun).equals(readFileSync(sourcePath));
    const writeAheadLogExistsAfterNextRun = existsSync(
      `${mainAfterNextRun}-wal`,
    );
    let comiketNameInMainAfterNextRun: string | null = null;
    if (existsSync(mainAfterNextRun)) {
      const main = new DatabaseSync(mainAfterNextRun, { readOnly: true });
      try {
        comiketNameInMainAfterNextRun = String(
          main.prepare("SELECT comiketName FROM ComiketInfoWC").get()
            ?.comiketName,
        );
      } finally {
        main.close();
      }
    }
    return {
      error,
      nextRunError,
      events,
      eventsOfNextRun,
      writeAheadLogExistsAfterNextRun,
      comiketNameInMainAfterNextRun,
      paths,
      pathsOfFirstRun,
      releaseErrorCodes,
      releases,
      completions,
      attemptsOfFirstJob: attempts.get(mismatchJobID) ?? 0,
      leaseIDs,
      leaseIDsOfFirstRun,
      leasedJobIDs,
      downloadsInFirstRun,
      downloadsInNextRun: downloads - downloadsInFirstRun,
      comiketNoInDownloadedMain,
      mainAfterNextRunIsTheArchive,
      activeStateExistsAfterRun,
      jobDirectoriesAfterRun,
      jobDirectoriesAfterNextRun: jobDirectories(),
    };
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSecret === undefined) {
      delete process.env.COMINAVI_CATALOG_SCHEDULED_PUBLISH_SECRET;
    } else {
      process.env.COMINAVI_CATALOG_SCHEDULED_PUBLISH_SECRET = originalSecret;
    }
    rmSync(directory, { recursive: true, force: true });
  }
}
