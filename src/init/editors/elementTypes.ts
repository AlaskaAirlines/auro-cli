/**
 * Build the DOM element types (`auro-types/auro-elements.d.ts`): each registered
 * tag added to `HTMLElementTagNameMap`, so `document.querySelector("myapp-button")`
 * and `document.createElement("myapp-button")` return an element typed as the
 * component class rather than a plain `Element` or `HTMLElement`. Pure:
 * `(components, resolvedTags) → EditorArtifact | null`.
 *
 * `init` writes it whenever it writes the JSX or Svelte types, which wire
 * `auro-types/` into the TypeScript program. It's a file of its own because it
 * references each package's class types: the Svelte types are self-contained,
 * and a package whose types don't resolve then only affects this file.
 */

import { ELEMENT_TYPES_PATH } from "#init/editors/layout.js";
import {
  type EditorArtifact,
  exportedNamesByImportPath,
  resolvedTagFor,
} from "#init/editors/manifest.js";
import type { ResolvedComponent } from "#init/resolver.js";

/**
 * Render the element types. Each class is an inline `import("<importPath>").Class`
 * type. A component whose import path doesn't export its class
 * ({@link exportedNamesByImportPath}) is left out, since the reference wouldn't
 * resolve. Returns `null` when no component is left, so there's nothing to write.
 */
export function buildElementTypes(
  components: readonly ResolvedComponent[],
  resolvedTags: ReadonlyMap<string, string>,
): EditorArtifact | null {
  const exported = exportedNamesByImportPath(components);
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const component of components) {
    const tag = resolvedTagFor(component, resolvedTags);
    const { name } = component.declaration;
    if (seen.has(tag) || !exported.get(component.importPath)?.has(name)) {
      continue;
    }
    seen.add(tag);
    entries.push(
      `    ${JSON.stringify(tag)}: import(${JSON.stringify(component.importPath)}).${name};`,
    );
  }
  if (entries.length === 0) {
    return null;
  }
  return {
    filename: ELEMENT_TYPES_PATH,
    contents: `// The Auro elements this project registers, by tag. Written by \`auro init\`;
// re-run it to update this file.

// Makes this file a module, so \`declare global\` can add to the DOM types.
export {};

declare global {
  interface HTMLElementTagNameMap {
${entries.join("\n")}
  }
}
`,
  };
}
