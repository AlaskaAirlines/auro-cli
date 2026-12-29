/**
 * A scanned file: its text, line lookup, and helpers to read balanced
 * expressions out of markup and script without a full parser.
 */

import type { Usage } from "./types.ts";

export type Flavour = "html" | "jsx" | "svelte" | "vue" | "script" | "css";

export function flavourOf(file: string): Flavour {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "jsx" || ext === "tsx") {
    return "jsx";
  }
  if (ext === "svelte") {
    return "svelte";
  }
  if (ext === "vue") {
    return "vue";
  }
  if (["css", "scss", "sass", "less"].includes(ext)) {
    return "css";
  }
  if (["js", "mjs", "cjs", "ts", "mts", "cts"].includes(ext)) {
    // Lit templates live in .js/.ts files; markup scanning still applies.
    return "script";
  }
  return "html";
}

export class Source {
  readonly file: string;
  readonly text: string;
  readonly flavour: Flavour;
  /** The text with HTML comments blanked out (offsets unchanged). */
  readonly code: string;
  private readonly lineStarts: number[] = [0];

  // No parameter properties: Node's type stripping can't run them.
  constructor(file: string, text: string) {
    this.file = file;
    this.text = text;
    this.flavour = flavourOf(file);
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\n") {
        this.lineStarts.push(i + 1);
      }
    }
    // Blank out comments so a tag named in prose isn't a usage. Line comments
    // only count at the start of a line, so `https://` in a string survives.
    const blank = (comment: string) => comment.replace(/[^\n]/gu, " ");
    let code = text
      .replace(/<!--[\s\S]*?-->/gu, blank)
      .replace(/\/\*[\s\S]*?\*\//gu, blank);
    if (this.flavour !== "css") {
      code = code.replace(/^[ \t]*\/\/.*$/gmu, blank);
    }
    this.code = code;
  }

  position(offset: number): { line: number; column: number } {
    let low = 0;
    let high = this.lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.lineStarts[mid] <= offset) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return { line: low + 1, column: offset - this.lineStarts[low] + 1 };
  }

  usage(
    start: number,
    end: number,
    fields: Omit<Usage, "file" | "line" | "column" | "start" | "end" | "text">,
  ): Usage {
    return {
      file: this.file,
      ...this.position(start),
      start,
      end,
      text: this.text.slice(start, end),
      ...fields,
    };
  }
}

/** Index of the closing quote of the string starting at `i`. */
export function skipString(text: string, i: number): number {
  const quote = text[i];
  for (let j = i + 1; j < text.length; j++) {
    const char = text[j];
    if (char === "\\") {
      j++;
    } else if (char === quote) {
      return j;
    } else if (quote === "`" && char === "$" && text[j + 1] === "{") {
      j = matchBrace(text, j + 1) - 1;
    }
  }
  return text.length;
}

/** Index just past the `}` that closes the `{` at `i`, skipping strings. */
export function matchBrace(text: string, i: number): number {
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    const char = text[j];
    if (char === '"' || char === "'" || char === "`") {
      j = skipString(text, j);
    } else if (char === "{") {
      depth++;
    } else if (char === "}") {
      depth--;
      if (depth === 0) {
        return j + 1;
      }
    }
  }
  return text.length;
}

/** Top-level keys of an object literal body (`{ a: 1, "b-c": 2, d }`). */
export function objectKeys(
  text: string,
  open: number,
): { key: string; start: number; end: number }[] {
  const close = matchBrace(text, open) - 1;
  const keys: { key: string; start: number; end: number }[] = [];
  let depth = 0;
  let expectKey = true;
  for (let i = open + 1; i < close; i++) {
    const char = text[i];
    if (char === '"' || char === "'" || char === "`") {
      const endQuote = skipString(text, i);
      if (depth === 0 && expectKey && /^\s*:/u.test(text.slice(endQuote + 1))) {
        keys.push({
          key: text.slice(i + 1, endQuote),
          start: i,
          end: endQuote + 1,
        });
        expectKey = false;
      }
      i = endQuote;
    } else if ("{[(".includes(char)) {
      depth++;
    } else if ("}])".includes(char)) {
      depth--;
    } else if (char === "," && depth === 0) {
      expectKey = true;
    } else if (depth === 0 && expectKey && /[A-Za-z_$]/u.test(char)) {
      const match = /^[A-Za-z_$][\w$]*/u.exec(text.slice(i));
      if (match) {
        const after = text.slice(i + match[0].length);
        if (/^\s*[:,}]/u.test(after) || i + match[0].length >= close) {
          keys.push({ key: match[0], start: i, end: i + match[0].length });
        }
        expectKey = false;
        i += match[0].length - 1;
      }
    } else if (depth === 0 && char === "." && text.startsWith("...", i)) {
      expectKey = false;
      i += 2;
    }
  }
  return keys;
}
