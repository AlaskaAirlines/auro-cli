/**
 * Detect what `auro update` works on (`auro update` TRD §7.1): the project's
 * Auro dependencies, the version of each that's installed, and the tag aliases
 * `auro init` recorded in `auro.config.json`.
 *
 * Scope: `update` runs after `auro init`, on an npm-installed project. CDN-only
 * pages and multi-package workspaces are out of scope for this prototype.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

export interface InstalledPackage {
  name: string;
  /** The range in `package.json`. */
  range: string;
  /** The installed version, from `node_modules` or the lockfile. */
  installed?: string;
  installedFrom?: "node_modules" | "package-lock.json";
}

export interface ProjectInfo {
  root: string;
  packages: InstalledPackage[];
  /** `auro.config.json` was found, i.e. `auro init` has run. */
  initialised: boolean;
  /** Default prefix and per-tag overrides from `auro.config.json`. */
  prefix: { default: string; overrides: Record<string, string> };
}

const SCOPES = ["@aurodesignsystem/", "@alaskaairux/"];

async function readJson(
  file: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
}

export async function detectProject(root: string): Promise<ProjectInfo> {
  const manifest = (await readJson(path.join(root, "package.json"))) ?? {};
  const ranges: Record<string, string> = {};
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    const deps = (manifest[field] ?? {}) as Record<string, string>;
    for (const [name, range] of Object.entries(deps)) {
      if (SCOPES.some((scope) => name.startsWith(scope)) && !(name in ranges)) {
        ranges[name] = range;
      }
    }
  }

  const lock = (await readJson(path.join(root, "package-lock.json"))) as
    | { packages?: Record<string, { version?: string }> }
    | undefined;
  const packages: InstalledPackage[] = [];
  for (const [name, range] of Object.entries(ranges)) {
    const installedManifest = await readJson(
      path.join(root, "node_modules", ...name.split("/"), "package.json"),
    );
    const fromModules = installedManifest?.version as string | undefined;
    const fromLock = lock?.packages?.[`node_modules/${name}`]?.version;
    packages.push({
      name,
      range,
      installed: fromModules ?? fromLock,
      installedFrom: fromModules
        ? "node_modules"
        : fromLock
          ? "package-lock.json"
          : undefined,
    });
  }

  const configFile = path.join(root, "auro.config.json");
  const config = (await readJson(configFile)) as
    | {
        init?: {
          prefix?: { default?: string; overrides?: Record<string, string> };
        };
      }
    | undefined;
  return {
    root,
    packages: packages.sort((a, b) => a.name.localeCompare(b.name)),
    initialised: existsSync(configFile),
    prefix: {
      default: config?.init?.prefix?.default ?? "",
      overrides: config?.init?.prefix?.overrides ?? {},
    },
  };
}

/**
 * Custom tag → canonical tag, the way `auro init` resolves them: an override
 * wins; otherwise a non-empty default prefix replaces `auro-`
 * (`legacy-` turns `auro-input` into `legacy-input`).
 */
export function aliasesFor(
  tags: string[],
  prefix: ProjectInfo["prefix"],
): Record<string, string> {
  const aliases: Record<string, string> = {};
  for (const tag of tags) {
    const custom =
      prefix.overrides[tag] ??
      (prefix.default && prefix.default !== "auro-"
        ? `${prefix.default}${tag.replace(/^auro-/u, "")}`
        : undefined);
    if (custom && custom !== tag) {
      aliases[custom] = tag;
    }
  }
  return aliases;
}
