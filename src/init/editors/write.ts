/**
 * Orchestration seam for the editor-IntelliSense targets: given the resolved
 * component set, the tag map, and the settled per-target selection, build the
 * enabled artifacts, write them under the project root, and merge their wiring
 * into `.vscode/settings.json` / `tsconfig.json`. Returns a report the command
 * turns into its success summary and stderr warnings.
 *
 * This is the "impure" bookend to the pure per-target builders
 * (./htmlCustomData.ts, ./jsxTypes.ts, ./svelteTypes.ts) and the pure config
 * merges (./settings.ts): those decide *what* the files should contain; this
 * module decides *where* they land and *whether* a merge is safe, doing the actual
 * `mkdir`/`writeFile`/`readFile`. Every merge is non-destructive and idempotent
 * (see ./settings.ts); a merge that can't be applied cleanly degrades to a warning
 * carrying the manual one-liner, and the artifact is still written regardless.
 *
 * @see docs/pt-m2-completion-plan.md → "Frozen decisions → Artifact locations +
 *   editor wiring / settings.json merge / tsconfig four-branch tree" and
 *   build-order step 3.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { buildCssSnippets } from "#init/editors/cssSnippets.js";
import type { EditorSelection } from "#init/editors/detect.js";
import { buildElementTypes } from "#init/editors/elementTypes.js";
import { buildHtmlCustomData } from "#init/editors/htmlCustomData.js";
import { buildJsxTypes } from "#init/editors/jsxTypes.js";
import {
  HTML_CUSTOM_DATA_SETTINGS_ENTRY,
  HTML_CUSTOM_DATA_SETTINGS_KEY,
  TSCONFIG_INCLUDE_ENTRY,
  TSCONFIG_INCLUDE_KEY,
  VSCODE_DIR,
  VSCODE_SETTINGS_FILENAME,
} from "#init/editors/layout.js";
import type { EditorArtifact } from "#init/editors/manifest.js";
import {
  mergeTsconfigInclude,
  mergeVsCodeSettings,
  unmergeTsconfigInclude,
} from "#init/editors/settings.js";
import { buildSvelteTypes } from "#init/editors/svelteTypes.js";
import { resolveTsProgramConfig } from "#init/editors/tsProgramConfig.js";
import type { ResolvedComponent } from "#init/resolver.js";

/** Outcome of writing the enabled editor artifacts and wiring. */
export interface EditorWriteReport {
  /**
   * Project-root-relative paths of the files created or updated (artifacts plus
   * any settings/tsconfig files a merge actually changed), in write order — the
   * command lists these in its success message.
   */
  written: string[];
  /**
   * Advisory warnings for merges that were skipped (unparseable file, or the
   * target key held an unexpected type). Each already includes the manual wiring
   * one-liner; the command prints them on stderr. The artifact itself is still
   * written, so IntelliSense works once the consumer adds the line by hand.
   */
  warnings: string[];
}

/** Absolute path for an artifact's forward-slash, root-relative `filename`. */
function toAbsolute(cwd: string, filename: string): string {
  return path.join(cwd, ...filename.split("/"));
}

/** Write one artifact, creating its parent directory if needed. */
async function writeArtifact(
  cwd: string,
  artifact: EditorArtifact,
): Promise<string> {
  const absolute = toAbsolute(cwd, artifact.filename);
  await fs.mkdir(path.dirname(absolute), { recursive: true });
  await fs.writeFile(absolute, artifact.contents, "utf-8");
  return artifact.filename;
}

/** Read a file, or `""` when it does not exist (any other error propagates). */
async function readOrEmpty(absolute: string): Promise<string> {
  try {
    return await fs.readFile(absolute, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

/**
 * Build, write, and wire every **enabled** editor target. Disabled targets are
 * skipped entirely — no artifact, no directory, no merge (so `init` never creates
 * `.vscode/` or `auro-types/` for a target the consumer turned off). The tsconfig
 * merge runs once when either the JSX or Svelte target is on, and only when a
 * `tsconfig.json` (or its JS-project `jsconfig.json` variant) already exists
 * (absent → the default program glob already picks up the non-dotted
 * `auro-types/`, so there is nothing to wire). A solution-style root that only
 * references other configs is never given the entry; it goes into the
 * referenced config that covers `src/` (see ./tsProgramConfig.ts).
 */
export async function writeEditorArtifacts(
  cwd: string,
  components: readonly ResolvedComponent[],
  resolvedTags: ReadonlyMap<string, string>,
  selection: EditorSelection,
): Promise<EditorWriteReport> {
  const written: string[] = [];
  const warnings: string[] = [];

  if (selection.vscode) {
    written.push(
      await writeArtifact(cwd, buildHtmlCustomData(components, resolvedTags)),
    );

    // Register the custom-data file in .vscode/settings.json (created if absent).
    const settingsRel = `${VSCODE_DIR}/${VSCODE_SETTINGS_FILENAME}`;
    const settingsAbs = toAbsolute(cwd, settingsRel);
    const merged = mergeVsCodeSettings(await readOrEmpty(settingsAbs));
    if (merged.warning) {
      warnings.push(
        `${merged.warning} Add "${HTML_CUSTOM_DATA_SETTINGS_ENTRY}" to "${HTML_CUSTOM_DATA_SETTINGS_KEY}" in ${settingsRel} by hand.`,
      );
    } else if (merged.changed) {
      await fs.mkdir(path.dirname(settingsAbs), { recursive: true });
      await fs.writeFile(settingsAbs, merged.contents, "utf-8");
      written.push(settingsRel);
    }
  }

  if (selection.jsx) {
    written.push(
      await writeArtifact(cwd, buildJsxTypes(components, resolvedTags)),
    );
  }

  if (selection.svelte) {
    written.push(
      await writeArtifact(cwd, buildSvelteTypes(components, resolvedTags)),
    );
  }

  // Either target wires auro-types/ into the TypeScript program, so the
  // element types (HTMLElementTagNameMap) ride along with whichever is on.
  if (selection.jsx || selection.svelte) {
    const artifact = buildElementTypes(components, resolvedTags);
    if (artifact) {
      written.push(await writeArtifact(cwd, artifact));
    }
  }

  // CSS `::part()` snippets are write-only: VS Code auto-discovers the
  // `.code-snippets` file, so there is no settings/tsconfig merge. The builder
  // returns null when no installed component exposes any cssParts — nothing to
  // write then, so the artifact (and `.vscode/`) is never created for it.
  if (selection.cssSnippets) {
    const artifact = buildCssSnippets(components, resolvedTags);
    if (artifact) {
      written.push(await writeArtifact(cwd, artifact));
    }
  }

  // A single config wiring covers both TS-consuming targets. See
  // ./tsProgramConfig.ts for which file that is: the root tsconfig.json (or
  // jsconfig.json), or for a solution-style root like Vite's the referenced config
  // that covers src/. No config at all is the "default glob covers the non-dotted
  // auro-types/" branch, so there is nothing to wire.
  if (selection.jsx || selection.svelte) {
    const resolved = resolveTsProgramConfig(cwd);
    if (resolved.solutionStyle && resolved.rootRel !== null) {
      // An earlier `auro init` added the entry to the solution-style root, which
      // breaks `tsc -b`. Take it back out; the root is otherwise left alone.
      await repairSolutionRoot(cwd, resolved.rootRel, written, warnings);
    }
    if (resolved.unresolved) {
      warnings.push(resolved.unresolved);
    } else if (resolved.targetRel !== null) {
      const configRel = resolved.targetRel;
      const configAbs = toAbsolute(cwd, configRel);
      const merged = mergeTsconfigInclude(
        await readOrEmpty(configAbs),
        TSCONFIG_INCLUDE_ENTRY,
        configRel,
      );
      if (merged.warning) {
        warnings.push(
          `${merged.warning} Add "${TSCONFIG_INCLUDE_ENTRY}" to "${TSCONFIG_INCLUDE_KEY}" in ${configRel} by hand.`,
        );
      } else if (merged.changed) {
        await fs.writeFile(configAbs, merged.contents, "utf-8");
        written.push(configRel);
      }
    }
  }

  return { written, warnings };
}

/**
 * Remove the framework-types entry from a solution-style root config, where an
 * earlier `auro init` put it by mistake. A no-op when the entry isn't there.
 */
async function repairSolutionRoot(
  cwd: string,
  rootRel: string,
  written: string[],
  warnings: string[],
): Promise<void> {
  const rootAbs = toAbsolute(cwd, rootRel);
  const result = unmergeTsconfigInclude(
    await readOrEmpty(rootAbs),
    TSCONFIG_INCLUDE_ENTRY,
    rootRel,
  );
  if (result.warning) {
    warnings.push(result.warning);
  } else if (result.changed) {
    await fs.writeFile(rootAbs, result.contents, "utf-8");
    written.push(rootRel);
  }
}
