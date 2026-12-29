import { createConditionTagPlugin } from "./conditionTagPlugin.mjs";

/**
 * Creates an analyzer plugin that promotes a `@relevantWhen` JSDoc tag into a
 * CEM `relevantWhen` field.
 *
 * Some properties only have an effect in a particular mode, such as bib placement
 * options that only apply when the element renders as a dropdown. This plugin
 * reads `@relevantWhen <booleanProperty>` from a property's JSDoc and writes it
 * onto the property's field and attribute entries, meaning the property only
 * applies while that boolean property on the same element is `true`
 * (for example, `@relevantWhen isDropdown` → `"relevantWhen": "isDropdown"`). Comparisons
 * and conditions joined with only `&&` or only `||` work too, for example
 * `@relevantWhen size !== 'xs' && size !== 'sm'`; see `createConditionTagPlugin`
 * for every supported form.
 *
 * An unreadable condition fails the analysis. The plugin warns if a referenced
 * property doesn't exist on the element or doesn't fit the clause.
 *
 * @returns {{ name: string, analyzePhase: Function, moduleLinkPhase: Function, packageLinkPhase: Function }}
 *   The Custom Elements Manifest analyzer plugin.
 */
export function relevantWhenPlugin() {
  return createConditionTagPlugin({
    name: "relevant-when",
    tagName: "relevantWhen",
  });
}
