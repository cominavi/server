import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";

import { processPushQueueBatch } from "../src/lib/server/push-queue-batch";

interface FakeMessage {
  message: Message<{ deliveryID: number }>;
  acked: () => number;
  retried: () => number;
}

function fakeMessage(deliveryID: number, retryThrows = false): FakeMessage {
  let acked = 0;
  let retried = 0;
  return {
    message: {
      id: `message-${deliveryID}`,
      attempts: 1,
      body: { deliveryID },
      ack: () => {
        acked += 1;
      },
      retry: () => {
        retried += 1;
        if (retryThrows) throw new Error("retry is not available");
      },
    } as unknown as Message<{ deliveryID: number }>,
    acked: () => acked,
    retried: () => retried,
  };
}

function recordErrors(t: TestContext): () => Array<Record<string, unknown>> {
  const error = t.mock.method(console, "error", () => undefined);
  return () =>
    error.mock.calls.map(
      (call) => call.arguments[0] as Record<string, unknown>,
    );
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a message that throws is retried alone and the others run to their end", async (t) => {
  const logs = recordErrors(t);
  const messages = [fakeMessage(1), fakeMessage(2), fakeMessage(3)];
  const slow = deferred();
  const finished: number[] = [];
  let settled = false;

  const batch = processPushQueueBatch(
    messages.map((entry) => entry.message),
    async (message) => {
      if (message.body.deliveryID === 2) {
        throw new Error(
          "D1_ERROR: storage reset for delivery 2\nparams: secret,2",
        );
      }
      // The other messages are still at work when the second one fails.
      await slow.promise;
      finished.push(message.body.deliveryID);
      message.ack();
    },
  ).then(() => {
    settled = true;
  });

  // Let the rejection of the second message propagate as far as it can.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, "the batch must wait for the slow messages");
  slow.resolve();
  await batch;

  assert.deepEqual(finished, [1, 3]);
  assert.deepEqual(
    messages.map((entry) => [entry.acked(), entry.retried()]),
    [
      [1, 0],
      [0, 1],
      [1, 0],
    ],
  );
  const lines = logs();
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.event, "push_queue_message_failed");
  assert.equal(lines[0]!.messageID, "message-2");
  assert.equal(lines[0]!.attempts, 1);
  assert.equal(lines[0]!.errorType, "Error");
  assert.equal(lines[0]!.message, "D1_ERROR: storage reset for delivery 2");
});

test("a synchronous throw and a value that is not an Error are failures of that message only", async (t) => {
  const logs = recordErrors(t);
  const messages = [fakeMessage(1), fakeMessage(2), fakeMessage(3)];
  await processPushQueueBatch(
    messages.map((entry) => entry.message),
    ((message: Message<{ deliveryID: number }>) => {
      if (message.body.deliveryID === 1) throw new TypeError("not async");
      if (message.body.deliveryID === 2) return Promise.reject("a string");
      message.ack();
      return Promise.resolve();
    }) as (message: Message<{ deliveryID: number }>) => Promise<void>,
  );
  assert.deepEqual(
    messages.map((entry) => [entry.acked(), entry.retried()]),
    [
      [0, 1],
      [0, 1],
      [1, 0],
    ],
  );
  assert.deepEqual(
    logs().map((line) => [line.messageID, line.errorType, line.message]),
    [
      ["message-1", "TypeError", "not async"],
      ["message-2", "string", "non-error value"],
    ],
  );
});

test("a batch never rejects, also when every message fails and retry itself throws", async (t) => {
  const logs = recordErrors(t);
  const messages = [fakeMessage(1, true), fakeMessage(2, true)];
  await processPushQueueBatch(
    messages.map((entry) => entry.message),
    async () => {
      throw new Error("x".repeat(500));
    },
  );
  assert.deepEqual(
    messages.map((entry) => entry.retried()),
    [1, 1],
  );
  const lines = logs();
  assert.deepEqual(
    lines.map((line) => line.event),
    [
      "push_queue_message_failed",
      "push_queue_retry_failed",
      "push_queue_message_failed",
      "push_queue_retry_failed",
    ],
  );
  assert.equal((lines[0]!.message as string).length, 200);
});

test("a batch without failures logs nothing and retries nothing", async (t) => {
  const logs = recordErrors(t);
  const messages = [fakeMessage(1), fakeMessage(2)];
  await processPushQueueBatch(
    messages.map((entry) => entry.message),
    async (message) => {
      message.ack();
    },
  );
  assert.deepEqual(
    messages.map((entry) => [entry.acked(), entry.retried()]),
    [
      [1, 0],
      [1, 0],
    ],
  );
  assert.deepEqual(logs(), []);
});

test("the Worker's queue handler runs its batch through processPushQueueBatch", () => {
  // src/worker.ts imports the Astro server entry point and cannot load in
  // this runner, so the wiring is checked in its text.
  const worker = readFileSync("src/worker.ts", "utf8");
  const queue = /async queue\([\s\S]*?\n {2,4}\},\n/.exec(worker)?.[0] ?? "";
  assert.match(queue, /processPushQueueBatch\(\s*batch\.messages,/);
  assert.match(queue, /processPushQueueMessage\(message, env\)/);
  assert.doesNotMatch(queue, /Promise\.all\(/);
});
