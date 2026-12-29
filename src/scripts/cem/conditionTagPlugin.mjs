import {
  createPropertyTagPlugin,
  INLINE_TAG_ENTRIES,
} from "./propertyTagPlugin.mjs";

const IDENT = "[A-Za-z_$][\\w$]*";
const BOOLEAN_FORM = new RegExp(`^(!?)(${IDENT})$`, "u");
const COMPARISON_FORM = new RegExp(`^(${IDENT})\\s*(===|!==)\\s*(.+)$`, "u");
const INVALID = Symbol("invalid");

// Converts the right-hand side of a comparison into a JS value, or INVALID.
const parseLiteral = (text) => {
  // The quoted text can't contain its own quote, so `'xs' && size !== 'sm'` is
  // not read as one string.
  const quoted = text.match(
    /^(?<quote>['"])(?<inner>(?:(?!\k<quote>).)*)\k<quote>$/u,
  );
  const literals = {
    true: true,
    false: false,
    null: null,
    undefined,
  };

  if (quoted) {
    return quoted.groups.inner;
  }
  if (Object.hasOwn(literals, text)) {
    return literals[text];
  }
  if (/^-?\d+(?:\.\d+)?$/u.test(text)) {
    return Number(text);
  }
  if (/^[\w$.-]+$/u.test(text)) {
    return text;
  }
  return INVALID;
};

const formatLiteral = (value) => {
  if (typeof value === "string") {
    return value.includes("'") ? `"${value}"` : `'${value}'`;
  }
  return String(value);
};

/**
 * Parses one clause, such as `isDropdown`, `!noValidate`, or `layout === 'snowflake'`.
 * @param {string} text - The clause text.
 * @returns {{ property: string, negated?: boolean, operator?: string, value?: unknown } | undefined} The parsed clause, or `undefined` when it's malformed.
 */
const parseClause = (text) => {
  const bool = text.match(BOOLEAN_FORM);
  if (bool) {
    return {
      property: bool[2],
      negated: bool[1] === "!",
    };
  }

  const comparison = text.match(COMPARISON_FORM);
  const value = comparison ? parseLiteral(comparison[3].trim()) : INVALID;
  if (value === INVALID) {
    return undefined;
  }

  return {
    property: comparison[1],
    operator: comparison[2],
    value,
  };
};

const MIXED_ERROR =
  'it mixes "&&" and "||", which is not supported; split it into separate conditions, or simplify it so it uses only "&&" or only "||"';

/**
 * Splits a condition on the `&&` or `||` operators that are outside quoted values.
 * @param {string} text - The condition text.
 * @returns {{ operator?: "&&" | "||", parts: string[] } | { error: string }}
 *   The operator joining the clauses (none for a single clause) and the clause
 *   texts, or why the condition can't be split.
 */
const splitClauses = (text) => {
  const parts = [];
  let operator;
  let quote;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const pair = text.slice(i, i + 2);
    if (quote) {
      if (char === quote) {
        quote = undefined;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "(" || char === ")") {
      return {
        error:
          'parentheses are not supported; split it into separate conditions, or simplify it so it uses only "&&" or only "||"',
      };
    } else if (pair === "&&" || pair === "||") {
      if (operator && operator !== pair) {
        return { error: MIXED_ERROR };
      }
      operator = pair;
      parts.push(text.slice(start, i).trim());
      start = i + 2;
      i += 1;
    }
  }

  if (quote) {
    return { error: `it has a ${quote} quote with no closing ${quote}` };
  }
  parts.push(text.slice(start).trim());
  return { operator, parts };
};

/**
 * Parses a condition: one clause, or several joined with only `&&` (all must
 * hold) or only `||` (at least one must hold), such as
 * `href && size !== 'xs' && size !== 'sm'` or `autoplay || autoScroll`.
 * @param {string} text - The condition text.
 * @param {string[]} [keywords] - The values, such as `always`, that are valid only as the whole condition. This function rejects them in every clause, even on their own, so callers check for a lone keyword first.
 * @returns {{ operator?: "&&" | "||", clauses: Array<NonNullable<ReturnType<typeof parseClause>>> } | { error: string }}
 *   The operator and parsed clauses, or why the condition can't be understood.
 */
export const parseCondition = (text, keywords = []) => {
  if (!text) {
    return { error: "it is empty" };
  }

  const split = splitClauses(text);
  if (split.error) {
    return split;
  }

  const clauses = [];
  for (const part of split.parts) {
    if (!part) {
      return { error: `"${split.operator}" needs a clause on each side` };
    }
    if (keywords.includes(part)) {
      return { error: `"${part}" can't be combined with other clauses` };
    }
    const clause = parseClause(part);
    if (!clause) {
      return { error: `"${part}" is not a supported clause` };
    }
    clauses.push(clause);
  }

  return { operator: split.operator, clauses };
};

const formatClause = (clause) => {
  if (clause.operator) {
    return `${clause.property} ${clause.operator} ${formatLiteral(clause.value)}`;
  }
  return `${clause.negated ? "!" : ""}${clause.property}`;
};

/**
 * Formats a parsed condition the way it's written to the manifest: strict
 * operators, strings in single quotes (double quotes when the string contains a
 * single quote), and clauses joined with ` && ` or ` || `.
 * @param {{ operator?: "&&" | "||", clauses: Array<NonNullable<ReturnType<typeof parseClause>>> }} condition - The parsed condition.
 * @returns {string} The normalized condition.
 */
export const formatCondition = ({ operator, clauses }) =>
  clauses.map(formatClause).join(` ${operator} `);

/**
 * Checks one clause against the CEM type text of the property it references.
 * @param {NonNullable<ReturnType<typeof parseClause>>} condition - The parsed clause.
 * @param {string | undefined} typeText - The referenced field's `type.text`.
 * @returns {string | undefined} The description of the mismatch, or `undefined` when the clause fits the type or can't be checked, such as a comparison with `null` or with a field that has no type.
 */
const checkType = (condition, typeText) => {
  if (!condition.operator) {
    return typeText === "boolean"
      ? undefined
      : `that field is typed "${typeText ?? "unknown"}", not "boolean"`;
  }

  const { value } = condition;
  if (!typeText || value === null || value === undefined) {
    return undefined;
  }

  const parts = typeText.split("|").map((part) => part.trim());
  const kind = typeof value;

  if (
    parts.includes(kind) ||
    parts.includes(formatLiteral(value)) ||
    parts.includes(`"${value}"`)
  ) {
    return undefined;
  }

  const stringLiterals = parts.filter((part) =>
    /^(?<quote>['"]).*\k<quote>$/u.test(part),
  );
  if (kind === "string" && stringLiterals.length) {
    return `${formatLiteral(value)} is not one of ${stringLiterals.join(" | ")}`;
  }

  return `that field is typed "${typeText}", which does not accept ${kind} ${formatLiteral(value)}`;
};

/**
 * Creates a Custom Elements Manifest analyzer plugin for a JSDoc tag whose value
 * is a condition on another property of the same element, such as
 * `@requiredWhen isDropdown`.
 *
 * A condition is one clause, or several clauses joined with only `&&` (all
 * must hold), for example `@relevantWhen href && size !== 'xs' && size !== 'sm'`,
 * or with only `||` (at least one must hold), for example
 * `@relevantWhen autoplay || autoScroll`. Each clause takes one of these forms:
 *
 * - `prop`: a boolean property is true, for example `@relevantWhen isDropdown`.
 * - `!prop`: a boolean property is false, for example `@relevantWhen !noValidate`.
 * - `prop === value` / `prop !== value`: a property equals or doesn't equal a
 * value, for example `@relevantWhen layout === 'snowflake'`. The value can be a
 * quoted or bare string, a number, `true`, `false`, `null`, or `undefined`. A
 * quoted value can't contain its own quote character, and an `&&` or `||` inside
 * one doesn't split the condition.
 *
 * Mixing `&&` and `||` in one condition, and parentheses, aren't supported, so
 * a condition in the manifest is always a flat list of clauses joined by one
 * operator, and anything that parses it, such as the docs site, needs no
 * precedence rules.
 *
 * On a property, write the tag as a block tag. The plugin writes its value to a
 * CEM field of the same name on the property's field and attribute entries, for
 * example `"relevantWhen": "layout === 'snowflake'"`. On a slot, CSS part, or CSS
 * custom property, write the tag inline in the `@slot`, `@csspart`, or `@cssprop`
 * description, since JSDoc tags can't be attached to another tag, for example
 * `@slot label - The label content. {@requiredWhen isDropdown}` or
 * `@csspart link - The link. {@relevantWhen type === 'cta'}`. The plugin removes
 * the inline tag from the entry's CEM description and writes its value to a field
 * of the same name on the entry. It writes each clause with one space around its
 * operator and strings in single quotes (double quotes when the string contains
 * a single quote), and joins clauses with ` && ` or ` || `, in the order they
 * were written.
 *
 * A condition that can't be understood, such as an unknown clause, an unclosed
 * quote, a mix of `&&` and `||`, or parentheses, fails the analysis with an
 * error naming the module, element, entry, and text, so an unreadable or empty
 * condition never ships in a manifest.
 *
 * `keywords` lists extra values that are accepted as-is, such as `always`. A
 * keyword must be the whole condition. Once inheritance has been applied, each
 * property a clause references is checked: the plugin warns if the element has
 * no such field, if a bare or `!` clause references a field that isn't typed
 * `boolean`, or if a comparison value doesn't fit the field's type (for example,
 * a string that isn't one of the field's string literals). Each property, slot,
 * CSS part, or CSS custom property takes only one tag; with more, the plugin
 * warns and uses the first.
 *
 * @param {object} options - The plugin options.
 * @param {string} options.name - The plugin name, also used to prefix warnings and errors.
 * @param {string} options.tagName - The JSDoc tag name without the `@`, which is also the CEM field name.
 * @param {string[]} [options.keywords] - The values, such as `always`, accepted as the whole condition without being resolved to a property.
 * @returns {{ name: string, analyzePhase: Function, moduleLinkPhase: Function, packageLinkPhase: Function }}
 *   The Custom Elements Manifest analyzer plugin.
 */
export function createConditionTagPlugin({ name, tagName, keywords = [] }) {
  const expected = [
    ...keywords.map((keyword) => `"${keyword}"`),
    '"prop", "!prop", "prop === value", or "prop !== value", or several of those joined with only "&&" or only "||"',
  ].join(" or ");

  return createPropertyTagPlugin({
    name,
    tagNames: [tagName],
    toFields(tags, { warn, fail }) {
      if (tags.length > 1) {
        warn(
          `has ${tags.length} @${tagName} tags; only one is allowed. Using "${tags[0].text}".`,
        );
      }

      const [{ text }] = tags;

      if (keywords.includes(text)) {
        return { [tagName]: text };
      }

      const condition = parseCondition(text, keywords);
      if (condition.error) {
        fail(
          `has an invalid @${tagName} "${text}": ${condition.error}. Expected ${expected}.`,
        );
      }

      return { [tagName]: formatCondition(condition) };
    },
    packageLinkPhase({ customElementsManifest, warn }) {
      (customElementsManifest.modules ?? []).forEach((mod) => {
        (mod.declarations ?? []).forEach((declaration) => {
          const tagged = [
            ...(declaration.members ?? []).map((member) => ({
              entry: member,
              label: `${declaration.name}.${member.name}`,
            })),
            ...INLINE_TAG_ENTRIES.flatMap(({ key, label }) =>
              (declaration[key] ?? []).map((entry) => ({
                entry,
                label: `${declaration.name} ${label} "${entry.name}"`,
              })),
            ),
          ].filter(
            ({ entry }) =>
              entry[tagName] &&
              !keywords.includes(entry[tagName]) &&
              !entry.inheritedFrom,
          );

          tagged.forEach(({ entry, label }) => {
            const prefix = `${mod.path}: ${label} is @${tagName} "${entry[tagName]}", but`;

            (parseCondition(entry[tagName], keywords).clauses ?? []).forEach(
              (clause) => {
                const field = (declaration.members ?? []).find(
                  (other) =>
                    other.kind === "field" && other.name === clause.property,
                );
                const mismatch = field
                  ? checkType(clause, field.type?.text)
                  : `${declaration.name} has no field named "${clause.property}"`;

                if (mismatch) {
                  warn(`${prefix} ${mismatch}.`);
                }
              },
            );
          });
        });
      });
    },
  });
}
