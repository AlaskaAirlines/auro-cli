import assert from "node:assert/strict";
import { linkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type TestContext, test } from "node:test";
import { generateAgentsMd } from "../src/init/generator.ts";
import {
  groundingFilesShareOneFile,
  hasAgentsImport,
  isLegacyAgentsMd,
  planAgentsMd,
  planClaudeMd,
  removeSection,
} from "../src/init/groundingMerge.ts";
import {
  AURO_SECTION_END,
  AURO_SECTION_START,
  CLAUDE_MD,
  GROUNDING_MARKER,
} from "../src/init/layout.ts";
import { tempCwd } from "./support.ts";

/** The Auro section holding `body`, in LF line endings. */
function section(body: string): string {
  return `${AURO_SECTION_START}\n${body.trimEnd()}\n${AURO_SECTION_END}\n`;
}

const IMPORT_SECTION = section(CLAUDE_MD);

test("a missing or empty file is created holding only the Auro section", () => {
  for (const existing of [null, ""]) {
    assert.deepEqual(planClaudeMd(existing), {
      filename: "CLAUDE.md",
      action: "create",
      contents: IMPORT_SECTION,
      ownsFile: true,
    });
    const agents = planAgentsMd(existing, "# Grounding\n");
    assert.equal(agents.action, "create");
    assert.equal(agents.contents, section("# Grounding\n"));
    assert.equal(agents.ownsFile, true);
  }
});

test("the Auro section is added after the team's content, which is kept byte for byte", () => {
  const team = "# Team\n\nRules.\n";
  const decision = planClaudeMd(team);
  assert.equal(decision.action, "append");
  assert.equal(decision.ownsFile, false);
  assert.equal(decision.contents, `${team}\n${IMPORT_SECTION}`);

  const agents = planAgentsMd("# Our agents guide\n", "# Grounding\n");
  assert.equal(agents.action, "append");
  assert.equal(
    agents.contents,
    `# Our agents guide\n\n${section("# Grounding\n")}`,
  );
});

test("removeSection gives back exactly what the file held before init", () => {
  for (const team of [
    "# Team\n\nRules.\n",
    "# Team\r\n\r\nRules.\r\n",
    "# Team\r\nRules.\nMore.\r\n",
    "Line with a hard break  \n",
    "Rules.\n\n\n",
    "  \n",
  ]) {
    const claude = planClaudeMd(team).contents ?? "";
    assert.equal(removeSection(claude), team, JSON.stringify(team));
    const agents = planAgentsMd(team, "# Grounding\n").contents ?? "";
    assert.equal(removeSection(agents), team, JSON.stringify(team));
  }
});

test("the section uses the file's own line endings", () => {
  const contents = planClaudeMd("# Team\r\n").contents ?? "";
  assert.equal(
    contents,
    `# Team\r\n\r\n${AURO_SECTION_START}\r\n@AGENTS.md\r\n${AURO_SECTION_END}\r\n`,
  );
});

test("a file without a final line ending gets one, and keeps it after removal", () => {
  const contents = planClaudeMd("# Team").contents ?? "";
  assert.equal(contents, `# Team\n\n${IMPORT_SECTION}`);
  assert.equal(removeSection(contents), "# Team\n");
});

test("a re-run replaces only the Auro section, wherever the team moved it", () => {
  const stale = `Intro.\n${section("# Old grounding\n")}Outro.\n`;
  const decision = planAgentsMd(stale, "# New grounding\n");
  assert.equal(decision.action, "refresh");
  assert.equal(decision.ownsFile, false);
  assert.equal(
    decision.contents,
    `Intro.\n${section("# New grounding\n")}Outro.\n`,
  );
  // Re-running on the result changes nothing.
  assert.equal(
    planAgentsMd(decision.contents ?? "", "# New grounding\n").contents,
    decision.contents,
  );
});

test("a re-run on a file holding only the Auro section still owns it", () => {
  const decision = planAgentsMd(section("# Old\n"), "# New\n");
  assert.equal(decision.action, "refresh");
  assert.equal(decision.ownsFile, true);
  assert.equal(decision.contents, section("# New\n"));
  assert.equal(removeSection(decision.contents ?? ""), "");
});

test("broken section markers leave the file alone", () => {
  for (const broken of [
    `${AURO_SECTION_START}\nno end\n`,
    `no start\n${AURO_SECTION_END}\n`,
    `${AURO_SECTION_END}\n${AURO_SECTION_START}\n`,
    `${IMPORT_SECTION}${IMPORT_SECTION}`,
  ]) {
    assert.deepEqual(planClaudeMd(broken), {
      filename: "CLAUDE.md",
      action: "malformed",
      ownsFile: false,
    });
    assert.equal(planAgentsMd(broken, "# G\n").action, "malformed");
    assert.equal(removeSection(broken), "malformed");
  }
});

test("removeSection returns null for a file with no Auro section", () => {
  assert.equal(removeSection("# Team\n"), null);
});

test("planClaudeMd leaves a CLAUDE.md that already imports AGENTS.md on its own", () => {
  for (const existing of [
    CLAUDE_MD,
    "# Team\n@AGENTS.md\nMore.",
    "# Team\r\n  @./AGENTS.md  \r\n",
  ]) {
    assert.deepEqual(planClaudeMd(existing), {
      filename: "CLAUDE.md",
      action: "unchanged",
      ownsFile: false,
    });
  }
  // Its own section's import doesn't count: that's refreshed like any section.
  assert.equal(planClaudeMd(IMPORT_SECTION).action, "refresh");
});

test("hasAgentsImport needs the import on a line of its own", () => {
  assert.equal(hasAgentsImport("See @AGENTS.md for details."), false);
  assert.equal(hasAgentsImport("@AGENTS.md.bak"), false);
  assert.equal(hasAgentsImport("text\n@AGENTS.md"), true);
});

test("an AGENTS.md from a release before the section format is converted", () => {
  const legacy = `# Auro Design System — AI Assistant Grounding\n\n<!-- ${GROUNDING_MARKER}. Do not edit by hand. -->\n\nStale.\n`;
  assert.equal(isLegacyAgentsMd(legacy), true);
  const decision = planAgentsMd(legacy, "# Grounding\n");
  assert.equal(decision.action, "convert");
  assert.equal(decision.ownsFile, true);
  assert.equal(decision.contents, section("# Grounding\n"));
});

test("new output never carries the old marker that released --reset deletes on", () => {
  const generated = generateAgentsMd([]);
  assert.equal(isLegacyAgentsMd(generated), false);
  assert.equal(
    (planAgentsMd("# Team\n", generated).contents ?? "").includes(
      GROUNDING_MARKER,
    ),
    false,
  );
});

/** Create a symlink, or skip the test where the OS refuses (Windows). */
function trySymlink(t: TestContext, target: string, file: string): boolean {
  try {
    symlinkSync(target, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("this OS needs extra privileges to create symlinks");
      return false;
    }
    throw error;
  }
}

test("groundingFilesShareOneFile is false for two separate files or none", async (t) => {
  const cwd = await tempCwd(t);
  assert.equal(groundingFilesShareOneFile(cwd), false);
  writeFileSync(path.join(cwd, "AGENTS.md"), "a\n");
  writeFileSync(path.join(cwd, "CLAUDE.md"), "a\n");
  assert.equal(groundingFilesShareOneFile(cwd), false);
});

test("groundingFilesShareOneFile spots a symlink either way, even a dangling one", async (t) => {
  const cwd = await tempCwd(t);
  const claude = path.join(cwd, "CLAUDE.md");
  const agents = path.join(cwd, "AGENTS.md");
  if (!trySymlink(t, "AGENTS.md", claude)) {
    return;
  }
  assert.equal(groundingFilesShareOneFile(cwd), true, "dangling CLAUDE.md");
  writeFileSync(agents, "a\n");
  assert.equal(groundingFilesShareOneFile(cwd), true, "CLAUDE.md → AGENTS.md");

  rmSync(claude);
  rmSync(agents);
  writeFileSync(claude, "c\n");
  symlinkSync("CLAUDE.md", agents);
  assert.equal(groundingFilesShareOneFile(cwd), true, "AGENTS.md → CLAUDE.md");
});

test("groundingFilesShareOneFile spots a hard link", async (t) => {
  const cwd = await tempCwd(t);
  writeFileSync(path.join(cwd, "AGENTS.md"), "a\n");
  linkSync(path.join(cwd, "AGENTS.md"), path.join(cwd, "CLAUDE.md"));
  assert.equal(groundingFilesShareOneFile(cwd), true);
});
