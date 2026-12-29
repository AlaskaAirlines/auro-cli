/**
 * The declaration entries whose tags are written inline in their description,
 * with the label used for each kind in warnings.
 */
export const INLINE_TAG_ENTRIES = [
  { key: "slots", label: "slot" },
  { key: "cssParts", label: "CSS part" },
  { key: "cssProperties", label: "CSS custom property" },
];

/**
 * Creates a Custom Elements Manifest analyzer plugin that turns custom JSDoc
 * tags on a property, slot, CSS part, or CSS custom property into custom fields
 * on its CEM entries.
 *
 * The analyzer (v0.11.0) drops JSDoc tags it doesn't recognize. Plugins built
 * with this helper read their tags from Lit `static get properties()` /
 * `static properties` entries, class field declarations, get/set accessors,
 * and `this.<name> = …` assignments, convert them with `toFields`, and write
 * the result onto the matching field in `members` and, when the field has one,
 * its entry in `attributes`.
 *
 * Slots, CSS parts, and CSS custom properties each take a single declaring tag
 * (`@slot`, `@csspart`, `@cssprop`), so you write their tags inline in the
 * description instead, for example `@slot label - The label. {@category a11y}`
 * or `@csspart link - The link. {@relevantWhen type === 'cta'}`. The plugin
 * removes inline tags from the entry's CEM description and converts them with
 * the same `toFields`.
 *
 * Write tag values with or without a leading colon (`@category a11y`
 * or `@category: a11y`). The plugin applies fields in the module link phase,
 * before the analyzer applies inheritance, so subclasses carry them too. An
 * optional `packageLinkPhase` runs after inheritance, for checks that need the
 * full set of members.
 *
 * The generated `docs/api.md` only shows the fields listed in `TAG_COLUMNS` in
 * `src/scripts/docs/docs-generator.ts`. When you add a tag plugin, add its
 * fields there too.
 *
 * @param {object} options - The plugin options.
 * @param {string} options.name - The plugin name, also used to prefix warnings and errors.
 * @param {string[]} options.tagNames - The JSDoc tag names to collect, without the `@`.
 * @param {(tags: Array<{ name: string, text: string }>, context: { warn: (message: string) => void, fail: (message: string) => never }) => Record<string, unknown>} options.toFields
 *   A function that converts the collected tags into the fields to add. Return an empty object to add nothing.
 *   Call `fail` for a tag that can't be understood: it throws an error that stops the analysis, with the same
 *   location prefix as `warn`, so the analysis writes no manifest.
 * @param {(context: { customElementsManifest: object, warn: (message: string) => void }) => void} [options.packageLinkPhase]
 *   An optional hook that runs after the analyzer applies inheritance.
 * @returns {{ name: string, analyzePhase: Function, moduleLinkPhase: Function, packageLinkPhase?: Function }}
 *   The Custom Elements Manifest analyzer plugin.
 */
export function createPropertyTagPlugin({
  name,
  tagNames,
  toFields,
  packageLinkPhase,
}) {
  /** @type {WeakMap<object, Array<{ className: string, propName: string, fields: Record<string, unknown> }>>} */
  const pending = new WeakMap();

  const warn = (message) => {
    console.warn(`[${name}] ${message}`); // eslint-disable-line no-console
  };

  const fail = (message) => {
    throw new Error(`[${name}] ${message}`);
  };

  // The `warn` and `fail` functions passed to `toFields`, prefixed with where the tag is.
  const reporters = (location) => ({
    warn: (message) => warn(`${location} ${message}`),
    fail: (message) => fail(`${location} ${message}`),
  });

  const inlineTag = new RegExp(
    `\\{@(${tagNames.join("|")})(?=[\\s:}])[:\\s]*([^}]*)\\}`,
    "gu",
  );

  const cleanValue = (text) => (text ?? "").trim().replace(/^:\s*/u, "");

  const findClassName = (ts, node) => {
    let current = node.parent;
    while (current) {
      if (ts.isClassDeclaration(current) || ts.isClassExpression(current)) {
        return current.name?.text;
      }
      current = current.parent;
    }
    return undefined;
  };

  // True when `node` is the object literal backing Lit's `static get properties()` / `static properties`.
  const isLitPropertiesObject = (ts, node) => {
    const holder = ts.isReturnStatement(node.parent)
      ? node.parent.parent?.parent
      : node.parent;

    return (
      Boolean(holder) &&
      (ts.isGetAccessorDeclaration(holder) ||
        ts.isPropertyDeclaration(holder)) &&
      holder.name?.getText() === "properties" &&
      Boolean(
        holder.modifiers?.some(
          (mod) => mod.kind === ts.SyntaxKind.StaticKeyword,
        ),
      )
    );
  };

  const getPropName = (ts, node) => {
    if (
      ts.isPropertyAssignment(node) &&
      isLitPropertiesObject(ts, node.parent)
    ) {
      return node.name.getText().replace(/^['"]|['"]$/gu, "");
    }

    if (
      ts.isPropertyDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    ) {
      return node.name.getText();
    }

    if (
      ts.isExpressionStatement(node) &&
      ts.isBinaryExpression(node.expression)
    ) {
      const { left } = node.expression;
      if (
        ts.isPropertyAccessExpression(left) &&
        left.expression.kind === ts.SyntaxKind.ThisKeyword
      ) {
        return left.name.getText();
      }
    }

    return undefined;
  };

  const plugin = {
    name,

    analyzePhase({ ts, node, moduleDoc }) {
      const tags = ts
        .getJSDocTags(node)
        .filter((tag) => tagNames.includes(tag.tagName.text));
      const propName = tags.length ? getPropName(ts, node) : undefined;
      const className = propName ? findClassName(ts, node) : undefined;

      if (className) {
        const fields = toFields(
          tags.map((tag) => ({
            name: tag.tagName.text,
            text: cleanValue(ts.getTextOfJSDocComment(tag.comment)),
          })),
          reporters(`${moduleDoc.path}: ${className}.${propName}`),
        );

        if (Object.keys(fields).length) {
          const entries = pending.get(moduleDoc) ?? [];
          entries.push({
            className,
            propName,
            fields,
          });
          pending.set(moduleDoc, entries);
        }
      }
    },

    moduleLinkPhase({ moduleDoc }) {
      (pending.get(moduleDoc) ?? []).forEach(
        ({ className, propName, fields }) => {
          const declaration = (moduleDoc.declarations ?? []).find(
            (decl) => decl.name === className,
          );
          const field = declaration?.members?.find(
            (member) => member.kind === "field" && member.name === propName,
          );

          if (field) {
            Object.assign(field, fields);
            (declaration.attributes ?? [])
              .filter((attr) => attr.fieldName === propName)
              .forEach((attr) => {
                Object.assign(attr, fields);
              });
          } else {
            warn(
              `${moduleDoc.path}: no field "${propName}" found on ${className}; @${tagNames.join("/@")} not applied.`,
            );
          }
        },
      );

      (moduleDoc.declarations ?? []).forEach((declaration) => {
        INLINE_TAG_ENTRIES.forEach(({ key, label }) => {
          (declaration[key] ?? [])
            .filter((entry) => typeof entry.description === "string")
            .forEach((entry) => {
              const tags = [...entry.description.matchAll(inlineTag)].map(
                (match) => ({
                  name: match[1],
                  text: cleanValue(match[2]),
                }),
              );

              if (tags.length) {
                entry.description = entry.description
                  .replace(inlineTag, "")
                  .replace(/\s{2,}/gu, " ")
                  .trim();

                Object.assign(
                  entry,
                  toFields(
                    tags,
                    reporters(
                      `${moduleDoc.path}: ${declaration.name} ${label} "${entry.name}"`,
                    ),
                  ),
                );
              }
            });
        });
      });
    },
  };

  if (packageLinkPhase) {
    plugin.packageLinkPhase = ({ customElementsManifest }) =>
      packageLinkPhase({
        customElementsManifest,
        warn,
      });
  }

  return plugin;
}
