/**
 * Watch-mode post-bundle tasks — a failing docs build must not stop `auro dev`
 * from starting its dev server. The failure is reported, and the initial-build
 * callback still fires once analyze, docs and SCSS have all run.
 *
 * @see ../src/scripts/build/watchModeHandlers.js
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { handleWatcherEvents } from "../src/scripts/build/watchModeHandlers.js";
import { captureError } from "./support.ts";

/** Let pending promise callbacks and I/O callbacks settle. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/**
 * A mocked clock that starts a minute past the previous test's, so the
 * handlers' per-step throttle (module state shared across tests) never skips
 * a step.
 */
let clock = Date.now();
const nextClock = () => {
  clock += 60_000;
  return clock;
};

test("a failing docs build still lets the dev server start", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: nextClock() });
  t.mock.method(process.stderr, "write", () => true);
  const errors = captureError(t);

  const watcher = new EventEmitter();
  const docs = t.mock.fn(async () => {
    throw new Error("Failed to generate 1 docs file(s)");
  });
  const onInitialBuildComplete = t.mock.fn();

  await handleWatcherEvents(watcher, {}, onInitialBuildComplete, {
    analyze: async () => {},
    types: async () => {},
    docs,
    scss: async () => {},
  });

  watcher.emit("event", { code: "BUNDLE_START", input: "/repo/src/index.js" });
  watcher.emit("event", {
    code: "BUNDLE_END",
    input: "/repo/src/index.js",
    duration: 1,
  });

  // The post-bundle steps are staggered over ~3.5s of timeouts.
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(500);
    await flush();
  }

  assert.equal(docs.mock.callCount(), 1);
  assert.match(errors(), /Documentation rebuild error:.*Failed to generate/);
  assert.equal(onInitialBuildComplete.mock.callCount(), 1);
});

test("watch mode writes the type definitions after each analysis, and a failure doesn't stop the dev server", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: nextClock() });
  t.mock.method(process.stderr, "write", () => true);
  const errors = captureError(t);

  const watcher = new EventEmitter();
  const order: string[] = [];
  const types = t.mock.fn(async () => {
    order.push("types");
    throw new Error("The generated type declarations don't type-check");
  });
  const onInitialBuildComplete = t.mock.fn();

  await handleWatcherEvents(watcher, {}, onInitialBuildComplete, {
    analyze: async () => {
      order.push("analyze");
    },
    types,
    docs: async () => {},
    scss: async () => {},
  });

  watcher.emit("event", { code: "BUNDLE_START", input: "/repo/src/index.js" });
  watcher.emit("event", {
    code: "BUNDLE_END",
    input: "/repo/src/index.js",
    duration: 1,
  });

  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(500);
    await flush();
  }

  assert.deepEqual(order, ["analyze", "types"]);
  assert.match(errors(), /Type definitions error:.*don't type-check/);
  assert.equal(onInitialBuildComplete.mock.callCount(), 1);
});

test("watch mode with skipDocs writes no type definitions", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: nextClock() });
  t.mock.method(process.stderr, "write", () => true);

  const watcher = new EventEmitter();
  const types = t.mock.fn(async () => {});

  await handleWatcherEvents(watcher, { skipDocs: true }, undefined, {
    analyze: async () => {},
    types,
    docs: async () => {},
    scss: async () => {},
  });

  watcher.emit("event", { code: "BUNDLE_START", input: "/repo/src/index.js" });
  watcher.emit("event", {
    code: "BUNDLE_END",
    input: "/repo/src/index.js",
    duration: 1,
  });

  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(500);
    await flush();
  }

  assert.equal(types.mock.callCount(), 0);
});
