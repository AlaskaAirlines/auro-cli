/**
 * Decide how `auro init` lands each grounding file on a project that may already
 * have its own `CLAUDE.md` or `AGENTS.md`, and how `--reset` takes it back out.
 * The planners are pure: each takes the file's current contents (or `null` when
 * absent) and returns what to write, so the command owns the disk I/O. The one
 * disk check, {@link groundingFilesShareOneFile}, is shared by `init` and
 * `--reset`.
 *
 * Both files get the same treatment. Init never replaces a team's content: it
 * adds an Auro section, fenced by {@link AURO_SECTION_START} and
 * {@link AURO_SECTION_END}, after a blank line at the end of the file. A re-run
 * replaces only what's between the markers, wherever the section sits, and
 * `--reset` removes the section and the blank line init added, so the file is
 * back to what it was. A missing file is created holding only the section, so
 * `--reset` deletes it again.
 *
 * - `AGENTS.md`'s section holds the generated grounding. A file from a release
 *   before the section format (it carries {@link GROUNDING_MARKER} and no
 *   markers) was entirely generated, so init converts it to a file holding only
 *   the section.
 * - `CLAUDE.md`'s section holds the `@AGENTS.md` import. A file that already
 *   imports `AGENTS.md` on its own line is left alone.
 * - When `CLAUDE.md` and `AGENTS.md` are the same file (a symlink either way, or
 *   a hard link), init plans only `AGENTS.md`, so the section lands once.
 * - A file whose markers are incomplete or repeated is left alone, so a broken
 *   section never leads to text being cut from the wrong place.
 */

import { lstatSync, readlinkSync, statSync } from "node:fs";
import path from "node:path";
import {
  AGENTS_FILENAME,
  AURO_SECTION_END,
  AURO_SECTION_START,
  AURO_SECTION_START_PREFIX,
  CLAUDE_FILENAME,
  CLAUDE_MD,
  GROUNDING_MARKER,
} from "#init/layout.js";

/** What happens to one grounding file. */
export type GroundingAction =
  /** The file was absent or empty; written holding only the Auro section. */
  | "create"
  /** An `AGENTS.md` from a release before the section format; rewritten as only the Auro section. */
  | "convert"
  /** The team's content is kept and the Auro section added at the end. */
  | "append"
  /** The existing Auro section is replaced in place. */
  | "refresh"
  /** `CLAUDE.md` already imports `AGENTS.md` on its own; left as is. */
  | "unchanged"
  /** `CLAUDE.md` is the same file as `AGENTS.md`; its section is `AGENTS.md`'s. */
  | "linked"
  /** The section markers are incomplete or repeated; left as is. */
  | "malformed";

/** The planned outcome for one grounding file. */
export interface GroundingDecision {
  filename: string;
  action: GroundingAction;
  /** Contents to write. Omitted for `unchanged`, `linked`, and `malformed`. */
  contents?: string;
  /**
   * True when the file holds nothing but Auro's content after this run, so it's
   * init's own file. Only such files are kept out of `.gitignore`.
   */
  ownsFile: boolean;
}

/** The import line `CLAUDE.md` needs, matching how Claude Code resolves it. */
const IMPORT_LINE = /^@(?:\.\/)?AGENTS\.md$/u;

/** True when `contents` imports `AGENTS.md` on a line of its own. */
export function hasAgentsImport(contents: string): boolean {
  return contents.split(/\r?\n/u).some((line) => IMPORT_LINE.test(line.trim()));
}

/**
 * True when `contents` is an `AGENTS.md` that a release before the section format
 * wrote: it carries {@link GROUNDING_MARKER}, which new output never does.
 */
export function isLegacyAgentsMd(contents: string): boolean {
  return contents.includes(GROUNDING_MARKER);
}

/** The file's line ending: CRLF when it uses any, otherwise LF. */
function lineEnding(contents: string): string {
  return contents.includes("\r\n") ? "\r\n" : "\n";
}

/** Where an Auro section sits: `start` is its first character, `end` one past its last. */
interface SectionRange {
  start: number;
  end: number;
}

/**
 * Find the Auro section in `contents`: its range, `null` when there are no
 * markers, or `"malformed"` when the markers are incomplete, repeated, or out of
 * order.
 */
function findSection(contents: string): SectionRange | null | "malformed" {
  const starts: SectionRange[] = [];
  const ends: SectionRange[] = [];
  let offset = 0;
  // Split after each "\n" so every line keeps its own terminator.
  for (const line of contents.split(/(?<=\n)/u)) {
    const text = line.trim();
    const range = { start: offset, end: offset + line.length };
    if (text.startsWith(AURO_SECTION_START_PREFIX)) {
      starts.push(range);
    } else if (text === AURO_SECTION_END) {
      ends.push(range);
    }
    offset += line.length;
  }
  if (starts.length === 0 && ends.length === 0) {
    return null;
  }
  if (
    starts.length !== 1 ||
    ends.length !== 1 ||
    ends[0].start < starts[0].end
  ) {
    return "malformed";
  }
  return { start: starts[0].start, end: ends[0].end };
}

/** The Auro section holding `body`, in line ending `eol`, ending with `eol`. */
function renderSection(body: string, eol: string): string {
  const lines = body.trimEnd().split(/\r?\n/u).join(eol);
  return `${AURO_SECTION_START}${eol}${lines}${eol}${AURO_SECTION_END}${eol}`;
}

/**
 * Add the Auro section holding `body` to the end of `existing`, after one blank
 * line, in the file's own line endings. The existing text is kept byte for
 * byte, except that a missing final line ending is added.
 */
function appendSection(existing: string, body: string): string {
  const eol = lineEnding(existing);
  const base = existing.endsWith("\n") ? existing : `${existing}${eol}`;
  return `${base}${eol}${renderSection(body, eol)}`;
}

/** Replace the section at `range` in `contents` with one holding `body`. */
function replaceSection(
  contents: string,
  range: SectionRange,
  body: string,
): string {
  return `${contents.slice(0, range.start)}${renderSection(body, lineEnding(contents))}${contents.slice(range.end)}`;
}

/**
 * `contents` without the section at `range` and the blank line
 * {@link appendSection} put before it.
 */
function cutSection(contents: string, range: SectionRange): string {
  let before = contents.slice(0, range.start);
  const lastEnding = /\r?\n$/u.exec(before);
  if (lastEnding) {
    const rest = before.slice(0, -lastEnding[0].length);
    // Only a blank line: the line ending of the text above stays.
    if (rest.endsWith("\n")) {
      before = rest;
    }
  }
  return `${before}${contents.slice(range.end)}`;
}

/**
 * Plan a grounding file that gets the Auro section holding `body`. `isLegacy`
 * recognizes a whole file from a release before the section format.
 */
function planSection(
  filename: string,
  existing: string | null,
  body: string,
  isLegacy: (contents: string) => boolean,
): GroundingDecision {
  if (existing === null || existing === "") {
    return {
      filename,
      action: "create",
      contents: renderSection(body, "\n"),
      ownsFile: true,
    };
  }
  const range = findSection(existing);
  if (range === "malformed") {
    return { filename, action: "malformed", ownsFile: false };
  }
  if (range !== null) {
    return {
      filename,
      action: "refresh",
      contents: replaceSection(existing, range, body),
      ownsFile: cutSection(existing, range) === "",
    };
  }
  if (isLegacy(existing)) {
    return {
      filename,
      action: "convert",
      contents: renderSection(body, lineEnding(existing)),
      ownsFile: true,
    };
  }
  return {
    filename,
    action: "append",
    contents: appendSection(existing, body),
    ownsFile: false,
  };
}

/**
 * Plan the `AGENTS.md` write: create it, convert a file from a release before the
 * section format, refresh its Auro section, or add one after the team's content.
 */
export function planAgentsMd(
  existing: string | null,
  generated: string,
): GroundingDecision {
  return planSection(AGENTS_FILENAME, existing, generated, isLegacyAgentsMd);
}

/**
 * Plan the `CLAUDE.md` write: like {@link planAgentsMd}, with the `@AGENTS.md`
 * import as the section body. A file that already imports `AGENTS.md` outside a
 * section is left alone, since the import is all the section would add.
 */
export function planClaudeMd(existing: string | null): GroundingDecision {
  if (
    existing !== null &&
    findSection(existing) === null &&
    hasAgentsImport(existing)
  ) {
    return { filename: CLAUDE_FILENAME, action: "unchanged", ownsFile: false };
  }
  return planSection(CLAUDE_FILENAME, existing, CLAUDE_MD, () => false);
}

/**
 * For `auro init --reset`: `contents` without its Auro section and the blank line
 * init added before it. `""` means nothing else is left, so the file can go.
 * `null` means there's no section, and `"malformed"` that the markers are
 * incomplete or repeated, so the file should be left alone.
 */
export function removeSection(contents: string): string | null | "malformed" {
  const range = findSection(contents);
  return range === null || range === "malformed"
    ? range
    : cutSection(contents, range);
}

/** The absolute path a symlink at `file` points to, or `null` if it isn't one. */
function linkTarget(file: string): string | null {
  try {
    if (!lstatSync(file).isSymbolicLink()) {
      return null;
    }
    return path.resolve(path.dirname(file), readlinkSync(file));
  } catch {
    return null;
  }
}

/**
 * True when both paths exist and are the same file on disk. Some file systems
 * report `ino` as 0 for every file, so a 0 never counts as a match.
 */
function isSameInode(a: string, b: string): boolean {
  try {
    const statA = statSync(a, { bigint: true });
    const statB = statSync(b, { bigint: true });
    return statA.ino > 0 && statA.dev === statB.dev && statA.ino === statB.ino;
  } catch {
    return false;
  }
}

/**
 * True when `CLAUDE.md` and `AGENTS.md` in `cwd` are one file: a symlink (even a
 * dangling one) from either to the other, or a hard link. Writing both would
 * then overwrite one with the other, so init writes only `AGENTS.md`.
 */
export function groundingFilesShareOneFile(cwd: string): boolean {
  const claude = path.join(cwd, CLAUDE_FILENAME);
  const agents = path.join(cwd, AGENTS_FILENAME);
  return (
    linkTarget(claude) === agents ||
    linkTarget(agents) === claude ||
    isSameInode(claude, agents)
  );
}
