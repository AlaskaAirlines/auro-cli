import assert from "node:assert/strict";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { type TestContext, test } from "node:test";
import { CONFIG_FILENAME, CONFIG_VERSION } from "../src/init/config.ts";
import {
  CSS_SNIPPETS_PATH,
  ELEMENT_TYPES_PATH,
  HTML_CUSTOM_DATA_PATH,
  HTML_CUSTOM_DATA_SETTINGS_ENTRY,
  JSX_TYPES_PATH,
  SVELTE_TYPES_PATH,
  TSCONFIG_INCLUDE_ENTRY,
} from "../src/init/editors/layout.ts";
import {
  unmergeTsconfigInclude,
  unmergeVsCodeSettings,
} from "../src/init/editors/settings.ts";
import { planAgentsMd, planClaudeMd } from "../src/init/groundingMerge.ts";
import {
  AGENTS_FILENAME,
  AURO_SECTION_START,
  CLAUDE_FILENAME,
  CLAUDE_MD,
  GROUNDING_HEADER,
  GROUNDING_MARKER,
} from "../src/init/layout.ts";
import { applyReset, planReset } from "../src/init/reset.ts";
import { tempCwd } from "./support.ts";

/** What `auro init` writes to a grounding file that holds `existing` (or is absent). */
function initOutput(filename: string, existing: string | null): string {
  const decision =
    filename === CLAUDE_FILENAME
      ? planClaudeMd(existing)
      : planAgentsMd(existing, `${GROUNDING_HEADER}\nbody\n`);
  assert.ok(decision.contents !== undefined, `${filename} gets written`);
  return decision.contents;
}

/** An `AGENTS.md` as a release before the section format wrote it. */
const LEGACY_AGENTS_MD = `# Auro Design System — AI Assistant Grounding\n\n<!-- ${GROUNDING_MARKER}. Do not edit by hand. -->\n\nbody\n`;

const TEAM_AGENTS_MD = "# Our own agents guide\n\nRun the tests.\n";
const TEAM_CLAUDE_MD = "# Team rules\r\n\r\nUse pnpm.  \r\n";

/** Write `contents` to `<cwd>/<rel>`, creating parent dirs as needed. */
function seed(cwd: string, rel: string, contents: string): void {
  const abs = path.join(cwd, ...rel.split("/"));
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, contents, "utf-8");
}

/** True when `<cwd>/<rel>` exists on disk. */
function has(cwd: string, rel: string): boolean {
  return existsSync(path.join(cwd, ...rel.split("/")));
}

/** Read `<cwd>/<rel>` as UTF-8. */
function read(cwd: string, rel: string): string {
  return readFileSync(path.join(cwd, ...rel.split("/")), "utf-8");
}

/** A minimal valid `auro.config.json` body the reset guard will accept. */
function validConfig(): string {
  return `${JSON.stringify(
    {
      version: CONFIG_VERSION,
      init: { prefix: { default: "auro-", overrides: {} } },
    },
    null,
    2,
  )}\n`;
}

/**
 * Seed a temp cwd with a full `auro init` output: both grounding files, the
 * config, all four editor artifacts, and both configs merged with the Auro entry.
 */
function seedFullInit(cwd: string): void {
  seed(cwd, AGENTS_FILENAME, initOutput(AGENTS_FILENAME, null));
  seed(cwd, CLAUDE_FILENAME, initOutput(CLAUDE_FILENAME, null));
  seed(cwd, CONFIG_FILENAME, validConfig());
  seed(cwd, HTML_CUSTOM_DATA_PATH, "{}");
  seed(cwd, CSS_SNIPPETS_PATH, "{}");
  seed(cwd, JSX_TYPES_PATH, "export {};");
  seed(cwd, SVELTE_TYPES_PATH, "export {};");
  seed(cwd, ELEMENT_TYPES_PATH, "export {};");
  seed(
    cwd,
    ".vscode/settings.json",
    `${JSON.stringify(
      {
        "editor.tabSize": 2,
        "html.customData": [HTML_CUSTOM_DATA_SETTINGS_ENTRY],
      },
      null,
      2,
    )}\n`,
  );
  seed(
    cwd,
    "tsconfig.json",
    `${JSON.stringify({ include: ["src", TSCONFIG_INCLUDE_ENTRY] }, null, 2)}\n`,
  );
}

// ---------------------------------------------------------------------------
// Un-merge, settings.json
// ---------------------------------------------------------------------------

test("unmergeVsCodeSettings drops our entry and keeps the others", () => {
  const source = `{
  // keep this comment
  "html.customData": ["./other.json", "${HTML_CUSTOM_DATA_SETTINGS_ENTRY}"]
}`;
  const result = unmergeVsCodeSettings(source);
  assert.equal(result.changed, true);
  assert.match(result.contents, /keep this comment/);
  assert.match(result.contents, /other\.json/);
  assert.doesNotMatch(result.contents, /auro\.html-custom-data/);
});

test("unmergeVsCodeSettings deletes the key when we were the only entry", () => {
  const source = `{ "html.customData": ["${HTML_CUSTOM_DATA_SETTINGS_ENTRY}"] }`;
  const result = unmergeVsCodeSettings(source);
  assert.equal(result.changed, true);
  assert.doesNotMatch(result.contents, /html\.customData/);
});

test("unmergeVsCodeSettings deletes the key for a bare string equal to our entry", () => {
  const source = `{ "html.customData": "${HTML_CUSTOM_DATA_SETTINGS_ENTRY}" }`;
  const result = unmergeVsCodeSettings(source);
  assert.equal(result.changed, true);
  assert.doesNotMatch(result.contents, /html\.customData/);
});

test("unmergeVsCodeSettings is a no-op when our entry is absent", () => {
  const source = `{ "html.customData": ["./other.json"] }`;
  const result = unmergeVsCodeSettings(source);
  assert.equal(result.changed, false);
  assert.equal(result.contents, source);
});

test("unmergeVsCodeSettings warns and does not touch an unparseable file", () => {
  const source = "{ not json";
  const result = unmergeVsCodeSettings(source);
  assert.equal(result.changed, false);
  assert.ok(result.warning);
  assert.equal(result.contents, source);
});

// ---------------------------------------------------------------------------
// Un-merge, tsconfig.json
// ---------------------------------------------------------------------------

test("unmergeTsconfigInclude drops our entry and keeps the rest", () => {
  const source = `{ "include": ["src", "${TSCONFIG_INCLUDE_ENTRY}"] }`;
  const result = unmergeTsconfigInclude(source);
  assert.equal(result.changed, true);
  assert.match(result.contents, /"src"/);
  assert.doesNotMatch(result.contents, /auro-types/);
});

test("unmergeTsconfigInclude deletes include when we were its only entry", () => {
  const source = `{ "include": ["${TSCONFIG_INCLUDE_ENTRY}"] }`;
  const result = unmergeTsconfigInclude(source);
  assert.equal(result.changed, true);
  assert.doesNotMatch(result.contents, /include/);
});

test("unmergeTsconfigInclude is a no-op when the entry is absent", () => {
  const source = `{ "include": ["src"] }`;
  const result = unmergeTsconfigInclude(source);
  assert.equal(result.changed, false);
});

// ---------------------------------------------------------------------------
// planReset — signature guards
// ---------------------------------------------------------------------------

test("planReset removes grounding files that hold only the Auro section", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, AGENTS_FILENAME, initOutput(AGENTS_FILENAME, null));
  seed(cwd, CLAUDE_FILENAME, initOutput(CLAUDE_FILENAME, null));
  const plan = planReset(cwd);
  assert.ok(plan.filesToRemove.includes(AGENTS_FILENAME));
  assert.ok(plan.filesToRemove.includes(CLAUDE_FILENAME));
  assert.equal(plan.filesToSkip.length, 0);
});

test("planReset removes an AGENTS.md and bare CLAUDE.md from a release before the section format", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, AGENTS_FILENAME, LEGACY_AGENTS_MD);
  seed(cwd, CLAUDE_FILENAME, CLAUDE_MD);
  const plan = planReset(cwd);
  assert.ok(plan.filesToRemove.includes(AGENTS_FILENAME));
  assert.ok(plan.filesToRemove.includes(CLAUDE_FILENAME));
});

test("planReset leaves team files with no Auro section alone, without a note", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, AGENTS_FILENAME, TEAM_AGENTS_MD);
  seed(cwd, CLAUDE_FILENAME, TEAM_CLAUDE_MD);
  const plan = planReset(cwd);
  assert.equal(plan.filesToRemove.length, 0);
  assert.equal(plan.unmerges.length, 0);
  assert.equal(plan.filesToSkip.length, 0);
});

test("reset takes the Auro section back out of team files, byte for byte", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, AGENTS_FILENAME, initOutput(AGENTS_FILENAME, TEAM_AGENTS_MD));
  seed(cwd, CLAUDE_FILENAME, initOutput(CLAUDE_FILENAME, TEAM_CLAUDE_MD));
  const plan = planReset(cwd);
  assert.equal(plan.filesToRemove.length, 0);

  const report = applyReset(cwd, plan);

  assert.deepEqual(report.unmerged.sort(), [AGENTS_FILENAME, CLAUDE_FILENAME]);
  assert.equal(read(cwd, AGENTS_FILENAME), TEAM_AGENTS_MD);
  assert.equal(read(cwd, CLAUDE_FILENAME), TEAM_CLAUDE_MD);
});

test("reset keeps a team's own @AGENTS.md-only CLAUDE.md when their AGENTS.md stays", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, AGENTS_FILENAME, initOutput(AGENTS_FILENAME, TEAM_AGENTS_MD));
  seed(cwd, CLAUDE_FILENAME, CLAUDE_MD);

  applyReset(cwd, planReset(cwd));

  // Before, reset deleted it: it matched the old generated CLAUDE.md exactly.
  assert.equal(read(cwd, CLAUDE_FILENAME), CLAUDE_MD);
  assert.equal(read(cwd, AGENTS_FILENAME), TEAM_AGENTS_MD);
});

test("planReset leaves a file with broken section markers alone and says why", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(
    cwd,
    AGENTS_FILENAME,
    `${TEAM_AGENTS_MD}${AURO_SECTION_START}\nno end\n`,
  );
  const plan = planReset(cwd);
  assert.equal(plan.filesToRemove.length, 0);
  assert.equal(plan.unmerges.length, 0);
  const skip = plan.filesToSkip.find((f) => f.path === AGENTS_FILENAME);
  assert.match(skip?.reason ?? "", /section markers are incomplete/u);
});

/**
 * Link `<cwd>/<from>` to `<cwd>/<to>` as a relative symlink or a hard link.
 * Skips the test where the OS refuses (Windows symlinks without the privilege).
 */
function link(
  t: TestContext,
  cwd: string,
  from: string,
  to: string,
  kind: "symlink" | "hard",
): boolean {
  try {
    if (kind === "symlink") {
      symlinkSync(to, path.join(cwd, from));
    } else {
      linkSync(path.join(cwd, to), path.join(cwd, from));
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("this OS needs extra privileges to create links");
      return false;
    }
    throw error;
  }
}

// One file under two names: reset it once, and remove both names only when
// nothing but Auro's content was in it.
for (const [label, from, to, kind] of [
  ["CLAUDE.md symlinked to", CLAUDE_FILENAME, AGENTS_FILENAME, "symlink"],
  ["AGENTS.md symlinked to", AGENTS_FILENAME, CLAUDE_FILENAME, "symlink"],
  ["AGENTS.md hard-linked to", AGENTS_FILENAME, CLAUDE_FILENAME, "hard"],
] as const) {
  test(`reset removes both names when ${label} the other and only Auro's section is in it`, async (t: TestContext) => {
    const cwd = await tempCwd(t);
    seed(cwd, to, initOutput(AGENTS_FILENAME, null));
    if (!link(t, cwd, from, to, kind)) {
      return;
    }
    const plan = planReset(cwd);
    assert.ok(plan.filesToRemove.includes(AGENTS_FILENAME));
    assert.ok(plan.filesToRemove.includes(CLAUDE_FILENAME));

    applyReset(cwd, plan);

    assert.throws(() => lstatSync(path.join(cwd, AGENTS_FILENAME)));
    assert.throws(() => lstatSync(path.join(cwd, CLAUDE_FILENAME)));
    // A second reset has nothing left to do.
    const again = planReset(cwd);
    assert.equal(again.filesToRemove.length, 0);
    assert.equal(again.filesToSkip.length, 0);
  });

  test(`reset takes the section out once when ${label} the other and the team's content is in it`, async (t: TestContext) => {
    const cwd = await tempCwd(t);
    seed(cwd, to, initOutput(AGENTS_FILENAME, TEAM_AGENTS_MD));
    if (!link(t, cwd, from, to, kind)) {
      return;
    }
    const plan = planReset(cwd);
    assert.equal(plan.filesToRemove.length, 0);
    assert.deepEqual(
      plan.unmerges.map((u) => u.path),
      [AGENTS_FILENAME],
    );

    applyReset(cwd, plan);

    assert.equal(read(cwd, AGENTS_FILENAME), TEAM_AGENTS_MD);
    assert.equal(read(cwd, CLAUDE_FILENAME), TEAM_AGENTS_MD);
    if (kind === "symlink") {
      assert.ok(lstatSync(path.join(cwd, from)).isSymbolicLink());
    }
  });
}

test("planReset removes a valid config but skips a malformed one", async (t: TestContext) => {
  const validCwd = await tempCwd(t);
  seed(validCwd, CONFIG_FILENAME, validConfig());
  assert.ok(planReset(validCwd).filesToRemove.includes(CONFIG_FILENAME));

  const badCwd = await tempCwd(t);
  seed(badCwd, CONFIG_FILENAME, "{ not json");
  const badPlan = planReset(badCwd);
  assert.ok(!badPlan.filesToRemove.includes(CONFIG_FILENAME));
  assert.ok(badPlan.filesToSkip.some((f) => f.path === CONFIG_FILENAME));
});

// ---------------------------------------------------------------------------
// applyReset — end to end
// ---------------------------------------------------------------------------

test("applyReset removes every artifact, un-merges configs, and prunes empty dirs", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seedFullInit(cwd);

  const report = applyReset(cwd, planReset(cwd));

  for (const rel of [
    AGENTS_FILENAME,
    CLAUDE_FILENAME,
    CONFIG_FILENAME,
    HTML_CUSTOM_DATA_PATH,
    CSS_SNIPPETS_PATH,
    JSX_TYPES_PATH,
    SVELTE_TYPES_PATH,
    ELEMENT_TYPES_PATH,
  ]) {
    assert.ok(!has(cwd, rel), `${rel} should be removed`);
  }

  // Both wiring entries gone, sibling content kept.
  const settings = read(cwd, ".vscode/settings.json");
  assert.doesNotMatch(settings, /auro\.html-custom-data/);
  assert.match(settings, /editor\.tabSize/);
  const tsconfig = read(cwd, "tsconfig.json");
  assert.doesNotMatch(tsconfig, /auro-types/);
  assert.match(tsconfig, /"src"/);

  // auro-types/ emptied → pruned; .vscode/ still holds settings.json → kept.
  assert.ok(!has(cwd, "auro-types"), "auro-types/ should be pruned");
  assert.ok(has(cwd, ".vscode"), ".vscode/ still holds settings.json");
  assert.ok(report.prunedDirs.includes("auro-types"));
  assert.ok(!report.prunedDirs.includes(".vscode"));
});

test("applyReset leaves an unrelated .vscode sibling untouched and a second run is a clean no-op", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seedFullInit(cwd);
  // A user snippet file sharing .vscode should survive and keep the dir alive.
  seed(cwd, ".vscode/my.code-snippets", "{}");

  applyReset(cwd, planReset(cwd));
  assert.ok(has(cwd, ".vscode/my.code-snippets"), "user snippet survives");
  assert.ok(has(cwd, ".vscode"), ".vscode kept (still has a sibling)");

  // Idempotent: replanning the now-clean project finds nothing to do.
  const secondPlan = planReset(cwd);
  assert.equal(secondPlan.filesToRemove.length, 0);
  assert.equal(secondPlan.unmerges.length, 0);
});

test("planReset removes an Auro-created settings.json (only our entry) instead of leaving {}", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  // settings.json holding ONLY our pointer — the shape `auro init` creates when it
  // had to make the file. Un-merging empties it, so reset should delete the file.
  seed(
    cwd,
    ".vscode/settings.json",
    `${JSON.stringify({ "html.customData": [HTML_CUSTOM_DATA_SETTINGS_ENTRY] }, null, 2)}\n`,
  );

  const plan = planReset(cwd);
  assert.ok(
    plan.filesToRemove.includes(".vscode/settings.json"),
    "empty-after-unmerge settings.json is removed, not un-merged",
  );
  assert.ok(
    !plan.unmerges.some((u) => u.path === ".vscode/settings.json"),
    "it is not left behind as a stray {} un-merge",
  );
});

test("planReset keeps (un-merges, not deletes) a settings.json whose only remaining content is a user comment", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  // Only our pointer as a key, but the user added a JSONC comment. Un-merging
  // empties the object, yet deleting the file would silently discard the comment,
  // so reset must keep the file and just write back the emptied object.
  seed(
    cwd,
    ".vscode/settings.json",
    `{\n  // keep my editor defaults out of source control tweaks\n  "html.customData": ["${HTML_CUSTOM_DATA_SETTINGS_ENTRY}"]\n}\n`,
  );

  const plan = planReset(cwd);
  assert.ok(
    !plan.filesToRemove.includes(".vscode/settings.json"),
    "a comment-carrying settings.json is not deleted",
  );
  assert.ok(
    plan.unmerges.some((u) => u.path === ".vscode/settings.json"),
    "it is un-merged in place so the comment survives",
  );

  // End to end: the file stays, our entry is gone, and the comment survives.
  applyReset(cwd, plan);
  assert.ok(has(cwd, ".vscode/settings.json"), "the file is kept");
  const settings = read(cwd, ".vscode/settings.json");
  assert.match(
    settings,
    /keep my editor defaults/,
    "the user comment survives",
  );
  assert.doesNotMatch(settings, /auro\.html-custom-data/, "our entry is gone");
});

test("applyReset deletes the emptied settings.json and prunes a now-empty .vscode/", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(cwd, HTML_CUSTOM_DATA_PATH, "{}");
  seed(
    cwd,
    ".vscode/settings.json",
    `${JSON.stringify({ "html.customData": [HTML_CUSTOM_DATA_SETTINGS_ENTRY] }, null, 2)}\n`,
  );

  const report = applyReset(cwd, planReset(cwd));

  assert.ok(!has(cwd, ".vscode/settings.json"), "stray settings.json is gone");
  assert.ok(!has(cwd, ".vscode"), ".vscode/ is pruned once empty");
  assert.ok(report.removed.includes(".vscode/settings.json"));
  assert.ok(report.prunedDirs.includes(".vscode"));
});

test("applyReset keeps settings.json (only un-merges) when it holds other keys", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  seed(
    cwd,
    ".vscode/settings.json",
    `${JSON.stringify(
      {
        "editor.tabSize": 2,
        "html.customData": [HTML_CUSTOM_DATA_SETTINGS_ENTRY],
      },
      null,
      2,
    )}\n`,
  );

  applyReset(cwd, planReset(cwd));

  assert.ok(
    has(cwd, ".vscode/settings.json"),
    "file with user content survives",
  );
  const settings = read(cwd, ".vscode/settings.json");
  assert.match(settings, /editor\.tabSize/, "user setting preserved");
  assert.doesNotMatch(settings, /auro\.html-custom-data/, "our entry removed");
});

test("applyReset un-merges a Vite split config: the app config and a root an earlier run edited", async (t: TestContext) => {
  const cwd = await tempCwd(t);
  const root = {
    files: [],
    references: [
      { path: "./tsconfig.app.json" },
      { path: "./tsconfig.node.json" },
    ],
  };
  seed(
    cwd,
    "tsconfig.json",
    `${JSON.stringify({ ...root, include: [TSCONFIG_INCLUDE_ENTRY] }, null, 2)}\n`,
  );
  seed(
    cwd,
    "tsconfig.app.json",
    `${JSON.stringify({ include: ["src", TSCONFIG_INCLUDE_ENTRY] }, null, 2)}\n`,
  );
  const nodeConfig = `${JSON.stringify({ include: ["vite.config.ts"] }, null, 2)}\n`;
  seed(cwd, "tsconfig.node.json", nodeConfig);

  const plan = planReset(cwd);
  assert.deepEqual(
    plan.unmerges.map((u) => u.path),
    ["tsconfig.json", "tsconfig.app.json"],
  );
  applyReset(cwd, plan);

  assert.deepEqual(JSON.parse(read(cwd, "tsconfig.json")), root);
  assert.deepEqual(JSON.parse(read(cwd, "tsconfig.app.json")), {
    include: ["src"],
  });
  assert.equal(read(cwd, "tsconfig.node.json"), nodeConfig, "untouched");
});
