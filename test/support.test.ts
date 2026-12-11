/**
 * The shared test helpers in [support.ts](./support.ts): temp-dir cleanup must
 * fail visibly instead of swallowing a removal error.
 */

import assert from "node:assert/strict";
import { access, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { removeTempDir } from "./support.ts";

test("removeTempDir removes the directory and its contents", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "auro-cli-test-"));
  await writeFile(path.join(dir, "file.txt"), "x");

  await removeTempDir(dir);

  await assert.rejects(access(dir), { code: "ENOENT" });
});

test("removeTempDir rejects with the directory and error code when removal fails", async () => {
  const busy = Object.assign(new Error("resource busy or locked"), {
    code: "EBUSY",
  });
  const remove = async () => {
    throw busy;
  };

  await assert.rejects(removeTempDir("/tmp/locked-dir", remove), (error) => {
    assert.ok(error instanceof Error);
    assert.equal(
      error.message,
      "Couldn't remove the test temp dir /tmp/locked-dir (EBUSY)",
    );
    assert.equal(error.cause, busy);
    return true;
  });
});
