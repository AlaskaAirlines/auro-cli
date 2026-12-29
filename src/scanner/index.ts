/**
 * Usage scanner for `auro update` (TRD §9): finds every place a project uses a
 * set of Auro packages — markup, script, CSS and CDN URLs — with exact spans,
 * `certain`/`inferred` confidence, and static/dynamic marking.
 *
 * Self-contained on purpose (TRD §9.2): no imports from the rest of the CLI,
 * so it can become its own package when the feature inventory needs it.
 *
 * Passes, because later ones depend on what earlier ones learn project-wide:
 *  1. imports, registrations (alias tags) and wrapper components
 *  2. markup (also collects element ids and `ref`/`bind:this` bindings)
 *  3. script, CSS and CDN URLs (DOM calls resolve through those ids and refs)
 */

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { findElements, findWrappers, scanMarkup } from "./markup.ts";
import {
  scanCdn,
  scanCss,
  scanImports,
  scanRegistrations,
  scanScript,
} from "./script.ts";
import { Source } from "./source.ts";
import type { ScanOptions, ScanResult, Usage, Wrapper } from "./types.ts";

export type * from "./types.ts";

const EXTENSIONS = new Set([
  "html",
  "htm",
  "cshtml",
  "razor",
  "aspx",
  "ascx",
  "master",
  "astro",
  "hbs",
  "njk",
  "ejs",
  "js",
  "mjs",
  "cjs",
  "ts",
  "mts",
  "cts",
  "jsx",
  "tsx",
  "svelte",
  "vue",
  "css",
  "scss",
  "sass",
  "less",
]);

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".output",
  ".cache",
  ".turbo",
  "vendor",
  "bower_components",
  "__mocks__",
]);

export function isScannable(file: string): boolean {
  const name = path.basename(file);
  if (/\.min\.(js|css)$|\.d\.ts$|\.map$/u.test(name)) {
    return false;
  }
  return EXTENSIONS.has(name.slice(name.lastIndexOf(".") + 1).toLowerCase());
}

export async function listProjectFiles(
  root: string,
  skip: string[] = [],
): Promise<string[]> {
  const skipped = new Set([...SKIP_DIRS, ...skip]);
  const files: string[] = [];
  async function walk(dir: string, prefix: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skipped.has(entry.name) && !entry.name.startsWith(".")) {
          await walk(path.join(dir, entry.name), relative);
        }
      } else if (entry.isFile() && isScannable(entry.name)) {
        files.push(relative);
      }
    }
  }
  await walk(root, "");
  return files.sort();
}

/** Scan files already in memory (tests and the evaluation use this). */
export function scanSources(
  sources: { file: string; text: string }[],
  options: ScanOptions,
  root = "",
): ScanResult {
  const files = sources.map(({ file, text }) => new Source(file, text));
  const tags = new Map<string, string>();
  for (const pkg of options.packages) {
    for (const tag of pkg.tags) {
      tags.set(tag, tag);
    }
  }
  const aliases: Record<string, string> = { ...options.aliases };
  for (const [alias, tag] of Object.entries(aliases)) {
    tags.set(alias, tag);
  }
  const usages: Usage[] = [];

  // Pass 1: imports, registrations, wrappers.
  for (const source of files) {
    const imports = scanImports(source, options.packages);
    usages.push(...imports.usages);
    const registrations = scanRegistrations(
      source,
      imports.names,
      options.packages,
    );
    usages.push(...registrations.usages);
    for (const [alias, tag] of registrations.aliases) {
      aliases[alias] = tag;
      tags.set(alias, tag);
    }
  }
  const wrappers = new Map<string, Wrapper>();
  for (const source of files) {
    for (const wrapper of findWrappers(source, tags)) {
      wrappers.set(wrapper.component, wrapper);
    }
  }

  // Pass 2: markup.
  const ids = new Map<string, string>();
  const refsByFile = new Map<Source, Map<string, string>>();
  const usesTag = new Map<Source, boolean>();
  for (const source of files) {
    if (source.flavour === "css") {
      continue;
    }
    const refs = new Map<string, string>();
    const found = scanMarkup(source, { tags, wrappers, refs, ids });
    usages.push(...found);
    refsByFile.set(source, refs);
    usesTag.set(
      source,
      found.length > 0 ||
        [...tags.keys()].some((tag) => source.code.includes(tag)) ||
        usages.some(
          (usage) => usage.file === source.file && usage.kind === "import",
        ),
    );
  }

  // Pass 3: script, CSS, CDN.
  const cssProperties = new Set(options.cssProperties ?? []);
  for (const source of files) {
    const fileUsesTag =
      usesTag.get(source) ??
      [...tags.keys()].some((tag) => source.code.includes(tag));
    if (source.flavour !== "css") {
      usages.push(
        ...scanScript(source, {
          packages: options.packages,
          tags,
          refs: refsByFile.get(source) ?? new Map(),
          ids,
          usesTag: fileUsesTag,
        }),
      );
    }
    usages.push(...scanCss(source, tags, cssProperties, fileUsesTag));
    usages.push(...scanCdn(source, options.packages));
  }

  usages.sort((a, b) =>
    a.file === b.file
      ? a.start - b.start || a.end - b.end
      : a.file < b.file
        ? -1
        : 1,
  );
  return {
    root,
    files: files.map((source) => source.file),
    usages: dedupe(usages),
    aliases,
    wrappers: [...wrappers.values()],
  };
}

/** The same span and meaning found twice (e.g. two passes) is one usage. */
function dedupe(usages: Usage[]): Usage[] {
  const seen = new Set<string>();
  return usages.filter((usage) => {
    const key = `${usage.file}:${usage.start}:${usage.end}:${usage.kind}:${usage.name}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export async function scanProject(
  root: string,
  options: ScanOptions,
): Promise<ScanResult> {
  const files = await listProjectFiles(root, options.skip);
  const sources = await Promise.all(
    files.map(async (file) => ({
      file,
      text: await readFile(path.join(root, file), "utf8"),
    })),
  );
  return scanSources(sources, options, root);
}

export { findElements };
