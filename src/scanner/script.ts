/**
 * Script, stylesheet and URL usages: imports, registration calls, DOM calls on
 * elements, `::part()` selectors, custom properties and CDN `<script>` URLs.
 *
 * DOM calls are `certain` only when the receiver is traced to a tracked
 * element in the same file (`createElement`, `querySelector` by tag or by an
 * `id` the markup gave the element, `bind:this`, `ref`); otherwise they're
 * `inferred` (TRD §9.2, §10.3).
 */

import type { Source } from "./source.ts";
import type { PackageTags, Usage } from "./types.ts";

// ─── imports and registration ───────────────────────────────────────────────

const IMPORT =
  /\b(?:import|export)\s+(?:type\s+)?([\w$*{},\s]*?)\s*from\s*(["'])([^"']+)\2|\bimport\s*(["'])([^"']+)\4|\bimport\(\s*(["'])([^"']+)\6\s*\)|\brequire\(\s*(["'])([^"']+)\8\s*\)/gu;

export interface ImportedName {
  /** Name exported by the package (`default`, `*` for namespaces). */
  imported: string;
  /** Local binding. */
  local: string;
  package: string;
}

function packageOf(
  specifier: string,
  packages: PackageTags[],
): PackageTags | undefined {
  return packages.find(
    (pkg) => specifier === pkg.name || specifier.startsWith(`${pkg.name}/`),
  );
}

function parseClause(clause: string): { imported: string; local: string }[] {
  const names: { imported: string; local: string }[] = [];
  const braces = /\{([^}]*)\}/u.exec(clause);
  if (braces) {
    for (const part of braces[1].split(",")) {
      const [imported, local] = part.trim().split(/\s+as\s+/u);
      if (imported) {
        names.push({ imported, local: local ?? imported });
      }
    }
  }
  const outside = clause.replace(/\{[^}]*\}/u, "").split(",");
  for (const part of outside) {
    const text = part.trim();
    const namespace = /^\*\s+as\s+([\w$]+)$/u.exec(text);
    if (namespace) {
      names.push({ imported: "*", local: namespace[1] });
    } else if (/^[\w$]+$/u.test(text)) {
      names.push({ imported: "default", local: text });
    }
  }
  return names;
}

export function scanImports(
  source: Source,
  packages: PackageTags[],
): { usages: Usage[]; names: ImportedName[] } {
  const usages: Usage[] = [];
  const names: ImportedName[] = [];
  for (const match of source.code.matchAll(IMPORT)) {
    const specifier = match[3] ?? match[5] ?? match[7] ?? match[9];
    const pkg = specifier ? packageOf(specifier, packages) : undefined;
    if (!pkg) {
      continue;
    }
    const subpath =
      specifier === pkg.name ? "." : `.${specifier.slice(pkg.name.length)}`;
    const clause = parseClause(match[1] ?? "");
    for (const name of clause) {
      names.push({ ...name, package: pkg.name });
    }
    const start = match.index ?? 0;
    usages.push(
      source.usage(start, start + match[0].length, {
        kind: "import",
        name: subpath,
        package: pkg.name,
        names: clause.map((name) => name.imported),
        via: "static",
        confidence: "certain",
        dynamic: false,
      }),
    );
  }
  return { usages, names };
}

const TAG_ARG = String.raw`\(\s*(["'])([a-z][a-z0-9]*-[a-z0-9-]*)\1`;

/**
 * `registerComponent("acme-switch")` and `AuroX.register("acme-switch")`, for
 * names imported from a tracked package. Each one makes an alias tag.
 */
export function scanRegistrations(
  source: Source,
  imported: ImportedName[],
  packages: PackageTags[],
): { usages: Usage[]; aliases: Map<string, string> } {
  const usages: Usage[] = [];
  const aliases = new Map<string, string>();
  for (const name of imported) {
    const pkg = packages.find((p) => p.name === name.package);
    const tag = pkg?.tags.length === 1 ? pkg.tags[0] : undefined;
    const local = name.local.replace(/\$/gu, "\\$");
    const patterns: [RegExp, string][] = [
      [new RegExp(`\\b${local}${TAG_ARG}`, "gu"), name.imported],
      [new RegExp(`\\b${local}\\.register${TAG_ARG}`, "gu"), "register"],
    ];
    for (const [pattern, called] of patterns) {
      for (const match of source.code.matchAll(pattern)) {
        const start = match.index ?? 0;
        const alias = match[2];
        if (tag) {
          aliases.set(alias, tag);
        }
        usages.push(
          source.usage(start, start + match[0].length + 1, {
            kind: "registration",
            tag,
            writtenAs: alias,
            name: called,
            package: name.package,
            names: [alias],
            via: "script",
            confidence: tag ? "certain" : "inferred",
            dynamic: false,
            reason: tag
              ? undefined
              : "the package defines more than one element",
          }),
        );
      }
    }
  }
  return { usages, aliases };
}

// ─── DOM calls ──────────────────────────────────────────────────────────────

/** DOM members every element has; never component API. */
const DOM_MEMBERS = new Set(
  (
    "textContent innerHTML innerText outerHTML className classList id style dataset " +
    "hidden title slot tagName nodeName nodeType parentNode parentElement children " +
    "childNodes firstChild lastChild firstElementChild lastElementChild nextSibling " +
    "previousSibling nextElementSibling previousElementSibling shadowRoot isConnected " +
    "ownerDocument attributes current length addEventListener removeEventListener " +
    "dispatchEvent setAttribute getAttribute hasAttribute removeAttribute toggleAttribute " +
    "append appendChild prepend remove removeChild insertBefore insertAdjacentElement " +
    "insertAdjacentHTML replaceWith replaceChildren before after querySelector " +
    "querySelectorAll closest matches contains focus blur click scrollIntoView " +
    "getBoundingClientRect cloneNode attachShadow animate getRootNode then " +
    "offsetWidth offsetHeight clientWidth clientHeight scrollTop scrollLeft"
  ).split(" "),
);

const ATTRIBUTE_CALLS =
  "setAttribute|toggleAttribute|removeAttribute|getAttribute|hasAttribute";

export interface ScriptContext {
  packages: PackageTags[];
  /** Written tag → package tag. */
  tags: Map<string, string>;
  /** Identifier → tag, from markup (`bind:this`, `ref`). */
  refs: Map<string, string>;
  /** Element `id` → tag, from markup anywhere in the project. */
  ids: Map<string, string>;
  /** Whether this file references a tracked tag at all. */
  usesTag: boolean;
}

function tagOfSelector(
  selector: string,
  context: ScriptContext,
): string | undefined {
  const byId = /^#([\w-]+)$/u.exec(selector.trim());
  if (byId) {
    return context.ids.get(byId[1]);
  }
  for (const [written, tag] of context.tags) {
    if (new RegExp(`(^|[\\s>+~,(])${written}(?![\\w-])`, "u").test(selector)) {
      return tag;
    }
  }
  return undefined;
}

const LOOKUP =
  /(?:document|[\w$.]+)\.(?:createElement|querySelector(?:All)?|getElementById)\(\s*(["'])([^"']+)\1\s*\)/u;

function tagOfLookup(
  expression: string,
  context: ScriptContext,
): string | undefined {
  const match = LOOKUP.exec(expression);
  if (!match) {
    return undefined;
  }
  if (/getElementById/u.test(expression)) {
    return context.ids.get(match[2]);
  }
  if (/createElement/u.test(expression)) {
    return context.tags.get(match[2]);
  }
  return tagOfSelector(match[2], context);
}

export function scanScript(source: Source, context: ScriptContext): Usage[] {
  const usages: Usage[] = [];
  const code = source.code;
  const refs = new Map(context.refs);
  const others = new Set<string>();

  // createElement("tag") is a tag usage in its own right.
  for (const match of code.matchAll(
    /document\.createElement\(\s*(["'])([a-z][a-z0-9]*-[a-z0-9-]*)\1\s*\)/gu,
  )) {
    const tag = context.tags.get(match[2]);
    if (tag) {
      const start = match.index ?? 0;
      usages.push(
        source.usage(start, start + match[0].length, {
          kind: "tag",
          tag,
          writtenAs: match[2] === tag ? undefined : match[2],
          name: tag,
          via: "script",
          confidence: "certain",
          dynamic: false,
        }),
      );
    }
  }

  // Variables that hold a tracked element.
  for (const match of code.matchAll(
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)/gu,
  )) {
    const expression = match[2];
    const tag =
      tagOfLookup(expression, context) ??
      refs.get(/^([\w$]+)\.current\b/u.exec(expression.trim())?.[1] ?? "");
    if (tag) {
      refs.set(match[1], tag);
    } else if (LOOKUP.test(expression)) {
      // Holds some other element (`querySelector("form")`).
      others.add(match[1]);
    }
  }

  const receiverTag = (receiver: string): string | undefined => {
    const trimmed = receiver.replace(/\??\.?$/u, "").replace(/\.current$/u, "");
    return refs.get(trimmed) ?? tagOfLookup(trimmed, context);
  };

  // el.setAttribute("x"), el.addEventListener("x"), document.querySelector(...).x(...)
  const call = new RegExp(
    String.raw`((?:[\w$]+(?:\.current)?)|(?:[\w$.]*(?:querySelector(?:All)?|getElementById)\(\s*["'][^"']+["']\s*\)))\??\.(addEventListener|${ATTRIBUTE_CALLS})\(\s*(["'])([^"']+)\3`,
    "gu",
  );
  for (const match of code.matchAll(call)) {
    const tag = receiverTag(match[1]);
    // A lookup that resolves to something else (`#settings` on a form) is
    // definitely not our element; only untraced variables stay `inferred`.
    if (
      !tag &&
      (!context.usesTag || LOOKUP.test(match[1]) || others.has(match[1]))
    ) {
      continue;
    }
    const start = match.index ?? 0;
    const isEvent = match[2] === "addEventListener";
    usages.push(
      source.usage(start, start + match[0].length + 1, {
        kind: isEvent ? "event" : "attribute",
        tag: tag ?? defaultTag(context),
        name: match[4],
        via: "script",
        confidence: tag ? "certain" : "inferred",
        dynamic: false,
        reason: tag ? undefined : "the receiver isn't traced to the element",
      }),
    );
  }

  // el.prop = value / el.prop / el.method(...) on traced elements only.
  for (const [identifier, tag] of refs) {
    const member = new RegExp(
      `(?<![\\w$.])${identifier.replace(/\$/gu, "\\$")}(?:\\.current)?\\??\\.([A-Za-z_$][\\w$]*)(\\s*\\()?`,
      "gu",
    );
    for (const match of code.matchAll(member)) {
      const name = match[1];
      if (DOM_MEMBERS.has(name)) {
        continue;
      }
      const start = match.index ?? 0;
      usages.push(
        source.usage(start, start + match[0].length - (match[2]?.length ?? 0), {
          kind: match[2] ? "method" : "property",
          tag,
          name,
          via: "script",
          confidence: "certain",
          dynamic: false,
          caseSensitive: true,
        }),
      );
    }
  }
  return usages;
}

function defaultTag(context: ScriptContext): string | undefined {
  const tags = new Set(context.tags.values());
  return tags.size === 1 ? [...tags][0] : undefined;
}

// ─── CSS ────────────────────────────────────────────────────────────────────

export function scanCss(
  source: Source,
  tags: Map<string, string>,
  cssProperties: Set<string>,
  usesTag: boolean,
): Usage[] {
  const usages: Usage[] = [];
  for (const match of source.code.matchAll(
    /([A-Za-z][\w-]*)?\s*::part\(\s*([\w-]+)\s*\)/gu,
  )) {
    const tag = match[1] ? tags.get(match[1]) : undefined;
    if (!tag && !usesTag) {
      continue;
    }
    const start = match.index ?? 0;
    usages.push(
      source.usage(start, start + match[0].length, {
        kind: "css-part",
        tag: tag ?? [...new Set(tags.values())][0],
        writtenAs: match[1] && match[1] !== tag ? match[1] : undefined,
        name: match[2],
        via: "static",
        confidence: tag ? "certain" : "inferred",
        dynamic: false,
        reason: tag ? undefined : "the selector doesn't name the element",
      }),
    );
  }
  const prefixes = [...new Set(tags.values())].map((tag) => `--${tag}-`);
  for (const match of source.code.matchAll(/--[A-Za-z][\w-]*/gu)) {
    const name = match[0];
    const before = source.code.slice(
      Math.max(0, (match.index ?? 0) - 1),
      match.index,
    );
    if (/[\w-]/u.test(before)) {
      continue;
    }
    const tagged = prefixes.find((prefix) => name.startsWith(prefix));
    if (!tagged && !cssProperties.has(name)) {
      continue;
    }
    const start = match.index ?? 0;
    usages.push(
      source.usage(start, start + name.length, {
        kind: "css-property",
        tag: tagged ? tagged.slice(2, -1) : undefined,
        name,
        via: "static",
        confidence: "certain",
        dynamic: false,
      }),
    );
  }
  return usages;
}

// ─── CDN ────────────────────────────────────────────────────────────────────

const CDN =
  /https?:\/\/(?:cdn\.jsdelivr\.net\/npm|unpkg\.com|esm\.run)\/(@[\w.-]+\/[\w.-]+|[\w.-]+)(?:@([^/"'\s?#)]*))?(\/[^"'\s?#)]*)?/gu;

export function scanCdn(source: Source, packages: PackageTags[]): Usage[] {
  const usages: Usage[] = [];
  for (const match of source.code.matchAll(CDN)) {
    const pkg = packages.find((p) => p.name === match[1]);
    if (!pkg) {
      continue;
    }
    const start = match.index ?? 0;
    usages.push(
      source.usage(start, start + match[0].length, {
        kind: "cdn",
        name: (match[3] ?? "").replace(/^\//u, ""),
        package: pkg.name,
        version: match[2] ?? "",
        tag: pkg.tags.length === 1 ? pkg.tags[0] : undefined,
        via: "static",
        confidence: "certain",
        dynamic: false,
      }),
    );
  }
  return usages;
}
