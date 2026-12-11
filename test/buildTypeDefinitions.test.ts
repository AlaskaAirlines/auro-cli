/**
 * The `auro build` step that writes the `.d.ts` files: when it skips, and when
 * it fails the build instead of shipping without types.
 *
 * @see ../src/scripts/build/bundleHandlers.js
 */

import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { buildTypeDefinitions } from "../src/scripts/build/bundleHandlers.js";
import { captureError } from "./support.ts";

/** A result from `emitTypeDeclarations` with nothing to report. */
const cleanResult = (manifestFound: boolean) => ({
  files: [],
  manifestFound,
  anyTypes: [],
  droppedMembers: [],
});

test("skipTypes skips the step", async () => {
  let emitted = false;
  await buildTypeDefinitions(
    { skipTypes: true },
    {
      emit: () => {
        emitted = true;
        return cleanResult(true);
      },
    },
  );
  assert.equal(emitted, false);
});

test("skipDocs skips the step", async () => {
  let emitted = false;
  await buildTypeDefinitions(
    { skipDocs: true },
    {
      emit: () => {
        emitted = true;
        return cleanResult(true);
      },
    },
  );
  assert.equal(emitted, false);
});

test("a missing custom-elements.json fails the build", async (t) => {
  captureError(t);
  await assert.rejects(
    buildTypeDefinitions({}, { emit: () => cleanResult(false) }),
    /There's no custom-elements.json/,
  );
});

test("writes the declarations when the manifest exists", async () => {
  let emitted = false;
  await buildTypeDefinitions(
    {},
    {
      emit: () => {
        emitted = true;
        return cleanResult(true);
      },
    },
  );
  assert.equal(emitted, true);
});

/** Runs the step with an `emit` result and returns what it wrote to `console.warn`. */
async function warningsFor(
  t: TestContext,
  result: Record<string, unknown>,
): Promise<string> {
  const warn = t.mock.method(console, "warn", () => {});
  await buildTypeDefinitions(
    {},
    { emit: () => ({ ...cleanResult(true), ...result }) },
  );
  return warn.mock.calls.map((call) => String(call.arguments[0])).join("\n");
}

test("warns that the default tags are on every entry when the root entry's types aren't registered.d.ts", async (t) => {
  const warnings = await warningsFor(t, {
    files: ["/p/dist/index.d.ts", "/p/dist/custom-element-jsx.d.ts"],
    tagsOnRegisteredEntry: false,
  });
  assert.match(warnings, /default tags are declared in dist\/index\.d\.ts/);
  assert.match(warnings, /"\.\/dist\/registered\.d\.ts"/);
});

test("doesn't warn about the default tags when the root entry's types are registered.d.ts", async (t) => {
  const warnings = await warningsFor(t, {
    files: [
      "/p/dist/index.d.ts",
      "/p/dist/custom-element-jsx.d.ts",
      "/p/dist/registered.d.ts",
    ],
    tagsOnRegisteredEntry: true,
  });
  assert.equal(warnings, "");
});

test("doesn't warn about the default tags when the framework types were left out", async (t) => {
  const warnings = await warningsFor(t, {
    files: ["/p/dist/index.d.ts"],
    frameworkTypesError: "error TS2300: Duplicate identifier 'AuroThing'.",
    tagsOnRegisteredEntry: false,
  });
  assert.doesNotMatch(warnings, /default tags/);
  assert.match(warnings, /element types don't type-check/);
});
