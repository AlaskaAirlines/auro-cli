/**
 * `cem()` runs the Custom Elements Manifest analyzer. When the analyzer fails
 * without writing a new manifest, it fails instead of letting the docs and type
 * definitions read the old one.
 *
 * @see ../src/scripts/docs/index.ts
 */

import assert from "node:assert/strict";
import { utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { cem } from "../src/scripts/docs/index.ts";
import { tempCwd } from "./support.ts";

const analyzerError = () => Promise.reject(new Error("analyzer crashed"));

test("fails when the analyzer fails and there's no manifest", async (t) => {
  const manifestPath = path.join(await tempCwd(t), "custom-elements.json");
  await assert.rejects(cem({ manifestPath, run: analyzerError }), {
    message: "analyzer crashed",
  });
});

test("fails when the analyzer fails and leaves the old manifest", async (t) => {
  const manifestPath = path.join(await tempCwd(t), "custom-elements.json");
  await writeFile(manifestPath, "{}");
  await assert.rejects(cem({ manifestPath, run: analyzerError }), {
    message: "analyzer crashed",
  });
});

test("continues when the analyzer fails after writing a new manifest", async (t) => {
  const manifestPath = path.join(await tempCwd(t), "custom-elements.json");
  await writeFile(manifestPath, "{}");
  const old = new Date(Date.now() - 60_000);
  await utimes(manifestPath, old, old);

  await cem({
    manifestPath,
    run: async () => {
      await writeFile(manifestPath, '{"modules":[]}');
      throw new Error("a plugin failed");
    },
  });
});

test("succeeds when the analyzer succeeds", async (t) => {
  const manifestPath = path.join(await tempCwd(t), "custom-elements.json");
  await cem({ manifestPath, run: async () => undefined });
});
