import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type TestContext, test } from "node:test";
import {
  isSolutionStyle,
  resolveTsProgramConfig,
} from "../src/init/editors/tsProgramConfig.ts";
import { tempCwd } from "./support.ts";

/** Write `data` as JSON to `<cwd>/<rel>`, creating parent dirs as needed. */
function seed(cwd: string, rel: string, data: unknown): void {
  const abs = path.join(cwd, ...rel.split("/"));
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(
    abs,
    typeof data === "string" ? data : JSON.stringify(data, null, 2),
    "utf-8",
  );
}

/** The root config Vite's react-ts and svelte-ts templates generate. */
const VITE_ROOT = {
  files: [],
  references: [
    { path: "./tsconfig.app.json" },
    { path: "./tsconfig.node.json" },
  ],
};

/** Seed the three-file Vite layout (react-ts include shape by default). */
function seedVite(
  cwd: string,
  appInclude: string[] = ["src"],
  root: unknown = VITE_ROOT,
): void {
  seed(cwd, "tsconfig.json", root);
  seed(cwd, "tsconfig.app.json", {
    compilerOptions: { jsx: "react-jsx" },
    include: appInclude,
  });
  seed(cwd, "tsconfig.node.json", { include: ["vite.config.ts"] });
}

// ---------------------------------------------------------------------------
// isSolutionStyle
// ---------------------------------------------------------------------------

test("isSolutionStyle: files [] plus references is solution-style", () => {
  assert.equal(isSolutionStyle(VITE_ROOT), true);
});

test("isSolutionStyle: include [] plus references is solution-style", () => {
  assert.equal(
    isSolutionStyle({ include: [], references: [{ path: "./a.json" }] }),
    true,
  );
});

test("isSolutionStyle: an include holding only auro-types still counts (an earlier run's edit)", () => {
  assert.equal(
    isSolutionStyle({ ...VITE_ROOT, include: ["auro-types"] }),
    true,
  );
});

test("isSolutionStyle: references with no files/include is not (the default glob compiles everything)", () => {
  assert.equal(isSolutionStyle({ references: [{ path: "./a.json" }] }), false);
});

test("isSolutionStyle: a root that includes its own sources is not", () => {
  assert.equal(
    isSolutionStyle({ include: ["src"], references: [{ path: "./a.json" }] }),
    false,
  );
});

test("isSolutionStyle: files [] without references is not", () => {
  assert.equal(isSolutionStyle({ files: [] }), false);
  assert.equal(isSolutionStyle({ files: [], references: [] }), false);
});

// ---------------------------------------------------------------------------
// resolveTsProgramConfig
// ---------------------------------------------------------------------------

test("no config → nothing to wire", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  const resolved = resolveTsProgramConfig(cwd);
  assert.equal(resolved.rootRel, null);
  assert.equal(resolved.targetRel, null);
  assert.equal(resolved.unresolved, undefined);
});

test("a single tsconfig.json is its own target", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, "tsconfig.json", { include: ["src"] });
  const resolved = resolveTsProgramConfig(cwd);
  assert.equal(resolved.rootRel, "tsconfig.json");
  assert.equal(resolved.solutionStyle, false);
  assert.equal(resolved.targetRel, "tsconfig.json");
});

test("jsconfig.json is the target when no tsconfig.json exists", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, "jsconfig.json", { include: ["src/**/*"] });
  assert.equal(resolveTsProgramConfig(cwd).targetRel, "jsconfig.json");
});

test("an unparseable root is still the target (the merge warns about it)", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, "tsconfig.json", "{ not valid json");
  const resolved = resolveTsProgramConfig(cwd);
  assert.equal(resolved.targetRel, "tsconfig.json");
  assert.equal(resolved.solutionStyle, false);
});

test("Vite react-ts layout → tsconfig.app.json", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seedVite(cwd);
  const resolved = resolveTsProgramConfig(cwd);
  assert.equal(resolved.rootRel, "tsconfig.json");
  assert.equal(resolved.solutionStyle, true);
  assert.equal(resolved.targetRel, "tsconfig.app.json");
  assert.deepEqual(resolved.referencedRels, [
    "tsconfig.app.json",
    "tsconfig.node.json",
  ]);
  assert.equal(resolved.unresolved, undefined);
});

test("Vite svelte-ts layout (src/** globs) → tsconfig.app.json", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seedVite(cwd, ["src/**/*.ts", "src/**/*.js", "src/**/*.svelte"]);
  assert.equal(resolveTsProgramConfig(cwd).targetRel, "tsconfig.app.json");
});

test("a ./src include entry and a reference without ./ both resolve", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seedVite(cwd, ["./src"], {
    files: [],
    references: [{ path: "tsconfig.app.json" }, { path: "tsconfig.node.json" }],
  });
  assert.equal(resolveTsProgramConfig(cwd).targetRel, "tsconfig.app.json");
});

test("a root an earlier run edited still resolves to the app config", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seedVite(cwd, ["src"], { ...VITE_ROOT, include: ["auro-types"] });
  const resolved = resolveTsProgramConfig(cwd);
  assert.equal(resolved.solutionStyle, true);
  assert.equal(resolved.targetRel, "tsconfig.app.json");
});

test("no referenced config includes src/ → unresolved, naming the candidates", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seedVite(cwd, ["app"]);
  const resolved = resolveTsProgramConfig(cwd);
  assert.equal(resolved.targetRel, null);
  assert.match(resolved.unresolved ?? "", /only references other configs/u);
  assert.match(
    resolved.unresolved ?? "",
    /tsconfig\.app\.json or tsconfig\.node\.json/u,
  );
  assert.match(resolved.unresolved ?? "", /by hand/u);
});

test("more than one referenced config includes src/ → unresolved, naming them", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, "tsconfig.json", {
    files: [],
    references: [
      { path: "./tsconfig.app.json" },
      { path: "./tsconfig.test.json" },
    ],
  });
  seed(cwd, "tsconfig.app.json", { include: ["src"] });
  seed(cwd, "tsconfig.test.json", { include: ["src/**/*.test.ts"] });
  const resolved = resolveTsProgramConfig(cwd);
  assert.equal(resolved.targetRel, null);
  assert.match(resolved.unresolved ?? "", /more than one/u);
  assert.match(
    resolved.unresolved ?? "",
    /tsconfig\.app\.json or tsconfig\.test\.json/u,
  );
});

test("more than one covers src/ but one was wired by hand → that one is the target", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, "tsconfig.json", {
    files: [],
    references: [
      { path: "./tsconfig.app.json" },
      { path: "./tsconfig.test.json" },
    ],
  });
  seed(cwd, "tsconfig.app.json", { include: ["src"] });
  seed(cwd, "tsconfig.test.json", { include: ["src", "auro-types"] });
  const resolved = resolveTsProgramConfig(cwd);
  assert.equal(resolved.targetRel, "tsconfig.test.json");
  assert.equal(resolved.unresolved, undefined);
});

test("none covers src/ but one was wired by hand → that one is the target", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seedVite(cwd, ["app", "auro-types"]);
  const resolved = resolveTsProgramConfig(cwd);
  assert.equal(resolved.targetRel, "tsconfig.app.json");
  assert.equal(resolved.unresolved, undefined);
});

test("a referenced config outside the project root is never the target", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, "tsconfig.json", {
    files: [],
    references: [{ path: "./packages/app" }],
  });
  seed(cwd, "packages/app/tsconfig.json", { include: ["src"] });
  const resolved = resolveTsProgramConfig(cwd);
  assert.equal(resolved.targetRel, null);
  assert.deepEqual(resolved.referencedRels, []);
  assert.match(resolved.unresolved ?? "", /packages\/app\/tsconfig\.json/u);
});

test("a missing referenced config is skipped", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, "tsconfig.json", VITE_ROOT);
  seed(cwd, "tsconfig.app.json", { include: ["src"] });
  // tsconfig.node.json is referenced but absent.
  assert.equal(resolveTsProgramConfig(cwd).targetRel, "tsconfig.app.json");
});
