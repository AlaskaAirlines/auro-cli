/**
 * Decide which TypeScript config file should carry the framework-types `include`
 * entry. The write (./write.ts), verify (./verify.ts), and reset (../reset.ts)
 * sides all resolve through here so they always agree on the file.
 *
 * The common case is a single root config: the first of `tsconfig.json` /
 * `jsconfig.json` that exists (TypeScript ignores `jsconfig.json` when a
 * `tsconfig.json` is present). That root is the target.
 *
 * The special case is a **solution-style** root, the layout Vite's `react-ts` and
 * `svelte-ts` templates use: the root compiles nothing itself (`files: []`) and
 * only lists `references` to other configs (`tsconfig.app.json` for the app
 * source, `tsconfig.node.json` for `vite.config.ts`). An `include` added to that
 * root breaks `tsc -b` (TS6306/TS6310) and never reaches the app's program, so the
 * entry has to go into the referenced config that covers the app source instead.
 * When no single referenced config clearly covers it, the entry isn't added
 * anywhere and the caller warns with the manual step (the write side still removes
 * an entry an earlier run left on the solution root, since it breaks `tsc -b`) — unless a root-level referenced config
 * already lists the entry (the developer did the manual step on an earlier run),
 * in which case that config is the target and there is nothing left to do.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { type ParseError, parse as parseJsonc } from "jsonc-parser";
import {
  TSCONFIG_INCLUDE_ENTRY,
  TSCONFIG_INCLUDE_KEY,
} from "#init/editors/layout.js";

/** Root config filenames, in precedence order. */
export const ROOT_TS_CONFIGS = ["tsconfig.json", "jsconfig.json"] as const;

/** The directory whose files a referenced config must include to count as the app config. */
const APP_SOURCE_DIR = "src";

/** Where the framework-types `include` entry belongs, as resolved from disk. */
export interface TsProgramConfig {
  /**
   * Project-root-relative name of the root config (the first of
   * {@link ROOT_TS_CONFIGS} that exists), or `null` when there is none — the
   * default include glob then already covers `auro-types/`.
   */
  rootRel: string | null;
  /** True when the root only references other configs and compiles nothing itself. */
  solutionStyle: boolean;
  /**
   * Root-relative names of the configs a solution-style root references that sit
   * in the project root (empty otherwise). Reset scans all of them.
   */
  referencedRels: string[];
  /**
   * The config whose `include` should carry the entry: the root itself, or for a
   * solution-style root the one referenced config covering the app source — or,
   * when no single one covers it, the root-level referenced config that already
   * lists the entry (wired by hand). `null` when there is no config, or when
   * {@link unresolved} is set.
   */
  targetRel: string | null;
  /**
   * Set when the root is solution-style but no single referenced config could be
   * picked. A complete warning, including the manual step; nothing is edited.
   */
  unresolved?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse a JSONC config, or `null` when it can't be read or isn't a JSON object. */
function readConfig(absolute: string): Record<string, unknown> | null {
  let raw: string;
  try {
    raw = readFileSync(absolute, "utf-8");
  } catch {
    return null;
  }
  const errors: ParseError[] = [];
  const data = parseJsonc(raw, errors, { allowTrailingComma: true });
  return errors.length === 0 && isPlainObject(data) ? data : null;
}

/** True when `value` is an array with no entries other than the Auro entry. */
function isEmptyIgnoringAuroEntry(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every((entry) => entry === TSCONFIG_INCLUDE_ENTRY)
  );
}

/**
 * True when the config compiles nothing itself and only points at other configs:
 * a non-empty `references` array, `files` absent or `[]`, `include` absent or `[]`,
 * and at least one of the two set (with both absent, the default glob applies and
 * the root compiles everything). An `include` holding only the Auro entry still
 * counts as empty, so a root an earlier `auro init` wrongly edited is recognised
 * and repaired.
 */
export function isSolutionStyle(data: Record<string, unknown>): boolean {
  const { references, files } = data;
  const include = data[TSCONFIG_INCLUDE_KEY];
  if (!Array.isArray(references) || references.length === 0) {
    return false;
  }
  if (files === undefined && include === undefined) {
    return false;
  }
  const filesEmpty = files === undefined || isEmptyIgnoringAuroEntry(files);
  const includeEmpty =
    include === undefined || isEmptyIgnoringAuroEntry(include);
  return filesEmpty && includeEmpty;
}

/** True when the config's `include` array lists the framework-types entry. */
function includesAuroEntry(data: Record<string, unknown> | null): boolean {
  const include = data?.[TSCONFIG_INCLUDE_KEY];
  return Array.isArray(include) && include.includes(TSCONFIG_INCLUDE_ENTRY);
}

/** Normalise an include/files entry to forward slashes without a leading `./`. */
function normaliseEntry(entry: string): string {
  return entry.replace(/\\/gu, "/").replace(/^(\.\/)+/u, "");
}

/**
 * True when the config's program covers the app source dir: an `include` or
 * `files` entry under `src/`, or neither key set (the default glob covers
 * everything next to the config).
 */
function coversAppSource(data: Record<string, unknown>): boolean {
  const include = data[TSCONFIG_INCLUDE_KEY];
  const { files } = data;
  if (include === undefined && files === undefined) {
    return true;
  }
  const entries = [
    ...(Array.isArray(include) ? include : []),
    ...(Array.isArray(files) ? files : []),
  ];
  return entries.some((entry) => {
    if (typeof entry !== "string") {
      return false;
    }
    const normalised = normaliseEntry(entry);
    return (
      normalised === APP_SOURCE_DIR ||
      normalised.startsWith(`${APP_SOURCE_DIR}/`)
    );
  });
}

/**
 * The project-root-relative config names a solution-style root references,
 * keeping only the ones in the project root itself. A config in a subdirectory
 * resolves `include` entries relative to that directory, so a bare `auro-types`
 * entry there would point at the wrong place.
 */
function rootLevelReferences(
  cwd: string,
  references: unknown[],
): { rootLevel: string[]; elsewhere: string[] } {
  const rootLevel: string[] = [];
  const elsewhere: string[] = [];
  for (const reference of references) {
    if (!isPlainObject(reference) || typeof reference.path !== "string") {
      continue;
    }
    const resolved = path.resolve(cwd, reference.path);
    const configAbs = resolved.endsWith(".json")
      ? resolved
      : path.join(resolved, "tsconfig.json");
    const rel = path.relative(cwd, configAbs).split(path.sep).join("/");
    if (path.dirname(configAbs) === path.resolve(cwd)) {
      if (!rootLevel.includes(rel)) {
        rootLevel.push(rel);
      }
    } else {
      elsewhere.push(rel);
    }
  }
  return { rootLevel, elsewhere };
}

/** Format a list of config names for a warning: `a`, `a or b`, `a, b, or c`. */
function orList(names: string[]): string {
  if (names.length <= 2) {
    return names.join(" or ");
  }
  return `${names.slice(0, -1).join(", ")}, or ${names[names.length - 1]}`;
}

/**
 * Resolve which config carries the framework-types `include` entry for the
 * project at `cwd`. Read-only.
 */
export function resolveTsProgramConfig(cwd: string): TsProgramConfig {
  const rootRel =
    ROOT_TS_CONFIGS.find((rel) => existsSync(path.join(cwd, rel))) ?? null;
  if (rootRel === null) {
    return {
      rootRel,
      solutionStyle: false,
      referencedRels: [],
      targetRel: null,
    };
  }

  // An unparseable root is still the target: the merge refuses it with its own
  // warning, same as before.
  const root = readConfig(path.join(cwd, rootRel));
  if (root === null || !isSolutionStyle(root)) {
    return {
      rootRel,
      solutionStyle: false,
      referencedRels: [],
      targetRel: rootRel,
    };
  }

  const { rootLevel, elsewhere } = rootLevelReferences(
    cwd,
    root.references as unknown[],
  );
  const covering = rootLevel.filter((rel) => {
    const data = readConfig(path.join(cwd, rel));
    return data !== null && coversAppSource(data);
  });

  if (covering.length === 1) {
    return {
      rootRel,
      solutionStyle: true,
      referencedRels: rootLevel,
      targetRel: covering[0],
    };
  }

  // No single config was picked, but the developer may already have followed the
  // manual step below on an earlier run. Treat the config they wired as the
  // target, so the write side's merge is a no-op and verify finds the entry,
  // instead of repeating the warning on every run.
  const handWired = rootLevel.find((rel) =>
    includesAuroEntry(readConfig(path.join(cwd, rel))),
  );
  if (handWired !== undefined) {
    return {
      rootRel,
      solutionStyle: true,
      referencedRels: rootLevel,
      targetRel: handWired,
    };
  }

  const manual = `Add "${TSCONFIG_INCLUDE_ENTRY}" to "${TSCONFIG_INCLUDE_KEY}" in the config that compiles your app code by hand`;
  let unresolved: string;
  if (covering.length > 1) {
    unresolved = `${rootRel} only references other configs, and more than one of them includes ${APP_SOURCE_DIR}/ (${covering.join(", ")}) — leaving them untouched. ${manual} (one of ${orList(covering)}).`;
  } else {
    const candidates = [...rootLevel, ...elsewhere];
    const hint =
      candidates.length > 0
        ? ` (one of ${orList(candidates)}; for a config outside the project root, use the path from that config to ${TSCONFIG_INCLUDE_ENTRY}/)`
        : "";
    unresolved = `${rootRel} only references other configs, and none of them in the project root includes ${APP_SOURCE_DIR}/ — leaving them untouched. ${manual}${hint}.`;
  }
  return {
    rootRel,
    solutionStyle: true,
    referencedRels: rootLevel,
    targetRel: null,
    unresolved,
  };
}
