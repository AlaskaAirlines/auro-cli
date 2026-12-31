/**
 * The deprecation grammar from the `auro update` TRD §11.2:
 *
 *   @deprecated Use `<attr>` instead.
 *   @deprecated Use `<attr>="<value>"` instead.
 *   @deprecated Use `slot="<name>"` instead.
 *   @deprecated Use `<tag>` instead.
 *   @deprecated <free text>            ← allowed, never auto-fixed
 *
 * Only the first sentence is read; anything after it is description.
 */

export type Replacement =
  | { type: "attribute"; name: string }
  | { type: "attribute-value"; name: string; value: string }
  | { type: "slot"; name: string }
  | { type: "tag"; name: string };

export interface Deprecation {
  /** The deprecation sentence as written (empty for a bare `@deprecated`). */
  text: string;
  /** Set only when the sentence matches the grammar exactly. */
  replacement?: Replacement;
}

/**
 * The first sentence of `text`: up to the first `.` that ends a sentence and
 * isn't inside backticks (`AuroX.register(name)` keeps its dot).
 */
export function firstSentence(text: string): string {
  let inCode = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "`") {
      inCode = !inCode;
    } else if (
      char === "." &&
      !inCode &&
      (i === text.length - 1 || /\s/u.test(text[i + 1]))
    ) {
      return text.slice(0, i + 1).trim();
    }
  }
  return text.trim();
}

const GRAMMAR = /^use `([^`]+)` instead\.?$/iu;
const TAG = /^<([a-z][a-z0-9]*-[a-z0-9-]*)>$/u;
const SLOT = /^slot="([^"]*)"$/u;
const WITH_VALUE = /^([A-Za-z][\w-]*)="([^"]*)"$/u;
const NAME = /^[A-Za-z][\w-]*$/u;

export function parseDeprecation(
  raw: string | boolean | undefined,
): Deprecation {
  if (typeof raw !== "string") {
    return { text: "" };
  }
  const text = firstSentence(raw.replace(/\s+/gu, " ").trim());
  const match = GRAMMAR.exec(text);
  if (!match) {
    return { text };
  }
  const inner = match[1].trim();
  let found = TAG.exec(inner);
  if (found) {
    return { text, replacement: { type: "tag", name: found[1] } };
  }
  found = SLOT.exec(inner);
  if (found) {
    return { text, replacement: { type: "slot", name: found[1] } };
  }
  found = WITH_VALUE.exec(inner);
  if (found) {
    return {
      text,
      replacement: { type: "attribute-value", name: found[1], value: found[2] },
    };
  }
  if (NAME.test(inner)) {
    return { text, replacement: { type: "attribute", name: inner } };
  }
  return { text };
}

/**
 * Some CEM entries (like CSS custom
 * properties, which have no `deprecated` field) mark deprecation with a
 * leading "Deprecated:". Returns the text after it, or `undefined`.
 */
export function deprecatedFromDescription(
  description: string | undefined,
): string | undefined {
  const match = /^\s*deprecated\b[:.\s-]*([\s\S]*)$/iu.exec(description ?? "");
  return match ? match[1].trim() : undefined;
}
