/**
 * Markup usages: tags, attributes, properties, events and slots, across plain
 * HTML (incl. Razor/ASPX), Lit templates, JSX, Svelte and Vue — each with its
 * own binding syntax (TRD §2.5, §9.1). Spans are exact so reports can link to
 * lines and codemods can edit text (§9.2).
 */

import path from "node:path";
import { matchBrace, objectKeys, type Source, skipString } from "./source.ts";
import type { Usage, UsageKind, Via, Wrapper } from "./types.ts";

export interface RawAttribute {
  /** Name as written, including binding prefixes (`.checked`, `:size`). */
  name: string;
  start: number;
  end: number;
  value?: string;
  /** How the value is written: `"x"`, `{expr}`, `${expr}`, or bare. */
  valueKind: "none" | "quoted" | "brace" | "lit" | "bare";
  /** A whole-attribute expression: `{...rest}`, `{size}`, `${spread(x)}`. */
  expression?: string;
}

export interface RawElement {
  name: string;
  start: number;
  openEnd: number;
  selfClosing: boolean;
  attributes: RawAttribute[];
  contentStart: number;
  contentEnd: number;
}

function readValue(
  text: string,
  i: number,
): { value: string; kind: RawAttribute["valueKind"]; end: number } {
  const char = text[i];
  if (char === '"' || char === "'") {
    // Lit puts `${...}` inside quoted values; skip those so a quote inside the
    // expression doesn't end the value early.
    let j = i + 1;
    while (j < text.length && text[j] !== char) {
      if (text[j] === "$" && text[j + 1] === "{") {
        j = matchBrace(text, j + 1);
      } else {
        j++;
      }
    }
    return { value: text.slice(i + 1, j), kind: "quoted", end: j + 1 };
  }
  if (char === "{") {
    const end = matchBrace(text, i);
    return { value: text.slice(i + 1, end - 1), kind: "brace", end };
  }
  if (char === "$" && text[i + 1] === "{") {
    const end = matchBrace(text, i + 1);
    return { value: text.slice(i + 2, end - 1), kind: "lit", end };
  }
  const match = /^[^\s>]+/u.exec(text.slice(i));
  const value = match ? match[0].replace(/\/$/u, "") : "";
  return { value, kind: "bare", end: i + value.length };
}

/** Parse the open tag that starts at `start` (`<name ...>`). */
export function readOpenTag(
  text: string,
  start: number,
  name: string,
): RawElement {
  const attributes: RawAttribute[] = [];
  let i = start + 1 + name.length;
  let selfClosing = false;
  while (i < text.length) {
    while (/\s/u.test(text[i] ?? "")) {
      i++;
    }
    if (i >= text.length) {
      break;
    }
    if (text[i] === ">") {
      i++;
      break;
    }
    if (text.startsWith("/>", i)) {
      selfClosing = true;
      i += 2;
      break;
    }
    if (text[i] === "{" || text.startsWith("${", i)) {
      const open = text[i] === "{" ? i : i + 1;
      const end = matchBrace(text, open);
      attributes.push({
        name: "",
        start: i,
        end,
        valueKind: "none",
        expression: text.slice(open + 1, end - 1).trim(),
      });
      i = end;
      continue;
    }
    const nameMatch = /^[^\s=>/]+(?:\/(?!>)[^\s=>/]*)*/u.exec(text.slice(i));
    if (!nameMatch) {
      i++;
      continue;
    }
    const attribute: RawAttribute = {
      name: nameMatch[0],
      start: i,
      end: i + nameMatch[0].length,
      valueKind: "none",
    };
    i = attribute.end;
    let j = i;
    while (/\s/u.test(text[j] ?? "")) {
      j++;
    }
    if (text[j] === "=") {
      j++;
      while (/\s/u.test(text[j] ?? "")) {
        j++;
      }
      const { value, kind, end } = readValue(text, j);
      attribute.value = value;
      attribute.valueKind = kind;
      attribute.end = end;
      i = end;
    }
    attributes.push(attribute);
  }
  const element: RawElement = {
    name,
    start,
    openEnd: i,
    selfClosing,
    attributes,
    contentStart: i,
    contentEnd: i,
  };
  if (!selfClosing) {
    const closeAt = findClose(text, name, i);
    if (closeAt >= 0) {
      element.contentEnd = closeAt;
    }
  }
  return element;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function findClose(text: string, name: string, from: number): number {
  const pattern = new RegExp(`<(/?)${escapeRegExp(name)}(?=[\\s/>])`, "gu");
  pattern.lastIndex = from;
  let depth = 1;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match[1]) {
      depth--;
      if (depth === 0) {
        return match.index;
      }
    } else {
      // A nested open of the same tag, unless it self-closes.
      const nested = readOpenTagEnd(text, match.index + match[0].length);
      if (!nested.selfClosing) {
        depth++;
      }
    }
  }
  return -1;
}

function readOpenTagEnd(text: string, i: number): { selfClosing: boolean } {
  for (let j = i; j < text.length; j++) {
    const char = text[j];
    if (char === '"' || char === "'") {
      j = skipString(text, j);
    } else if (char === "{") {
      j = matchBrace(text, j) - 1;
    } else if (char === ">") {
      return { selfClosing: text[j - 1] === "/" };
    }
  }
  return { selfClosing: false };
}

/** Every element in the file whose name is in `names`. */
export function findElements(source: Source, names: Set<string>): RawElement[] {
  const elements: RawElement[] = [];
  const pattern = /<([A-Za-z][\w.:-]*)(?=[\s/>])/gu;
  for (const match of source.code.matchAll(pattern)) {
    if (names.has(match[1])) {
      elements.push(readOpenTag(source.code, match.index ?? 0, match[1]));
    }
  }
  return elements;
}

// ─── interpretation ─────────────────────────────────────────────────────────

/** Attributes that never count as component API (TRD §10.3). */
const GLOBAL = new Set([
  "class",
  "classname",
  "id",
  "style",
  "slot",
  "part",
  "title",
  "lang",
  "dir",
  "hidden",
  "role",
  "is",
  "key",
  "ref",
  "children",
  "htmlfor",
  "for",
  "inert",
  "translate",
  "autofocus",
  "nonce",
  "exportparts",
  "dangerouslysetinnerhtml",
  "suppresshydrationwarning",
]);

/**
 * Native inline handlers (`onclick`). A list, not `on*`: components define
 * attributes like `onDark`, which Vue templates write lowercase (`:ondark`).
 */
const NATIVE_HANDLER =
  /^on(click|dblclick|auxclick|change|input|beforeinput|submit|reset|invalid|focus|focusin|focusout|blur|key(down|up|press)|mouse\w+|pointer\w+|touch\w+|drag\w*|drop|load|error|abort|scroll|scrollend|wheel|contextmenu|select|resize|animation\w+|transition\w+|copy|cut|paste|toggle|beforetoggle)$/iu;

function isGlobal(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    GLOBAL.has(lower) ||
    lower.startsWith("aria-") ||
    lower.startsWith("data-") ||
    NATIVE_HANDLER.test(name)
  );
}

interface Interpreted {
  kind: UsageKind;
  name: string;
  via: Via;
  caseSensitive?: boolean;
  valueDynamic: boolean;
}

/** What an attribute means in this file's framework, or `undefined` to skip. */
export function interpretAttribute(
  flavour: Source["flavour"],
  attribute: RawAttribute,
): Interpreted | undefined {
  const raw = attribute.name;
  const dynamicValue =
    attribute.valueKind === "brace" ||
    attribute.valueKind === "lit" ||
    (attribute.value ?? "").includes("${");
  const via: Via = dynamicValue ? "bound" : "static";
  const event = (name: string): Interpreted => ({
    kind: "event",
    name,
    via: attribute.valueKind === "none" ? "static" : "bound",
    valueDynamic: true,
  });

  if (flavour === "jsx") {
    // React 19 sends known DOM handlers (`onClick`) through its own event
    // system and adds any other `on*` prop as a listener for the event named
    // by the rest of the prop, case kept (`onMyEvent` → `MyEvent`).
    if (isGlobal(raw)) {
      return undefined;
    }
    if (/^on[A-Z]/u.test(raw) && dynamicValue) {
      return {
        ...event(raw.slice(2).replace(/Capture$/u, "")),
        caseSensitive: true,
      };
    }
    return {
      kind: "property",
      name: raw,
      via,
      caseSensitive: true,
      valueDynamic: dynamicValue,
    };
  }
  if (flavour === "svelte") {
    if (raw.startsWith("on:")) {
      return event(raw.slice(3).split("|")[0]);
    }
    if (raw.startsWith("bind:")) {
      const name = raw.slice(5);
      return name === "this"
        ? undefined
        : {
            kind: "property",
            name,
            via: "bound",
            caseSensitive: true,
            valueDynamic: true,
          };
    }
    if (
      /^(class|style|use|transition|in|out|animate|let):/u.test(raw) ||
      isGlobal(raw)
    ) {
      return undefined;
    }
    return { kind: "attribute", name: raw, via, valueDynamic: dynamicValue };
  }
  if (flavour === "vue") {
    if (raw.startsWith("@") || raw.startsWith("v-on:")) {
      return event(raw.replace(/^(@|v-on:)/u, "").split(".")[0]);
    }
    if (raw.startsWith(":") || raw.startsWith("v-bind:")) {
      const name = raw.replace(/^(:|v-bind:)/u, "").split(".")[0];
      return isGlobal(name)
        ? undefined
        : { kind: "attribute", name, via: "bound", valueDynamic: true };
    }
    if (raw.startsWith("v-") || raw.startsWith("#") || isGlobal(raw)) {
      return undefined;
    }
    return { kind: "attribute", name: raw, via: "static", valueDynamic: false };
  }
  // HTML, Razor/ASPX and Lit templates.
  if (raw.startsWith(".")) {
    return {
      kind: "property",
      name: raw.slice(1),
      via: "bound",
      caseSensitive: true,
      valueDynamic: true,
    };
  }
  if (raw.startsWith("@")) {
    return event(raw.slice(1));
  }
  if (raw.startsWith("?")) {
    return {
      kind: "attribute",
      name: raw.slice(1),
      via: "bound",
      valueDynamic: true,
    };
  }
  if (isGlobal(raw) || /^[@#*[(]/u.test(raw)) {
    return undefined;
  }
  return { kind: "attribute", name: raw, via, valueDynamic: dynamicValue };
}

export interface MarkupContext {
  /** Written tag → package tag (package tags plus registered aliases). */
  tags: Map<string, string>;
  wrappers: Map<string, Wrapper>;
  /** Out: identifiers bound to an element (`bind:this`, `ref`) → tag. */
  refs: Map<string, string>;
  /** Out: static `id` values on elements → tag. */
  ids: Map<string, string>;
}

const REST_SPREADS =
  /^\.\.\.\s*(\$\$restProps|\$\$props|\$attrs|rest|props|restProps|others)$/u;

/** The object literal a spread identifier names in this file, if any. */
function spreadKeys(source: Source, identifier: string) {
  const declaration = new RegExp(
    `(?:const|let|var)\\s+${identifier.replace(/\$/gu, "\\$")}\\s*=\\s*\\{`,
    "u",
  ).exec(source.code);
  if (!declaration) {
    return [];
  }
  return objectKeys(source.code, declaration.index + declaration[0].length - 1);
}

export function scanMarkup(source: Source, context: MarkupContext): Usage[] {
  const usages: Usage[] = [];
  const names = new Set([...context.tags.keys(), ...context.wrappers.keys()]);
  const ownWrappers = [...context.wrappers.values()].filter(
    (wrapper) => wrapper.file === source.file,
  );

  for (const element of findElements(source, names)) {
    const wrapper = context.wrappers.get(element.name);
    const tag = wrapper
      ? wrapper.tag
      : (context.tags.get(element.name) ?? element.name);
    const writtenAs = element.name === tag ? undefined : element.name;
    const isWrapperInside =
      !wrapper && ownWrappers.some((own) => own.tag === tag);
    const elementVia: Via = isWrapperInside ? "wrapper" : "static";

    if (!wrapper) {
      usages.push(
        source.usage(element.start, element.openEnd, {
          kind: "tag",
          tag,
          writtenAs,
          name: tag,
          via: elementVia,
          confidence: "certain",
          dynamic: false,
        }),
      );
    }

    for (const attribute of element.attributes) {
      if (attribute.expression !== undefined) {
        const expression = attribute.expression;
        if (expression.startsWith("...")) {
          usages.push(
            source.usage(attribute.start, attribute.end, {
              kind: "spread",
              tag,
              writtenAs,
              name: "*",
              via: "spread",
              confidence: "inferred",
              dynamic: true,
              reason: "spread props can't be checked statically",
            }),
          );
          if (!REST_SPREADS.test(expression)) {
            usages.push(
              ...spreadUsages(
                source,
                expression.slice(3).trim(),
                tag,
                writtenAs,
              ),
            );
          }
        } else if (
          /^[A-Za-z_$][\w$]*$/u.test(expression) &&
          source.flavour === "svelte"
        ) {
          usages.push(
            source.usage(attribute.start, attribute.end, {
              kind: "attribute",
              tag,
              writtenAs,
              name: expression,
              via: wrapper ? "wrapper" : "bound",
              confidence: "certain",
              dynamic: false,
              valueDynamic: true,
            }),
          );
        }
        continue;
      }
      const { name } = attribute;
      if (
        name === "id" &&
        attribute.value &&
        attribute.valueKind === "quoted"
      ) {
        context.ids.set(attribute.value, tag);
      }
      if ((name === "ref" || name === "bind:this") && attribute.value) {
        context.refs.set(attribute.value.trim(), tag);
        continue;
      }
      if (source.flavour === "vue" && name === "v-bind" && attribute.value) {
        usages.push(
          source.usage(attribute.start, attribute.end, {
            kind: "spread",
            tag,
            writtenAs,
            name: "*",
            via: "spread",
            confidence: "inferred",
            dynamic: true,
            reason: "spread props can't be checked statically",
          }),
        );
        usages.push(
          ...spreadUsages(source, attribute.value.trim(), tag, writtenAs),
        );
        continue;
      }
      if (wrapper?.consumed.includes(name)) {
        continue;
      }
      const meaning = interpretAttribute(source.flavour, attribute);
      if (!meaning) {
        continue;
      }
      usages.push(
        source.usage(attribute.start, attribute.end, {
          kind: meaning.kind,
          tag,
          writtenAs,
          name: meaning.name,
          via: wrapper ? "wrapper" : meaning.via,
          confidence: "certain",
          dynamic: false,
          valueDynamic: meaning.valueDynamic,
          value:
            attribute.valueKind === "quoted" || attribute.valueKind === "bare"
              ? attribute.value
              : undefined,
          caseSensitive: meaning.caseSensitive,
        }),
      );
    }

    if (!wrapper && element.contentEnd > element.contentStart) {
      const content = source.code.slice(
        element.contentStart,
        element.contentEnd,
      );
      for (const match of content.matchAll(/\bslot\s*=\s*(["'])([^"']*)\1/gu)) {
        const start = element.contentStart + (match.index ?? 0);
        usages.push(
          source.usage(start, start + match[0].length, {
            kind: "slot",
            tag,
            writtenAs,
            name: match[2],
            via: elementVia,
            confidence: "certain",
            dynamic: false,
          }),
        );
      }
    }
  }
  return usages;
}

function spreadUsages(
  source: Source,
  identifier: string,
  tag: string,
  writtenAs: string | undefined,
): Usage[] {
  if (!/^[A-Za-z_$][\w$]*$/u.test(identifier)) {
    return [];
  }
  return spreadKeys(source, identifier)
    .filter(({ key }) => !isGlobal(key))
    .map(({ key, start, end }) =>
      source.usage(start, end, {
        kind: source.flavour === "jsx" ? "property" : "attribute",
        tag,
        writtenAs,
        name: key,
        via: "spread",
        confidence: "inferred",
        dynamic: false,
        caseSensitive: source.flavour === "jsx" ? true : undefined,
        reason: `key of \`${identifier}\`, spread onto the element`,
      }),
    );
}

// ─── wrappers ───────────────────────────────────────────────────────────────

/**
 * Components that render a tracked tag and spread their remaining props onto
 * it — React (`{...rest}`) and Svelte (`{...$$restProps}`) — so props passed
 * to the component reach the element.
 */
export function findWrappers(
  source: Source,
  tags: Map<string, string>,
): Wrapper[] {
  const wrappers: Wrapper[] = [];
  if (!["jsx", "svelte", "vue"].includes(source.flavour)) {
    return wrappers;
  }
  for (const element of findElements(source, new Set(tags.keys()))) {
    const spread = element.attributes.find(
      (attribute) =>
        (attribute.expression?.startsWith("...") &&
          REST_SPREADS.test(attribute.expression)) ||
        (attribute.name === "v-bind" && attribute.value?.trim() === "$attrs"),
    );
    if (!spread) {
      continue;
    }
    const tag = tags.get(element.name) ?? element.name;
    const base = path.basename(source.file).replace(/\.[^.]+$/u, "");
    if (source.flavour === "jsx") {
      const before = source.code.slice(0, element.start);
      const declarations = [
        ...before.matchAll(
          /(?:function\s+([A-Z][\w$]*)\s*\(|(?:const|let|var)\s+([A-Z][\w$]*)\s*=)/gu,
        ),
      ];
      const last = declarations.at(-1);
      if (!last) {
        continue;
      }
      const component = last[1] ?? last[2];
      const afterName = (last.index ?? 0) + last[0].length;
      const paramOpen = source.code.indexOf("{", afterName);
      // Only a destructured first parameter names the props it consumes:
      // `function X({ a, ...rest })`, `const X = ({ a, ...rest }) =>`.
      const between = source.code
        .slice(afterName, paramOpen)
        .replace(/forwardRef|function|async|[\s(=]/gu, "");
      const consumed =
        paramOpen >= 0 && between === ""
          ? objectKeys(source.code, paramOpen).map(({ key }) => key)
          : [];
      wrappers.push({ component, tag, file: source.file, consumed });
    } else {
      const consumed = [
        ...source.code.matchAll(/export\s+let\s+([A-Za-z_$][\w$]*)/gu),
      ].map((match) => match[1]);
      wrappers.push({ component: base, tag, file: source.file, consumed });
    }
  }
  return wrappers;
}
