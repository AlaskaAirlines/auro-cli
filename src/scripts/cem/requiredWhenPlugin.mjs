import { createConditionTagPlugin } from "./conditionTagPlugin.mjs";

/**
 * Creates an analyzer plugin that promotes a `@requiredWhen` JSDoc tag into a
 * CEM `requiredWhen` field.
 *
 * The CEM schema has no way to mark a property or attribute as required. This
 * plugin reads `@requiredWhen` from a property's JSDoc and writes its value onto
 * the property's field and attribute entries:
 *
 * - `@requiredWhen always`: the property is always required (`"requiredWhen": "always"`).
 * - `@requiredWhen <booleanProperty>`: the property is required whenever that
 *   boolean property on the same element is `true`
 *   (for example, `@requiredWhen isDropdown` → `"requiredWhen": "isDropdown"`).
 * - `@requiredWhen <condition>`: any other condition, including comparisons and
 *   clauses joined with only `&&` or only `||` (for example,
 *   `@requiredWhen isDropdown && layout === 'snowflake'`); see
 *   `createConditionTagPlugin` for every supported form.
 *
 * An unreadable condition fails the analysis. The plugin warns if a referenced
 * property doesn't exist on the element or doesn't fit the clause.
 *
 * @returns {{ name: string, analyzePhase: Function, moduleLinkPhase: Function, packageLinkPhase: Function }}
 *   The Custom Elements Manifest analyzer plugin.
 */
export function requiredWhenPlugin() {
  return createConditionTagPlugin({
    name: "required-when",
    tagName: "requiredWhen",
    keywords: ["always"],
  });
}
