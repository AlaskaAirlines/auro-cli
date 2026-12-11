/**
 * Teardown for `auro init --reset`: reverse everything a previous `auro init`
 * run produced. Two phases so the command can show an accurate confirm list
 * before touching disk (mirroring registry.ts's plan/apply split):
 *
 *  - {@link planReset}: READ-ONLY. Stats each known artifact path, signature-
 *    guards the CLI config so an unrelated file is never deleted, and computes
 *    the un-merges: the two configs (`.vscode/settings.json`,
 *    `tsconfig.json`/`jsconfig.json`, or the configs a solution-style root
 *    references), plus the Auro section init added to
 *    `AGENTS.md` and `CLAUDE.md`. A grounding file is removed only when nothing
 *    but Auro's content is left in it.
 *  - {@link applyReset}: the only mutating step. Delete the guarded files, write
 *    the un-merged configs, prune the now-empty `auro-types/` and `.vscode/` dirs.
 *
 * Sweeps the frozen artifact paths directly (layout constants) rather than
 * trusting `auro.config.json`, so a reset still works when that file was deleted
 * or corrupted. Deliberately does NOT reverse the one-way `auro-formkit`
 * migration codemod, which edits package.json and import specifiers and isn't
 * safely reversible; the command notes this rather than guessing.
 *
 * @see docs/pt-m2-completion-plan.md and the `auro init` inventory in the
 *   `--reset` plan.
 */

import {
  existsSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import { CONFIG_FILENAME } from "#init/config.js";
import {
  CSS_SNIPPETS_PATH,
  ELEMENT_TYPES_PATH,
  FRAMEWORK_TYPES_DIR,
  HTML_CUSTOM_DATA_PATH,
  JSX_TYPES_PATH,
  SVELTE_TYPES_PATH,
  VSCODE_DIR,
  VSCODE_SETTINGS_FILENAME,
} from "#init/editors/layout.js";
import {
  type MergeResult,
  unmergeTsconfigInclude,
  unmergeVsCodeSettings,
} from "#init/editors/settings.js";
import { resolveTsProgramConfig } from "#init/editors/tsProgramConfig.js";
import {
  groundingFilesShareOneFile,
  isLegacyAgentsMd,
  removeSection,
} from "#init/groundingMerge.js";
import { AGENTS_FILENAME, CLAUDE_FILENAME, CLAUDE_MD } from "#init/layout.js";
import { loadConfig, RegistryError } from "#init/registry.js";

/** A generated file that exists but did not pass its signature guard. */
export interface SkippedFile {
  /** Project-root-relative path (forward slashes). */
  path: string;
  /** Why it was left in place (shown to the user). */
  reason: string;
}

/** An un-merge to apply to one existing config file. */
interface ConfigUnmerge {
  /** Project-root-relative path (forward slashes). */
  path: string;
  /** The un-merge result (contents to write when `changed`). */
  result: MergeResult;
}

/** The read-only plan of what a reset will remove and un-merge. */
export interface ResetPlan {
  /** Root-relative paths that exist and passed their guard — safe to delete. */
  filesToRemove: string[];
  /** Files that exist but were left in place (failed a signature/parse guard). */
  filesToSkip: SkippedFile[];
  /** Config un-merges that actually change a file (only `changed` results). */
  unmerges: ConfigUnmerge[];
  /** Warnings from an un-merge that had to be skipped (unparseable config). */
  warnings: string[];
  /** Dirs to remove if empty after file removal, most-nested first. */
  dirsToPrune: string[];
}

/** What {@link applyReset} actually did. */
export interface ResetReport {
  /** Root-relative paths removed. */
  removed: string[];
  /** Root-relative config paths whose Auro entry was un-merged. */
  unmerged: string[];
  /** Root-relative dirs pruned because they were left empty. */
  prunedDirs: string[];
  /** Files left in place (carried through from the plan). */
  skipped: SkippedFile[];
  /** Advisory warnings (carried from the plan). */
  warnings: string[];
}

/** Absolute path for a forward-slash, root-relative artifact path. */
function toAbsolute(cwd: string, rel: string): string {
  return path.join(cwd, ...rel.split("/"));
}

/** True when `source` is JSONC for an object with no keys (`{}`, comments aside). */
function isEmptyObject(source: string): boolean {
  const data = parseJsonc(source, [], { allowTrailingComma: true }) as unknown;
  return (
    typeof data === "object" &&
    data !== null &&
    !Array.isArray(data) &&
    Object.keys(data).length === 0
  );
}

/**
 * True when `source` contains a JSONC comment. Only used on content already known
 * to parse to an empty object — with no string values left, a bare `//` or `/*`
 * can only start a comment, so this needs no string-aware scan.
 */
function hasComments(source: string): boolean {
  return source.includes("//") || source.includes("/*");
}

/** Read a file as UTF-8, or `null` when it does not exist. */
function readOrNull(absolute: string): string | null {
  try {
    return readFileSync(absolute, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/**
 * Editor artifacts carry unambiguous Auro-namespaced names, so their mere
 * presence is enough to remove them — no content signature needed.
 */
const UNCONDITIONAL_ARTIFACTS = [
  HTML_CUSTOM_DATA_PATH,
  CSS_SNIPPETS_PATH,
  JSX_TYPES_PATH,
  SVELTE_TYPES_PATH,
  ELEMENT_TYPES_PATH,
] as const;

/** Why a grounding file with broken section markers is left alone. */
const MALFORMED_SECTION_REASON =
  "its `auro-init` section markers are incomplete or repeated";

/**
 * Plan the reset of one grounding file: take its Auro section back out, or
 * remove the whole file when nothing else is left or `isWholeFile` recognizes a
 * file from a release before the section format. A file with no section is the
 * team's and isn't listed. Returns true when the file is removed.
 */
function planGroundingReset(
  rel: string,
  contents: string,
  isWholeFile: (contents: string) => boolean,
  plan: Pick<ResetPlan, "filesToRemove" | "filesToSkip" | "unmerges">,
): boolean {
  const rest = removeSection(contents);
  if (rest === "malformed") {
    plan.filesToSkip.push({ path: rel, reason: MALFORMED_SECTION_REASON });
    return false;
  }
  if (rest === "" || (rest === null && isWholeFile(contents))) {
    plan.filesToRemove.push(rel);
    return true;
  }
  if (rest !== null) {
    plan.unmerges.push({
      path: rel,
      result: { contents: rest, changed: true },
    });
  }
  return false;
}

/**
 * Plan a reset for `cwd` without touching disk. Sweeps every known artifact
 * path, signature-guards the grounding files and the CLI config, and computes
 * the un-merges (the two configs, plus the Auro section in `AGENTS.md` and
 * `CLAUDE.md`) against their current contents. When `CLAUDE.md` and `AGENTS.md`
 * are one file (a symlink either way, or a hard link), it's reset once through
 * the `AGENTS.md` name, and both names go when nothing else is left.
 */
export function planReset(cwd: string): ResetPlan {
  const filesToRemove: string[] = [];
  const filesToSkip: SkippedFile[] = [];
  const warnings: string[] = [];
  const unmerges: ConfigUnmerge[] = [];
  const groundingPlan = { filesToRemove, filesToSkip, unmerges };

  // Grounding files: only the Auro section init added is removed, so the team's
  // own content is never touched.
  const agentsContents = readOrNull(toAbsolute(cwd, AGENTS_FILENAME));
  const agentsRemoved =
    agentsContents !== null &&
    planGroundingReset(
      AGENTS_FILENAME,
      agentsContents,
      isLegacyAgentsMd,
      groundingPlan,
    );
  const claudeContents = readOrNull(toAbsolute(cwd, CLAUDE_FILENAME));
  if (claudeContents !== null) {
    // Two names for one file read the same. Checking that too means a false
    // link match can never get a hand-written CLAUDE.md deleted.
    if (groundingFilesShareOneFile(cwd) && claudeContents === agentsContents) {
      // The AGENTS.md entry already resets the shared file. When that removes
      // it, remove the CLAUDE.md name too, or a hard link would keep it.
      if (agentsRemoved) {
        filesToRemove.push(CLAUDE_FILENAME);
      }
    } else {
      // A bare `@AGENTS.md` file from a release before the section format goes
      // only with the AGENTS.md it imports, so a team's own import stays.
      planGroundingReset(
        CLAUDE_FILENAME,
        claudeContents,
        (contents) => agentsRemoved && contents.trim() === CLAUDE_MD.trim(),
        groundingPlan,
      );
    }
  }

  // auro.config.json — remove only when it parses as our config; a malformed or
  // unsupported-version file is surfaced, not nuked (it may not be ours).
  if (existsSync(toAbsolute(cwd, CONFIG_FILENAME))) {
    try {
      if (loadConfig(cwd)) {
        filesToRemove.push(CONFIG_FILENAME);
      }
    } catch (error) {
      const reason =
        error instanceof RegistryError ? error.message : String(error);
      filesToSkip.push({ path: CONFIG_FILENAME, reason });
    }
  }

  // Editor artifacts — unambiguous names, remove when present.
  for (const rel of UNCONDITIONAL_ARTIFACTS) {
    if (existsSync(toAbsolute(cwd, rel))) {
      filesToRemove.push(rel);
    }
  }

  // Config un-merges. settings.json is standalone; the TS include lives in the
  // config `resolveTsProgramConfig` picks (shared with the write side).
  const settingsRel = `${VSCODE_DIR}/${VSCODE_SETTINGS_FILENAME}`;
  const settingsContents = readOrNull(toAbsolute(cwd, settingsRel));
  if (settingsContents !== null) {
    const result = unmergeVsCodeSettings(settingsContents);
    if (result.warning) {
      warnings.push(result.warning);
    } else if (result.changed) {
      // Removing our entry emptied the object → the file held only our entry, so
      // `auro init` created it. Delete it (a faithful teardown, and so the
      // `.vscode/` prune below can reclaim a now-empty dir) rather than leaving a
      // stray `{}` that a later run only survives on by accident — UNLESS the file
      // still carries user comments, which deletion would silently discard. In
      // that case keep the file and just write back the emptied object.
      if (isEmptyObject(result.contents) && !hasComments(result.contents)) {
        filesToRemove.push(settingsRel);
      } else {
        unmerges.push({ path: settingsRel, result });
      }
    }
  }
  // The root config always, plus — for a solution-style root like Vite's — every
  // root-level config it references, since that is where the entry belongs (and
  // a hand-wired one after an "ambiguous" warning should go too).
  const tsProgram = resolveTsProgramConfig(cwd);
  const tsConfigRels =
    tsProgram.rootRel === null
      ? []
      : [tsProgram.rootRel, ...tsProgram.referencedRels];
  for (const configRel of tsConfigRels) {
    const contents = readOrNull(toAbsolute(cwd, configRel));
    if (contents === null) {
      continue;
    }
    const result = unmergeTsconfigInclude(contents, undefined, configRel);
    if (result.warning) {
      warnings.push(result.warning);
    } else if (result.changed) {
      unmerges.push({ path: configRel, result });
    }
  }

  return {
    filesToRemove,
    filesToSkip,
    unmerges,
    warnings,
    dirsToPrune: [FRAMEWORK_TYPES_DIR, VSCODE_DIR],
  };
}

/** True when the directory exists and holds no entries. */
function isEmptyDir(absolute: string): boolean {
  try {
    return readdirSync(absolute).length === 0;
  } catch {
    return false;
  }
}

/**
 * Execute a {@link planReset} result: delete the guarded files, write the
 * un-merged configs, and prune the artifact dirs left empty. Idempotent — a
 * second run over an already-clean project removes nothing.
 */
export function applyReset(cwd: string, plan: ResetPlan): ResetReport {
  const removed: string[] = [];
  for (const rel of plan.filesToRemove) {
    rmSync(toAbsolute(cwd, rel), { force: true });
    removed.push(rel);
  }

  const unmerged: string[] = [];
  for (const { path: rel, result } of plan.unmerges) {
    writeFileSync(toAbsolute(cwd, rel), result.contents, "utf-8");
    unmerged.push(rel);
  }

  const prunedDirs: string[] = [];
  for (const rel of plan.dirsToPrune) {
    const absolute = toAbsolute(cwd, rel);
    if (isEmptyDir(absolute)) {
      rmdirSync(absolute);
      prunedDirs.push(rel);
    }
  }

  return {
    removed,
    unmerged,
    prunedDirs,
    skipped: plan.filesToSkip,
    warnings: plan.warnings,
  };
}
