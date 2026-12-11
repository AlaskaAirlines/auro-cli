import type { AuroButton } from "src/auro-button.js";
import type { AuroElement } from "src/layoutElement/auroElement.js";

/**
 * This type can be used to create scoped tags for your components.
 *
 * Usage:
 *
 * ```ts
 * import type { ScopedElements } from "path/to/library/jsx-integration";
 *
 * declare module "my-library" {
 *   namespace JSX {
 *     interface IntrinsicElements
 *       extends ScopedElements<'test-', ''> {}
 *   }
 * }
 * ```
 *
 * @deprecated Runtime scoped elements result in duplicate types and can confusing for developers. It is recommended to use the `prefix` and `suffix` options to generate new types instead.
 */
export type ScopedElements<
  Prefix extends string = "",
  Suffix extends string = "",
> = {
  [Key in keyof CustomElements as `${Prefix}${Key}${Suffix}`]: CustomElements[Key];
};

type BaseProps<T extends HTMLElement> = {
  /** Content added between the opening and closing tags of the element */
  children?: any;
  /** Used for declaratively styling one or more elements using CSS (Cascading Stylesheets) */
  class?: string;
  /** Used for declaratively styling one or more elements using CSS (Cascading Stylesheets) */
  className?: string;
  /** Takes an object where the key is the class name(s) and the value is a boolean expression. When true, the class is applied, and when false, it is removed. */
  classList?: Record<string, boolean | undefined>;
  /** Specifies the text direction of the element. */
  dir?: "ltr" | "rtl";
  /** Contains a space-separated list of the part names of the element that should be exposed on the host element. */
  exportparts?: string;
  /** For <label> and <output>, lets you associate the label with some control. */
  htmlFor?: string;
  /** Specifies whether the element should be hidden. */
  hidden?: boolean | string;
  /** A unique identifier for the element. */
  id?: string;
  /** Keys tell React which array item each component corresponds to */
  key?: string | number;
  /** Specifies the language of the element. */
  lang?: string;
  /** Contains a space-separated list of the part names of the element. Part names allows CSS to select and style specific elements in a shadow tree via the ::part pseudo-element. */
  part?: string;
  /** Use the ref attribute with a variable to assign a DOM element to the variable once the element is rendered. */
  ref?: T | ((e: T) => void);
  /** Adds a reference for a custom element slot */
  slot?: string;
  /** Prop for setting inline styles */
  style?: Record<string, string | number>;
  /** Overrides the default Tab button behavior. Avoid using values other than -1 and 0. */
  tabIndex?: number;
  /** Specifies the tooltip text for the element. */
  title?: string;
  /** Passing 'no' excludes the element content from being translated. */
  translate?: "yes" | "no";
  /** The popover global attribute is used to designate an element as a popover element. */
  popover?: "auto" | "hint" | "manual";
  /** Turns an element element into a popover control button; takes the ID of the popover element to control as its value. */
  popovertarget?: "top" | "bottom" | "left" | "right" | "auto";
  /** Specifies the action to be performed on a popover element being controlled by a control element. */
  popovertargetaction?: "show" | "hide" | "toggle";
};

type BaseEvents = {};

export type AuroButtonProps = {
  /** Defines whether the button will be on lighter or darker backgrounds. */
  appearance?: AuroButton["appearance"];
  /** This Boolean attribute lets you specify that the button should have input focus when the page loads, unless overridden by the user. */
  autofocus?: AuroButton["autofocus"];
  /**  */
  buttonHref?: AuroButton["buttonHref"];
  /**  */
  buttonRel?: AuroButton["buttonRel"];
  /**  */
  buttonTarget?: AuroButton["buttonTarget"];
  /**  */
  "data-active"?: AuroButton["onActive"];
  /**  */
  onActive?: AuroButton["onActive"];
  /**  */
  "data-hover"?: AuroButton["onHover"];
  /**  */
  onHover?: AuroButton["onHover"];
  /** If set to true, button will become disabled and not allow for interactions. */
  disabled?: AuroButton["disabled"];
  /** Alters the shape of the button to be full width of its parent container. */
  fluid?: AuroButton["fluid"];
  /** Defines the layout of an element. */
  layout?: AuroButton["layout"];
  /** If set to true button text will be replaced with `auro-loader` and become disabled. */
  loading?: AuroButton["loading"];
  /** DEPRECATED - Use `slot="ariaLabel.loading"` instead. */
  loadingText?: AuroButton["loadingText"];
  /** DEPRECATED - use `appearance` attribute. */
  ondark?: AuroButton["onDark"];
  /** DEPRECATED - use `appearance` attribute. */
  onDark?: AuroButton["onDark"];
  /** Defines the shape of an element. */
  shape?: AuroButton["shape"];
  /** Defines the size of an element. */
  size?: AuroButton["size"];
  /** If true, the button will be static and not respond to user interactions. */
  static?: AuroButton["static"];
  /** Populates `tabindex` to define the focusable sequence in keyboard navigation.
Must be used with "." to ensure the host element does not retain a reference to the `tabindex` attribute.
Example: `<auro-button .tabindex="${this.disabled ? '-1' : '0'}"></auro-button>`. */
  tabindex?: AuroButton["tabindex"];
  /** Populates `tabindex` to define the focusable sequence in keyboard navigation. */
  tIndex?: AuroButton["tIndex"];
  /** Sets title attribute. The information is most often shown as a tooltip text when the mouse moves over the element. */
  title?: AuroButton["title"];
  /**  */
  type?: AuroButton["type"];
  /** Defines the value associated with the button which is submitted with the form data. */
  value?: AuroButton["value"];
  /**  */
  variant?: AuroButton["variant"];
};

export type AuroButtonSolidJsProps = {
  /** Defines whether the button will be on lighter or darker backgrounds. */
  "prop:appearance"?: AuroButton["appearance"];
  /** This Boolean attribute lets you specify that the button should have input focus when the page loads, unless overridden by the user. */
  "prop:autofocus"?: AuroButton["autofocus"];
  /**  */
  "prop:buttonHref"?: AuroButton["buttonHref"];
  /**  */
  "prop:buttonRel"?: AuroButton["buttonRel"];
  /**  */
  "prop:buttonTarget"?: AuroButton["buttonTarget"];
  /**  */
  "bool:data-active"?: AuroButton["onActive"];
  /**  */
  "prop:onActive"?: AuroButton["onActive"];
  /**  */
  "bool:data-hover"?: AuroButton["onHover"];
  /**  */
  "prop:onHover"?: AuroButton["onHover"];
  /** If set to true, button will become disabled and not allow for interactions. */
  "prop:disabled"?: AuroButton["disabled"];
  /** Alters the shape of the button to be full width of its parent container. */
  "prop:fluid"?: AuroButton["fluid"];
  /** Defines the layout of an element. */
  "prop:layout"?: AuroButton["layout"];
  /** If set to true button text will be replaced with `auro-loader` and become disabled. */
  "prop:loading"?: AuroButton["loading"];
  /** DEPRECATED - Use `slot="ariaLabel.loading"` instead. */
  "prop:loadingText"?: AuroButton["loadingText"];
  /** DEPRECATED - use `appearance` attribute. */
  "bool:ondark"?: AuroButton["onDark"];
  /** DEPRECATED - use `appearance` attribute. */
  "prop:onDark"?: AuroButton["onDark"];
  /** Defines the shape of an element. */
  "prop:shape"?: AuroButton["shape"];
  /** Defines the size of an element. */
  "prop:size"?: AuroButton["size"];
  /** If true, the button will be static and not respond to user interactions. */
  "prop:static"?: AuroButton["static"];
  /** Populates `tabindex` to define the focusable sequence in keyboard navigation.
Must be used with "." to ensure the host element does not retain a reference to the `tabindex` attribute.
Example: `<auro-button .tabindex="${this.disabled ? '-1' : '0'}"></auro-button>`. */
  "prop:tabindex"?: AuroButton["tabindex"];
  /** Populates `tabindex` to define the focusable sequence in keyboard navigation. */
  "prop:tIndex"?: AuroButton["tIndex"];
  /** Sets title attribute. The information is most often shown as a tooltip text when the mouse moves over the element. */
  "prop:title"?: AuroButton["title"];
  /**  */
  "prop:type"?: AuroButton["type"];
  /** Defines the value associated with the button which is submitted with the form data. */
  "prop:value"?: AuroButton["value"];
  /**  */
  "prop:variant"?: AuroButton["variant"];

  /** Set the innerHTML of the element */
  innerHTML?: string;
  /** Set the textContent of the element */
  textContent?: string | number;
};

export type CustomElements = {
  /**
   * AuroButton is a custom element that provides a styled, accessible button with support for various states and form association.
   * It is designed to be flexible, supporting loading states, icon slots, and integration with HTML5 forms.
   *
   * ## Attributes & Properties
   *
   * Component attributes and properties that can be applied to the element or by using JavaScript.
   *
   * - `appearance`: Defines whether the button will be on lighter or darker backgrounds.
   * - `autofocus`: This Boolean attribute lets you specify that the button should have input focus when the page loads, unless overridden by the user.
   * - `buttonHref`: undefined
   * - `buttonRel`: undefined
   * - `buttonTarget`: undefined
   * - `data-active`/`onActive`: undefined
   * - `data-hover`/`onHover`: undefined
   * - `disabled`: If set to true, button will become disabled and not allow for interactions.
   * - `fluid`: Alters the shape of the button to be full width of its parent container.
   * - `layout`: Defines the layout of an element.
   * - `loading`: If set to true button text will be replaced with `auro-loader` and become disabled.
   * - `loadingText`: DEPRECATED - Use `slot="ariaLabel.loading"` instead.
   * - `ondark`/`onDark`: DEPRECATED - use `appearance` attribute.
   * - `shape`: Defines the shape of an element.
   * - `size`: Defines the size of an element.
   * - `static`: If true, the button will be static and not respond to user interactions.
   * - `tabindex`: Populates `tabindex` to define the focusable sequence in keyboard navigation.
   * Must be used with "." to ensure the host element does not retain a reference to the `tabindex` attribute.
   * Example: `<auro-button .tabindex="${this.disabled ? '-1' : '0'}"></auro-button>`.
   * - `tIndex`: Populates `tabindex` to define the focusable sequence in keyboard navigation.
   * - `title`: Sets title attribute. The information is most often shown as a tooltip text when the mouse moves over the element.
   * - `type`: undefined
   * - `value`: Defines the value associated with the button which is submitted with the form data.
   * - `variant`: undefined
   *
   * ## Methods
   *
   * Methods that can be called to access component functionality.
   *
   * - `register(name?: string = "auro-button") => void`: This will register this element with the browser.
   */
  "auro-button": Partial<AuroButtonProps & BaseProps<AuroButton> & BaseEvents>;
};

export type CustomElementsSolidJs = {
  /**
   * AuroButton is a custom element that provides a styled, accessible button with support for various states and form association.
   * It is designed to be flexible, supporting loading states, icon slots, and integration with HTML5 forms.
   *
   * ## Attributes & Properties
   *
   * Component attributes and properties that can be applied to the element or by using JavaScript.
   *
   * - `appearance`: Defines whether the button will be on lighter or darker backgrounds.
   * - `autofocus`: This Boolean attribute lets you specify that the button should have input focus when the page loads, unless overridden by the user.
   * - `buttonHref`: undefined
   * - `buttonRel`: undefined
   * - `buttonTarget`: undefined
   * - `data-active`/`onActive`: undefined
   * - `data-hover`/`onHover`: undefined
   * - `disabled`: If set to true, button will become disabled and not allow for interactions.
   * - `fluid`: Alters the shape of the button to be full width of its parent container.
   * - `layout`: Defines the layout of an element.
   * - `loading`: If set to true button text will be replaced with `auro-loader` and become disabled.
   * - `loadingText`: DEPRECATED - Use `slot="ariaLabel.loading"` instead.
   * - `ondark`/`onDark`: DEPRECATED - use `appearance` attribute.
   * - `shape`: Defines the shape of an element.
   * - `size`: Defines the size of an element.
   * - `static`: If true, the button will be static and not respond to user interactions.
   * - `tabindex`: Populates `tabindex` to define the focusable sequence in keyboard navigation.
   * Must be used with "." to ensure the host element does not retain a reference to the `tabindex` attribute.
   * Example: `<auro-button .tabindex="${this.disabled ? '-1' : '0'}"></auro-button>`.
   * - `tIndex`: Populates `tabindex` to define the focusable sequence in keyboard navigation.
   * - `title`: Sets title attribute. The information is most often shown as a tooltip text when the mouse moves over the element.
   * - `type`: undefined
   * - `value`: Defines the value associated with the button which is submitted with the form data.
   * - `variant`: undefined
   *
   * ## Methods
   *
   * Methods that can be called to access component functionality.
   *
   * - `register(name?: string = "auro-button") => void`: This will register this element with the browser.
   */
  "auro-button": Partial<
    AuroButtonProps &
      AuroButtonSolidJsProps &
      BaseProps<AuroButton> &
      BaseEvents
  >;
};

export type CustomCssProperties = {};

declare module "react" {
  namespace JSX {
    interface IntrinsicElements extends CustomElements {}
  }
}

declare module "preact" {
  namespace JSX {
    interface IntrinsicElements extends CustomElements {}
  }
}

declare module "@builder.io/qwik" {
  namespace JSX {
    interface IntrinsicElements extends CustomElements {}
  }
}

declare module "@stencil/core" {
  namespace JSX {
    interface IntrinsicElements extends CustomElements {}
  }
}

declare module "hono/jsx" {
  namespace JSX {
    interface IntrinsicElements extends CustomElements {}
  }
}

declare module "react-native" {
  namespace JSX {
    interface IntrinsicElements extends CustomElements {}
  }
}

declare module "solid-js" {
  namespace JSX {
    interface IntrinsicElements extends CustomElementsSolidJs {}
  }
}

declare global {
  namespace JSX {
    interface IntrinsicElements extends CustomElements {}
  }
}
declare global {
  namespace svelteHTML {
    interface IntrinsicElements extends CustomElements {}
  } 
}


export { AuroButton } from "./index.js";
