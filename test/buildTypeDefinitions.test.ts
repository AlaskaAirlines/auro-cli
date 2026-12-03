/**
 * The `auro build` step that writes the `.d.ts` files: when it skips, and when
 * it fails the build instead of shipping without types.
 *
 * @see ../src/scripts/build/bundleHandlers.js
 */

import assert from "node:assert/strict";
import { test } from "node:test";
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
