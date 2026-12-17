/**
 * `Partial<T>` that also accepts `null` for each member, as Svelte's own
 * attribute types do.
 */
type Nullable<T> = { [K in keyof T]?: T[K] | null | undefined };

/**
 * A `class` value: a string, or the arrays and objects Svelte 5 combines into
 * one with clsx.
 */
type ClassValue = ClassValue[] | Record<string, any> | string | number | bigint | boolean | null | undefined;

type BaseProps = {
  /** Defines the element's semantic role for accessibility APIs. */
  role?: string;
  /** The position of the element in the sequential keyboard navigation order. */
  tabindex?: number;
  /** Identifies the currently active descendant of a composite widget. */
  "aria-activedescendant"?: string;
  /** Whether assistive technologies present all, or only parts of, changed regions. */
  "aria-atomic"?: boolean | "true" | "false";
  /** Whether inputting text triggers display of one or more predictions. */
  "aria-autocomplete"?: "none" | "inline" | "list" | "both";
  /** Defines a string value that labels the current element (braille). */
  "aria-braillelabel"?: string;
  /** Defines a human-readable, author-localized abbreviated role description (braille). */
  "aria-brailleroledescription"?: string;
  /** Whether an element is being modified and assistive technologies may wait. */
  "aria-busy"?: boolean | "true" | "false";
  /** The current "checked" state of checkboxes, radio buttons, and other widgets. */
  "aria-checked"?: boolean | "false" | "mixed" | "true";
  /** Defines the total number of columns in a table, grid, or treegrid. */
  "aria-colcount"?: number;
  /** Defines an element's column index or position within a table, grid, or treegrid. */
  "aria-colindex"?: number;
  /** A human-readable text alternative of aria-colindex. */
  "aria-colindextext"?: string;
  /** Defines the number of columns spanned by a cell or gridcell. */
  "aria-colspan"?: number;
  /** Identifies the element(s) whose contents or presence are controlled by this element. */
  "aria-controls"?: string;
  /** The element that represents the current item within a container or set. */
  "aria-current"?: boolean | "false" | "true" | "page" | "step" | "location" | "date" | "time";
  /** Identifies the element(s) that describes the object. */
  "aria-describedby"?: string;
  /** Defines a string value that describes or annotates the current element. */
  "aria-description"?: string;
  /** Identifies the element that provides a detailed, extended description. */
  "aria-details"?: string;
  /** Whether the element is perceivable but disabled, so not editable or operable. */
  "aria-disabled"?: boolean | "true" | "false";
  /** What functions can be performed when a dragged object is released. */
  "aria-dropeffect"?: "none" | "copy" | "execute" | "link" | "move" | "popup";
  /** Identifies the element that provides an error message for the object. */
  "aria-errormessage"?: string;
  /** Whether the element, or another grouping element it controls, is expanded. */
  "aria-expanded"?: boolean | "true" | "false";
  /** The next element(s) in an alternate reading order of content. */
  "aria-flowto"?: string;
  /** Whether an element is in a "grabbed" state in a drag-and-drop operation. */
  "aria-grabbed"?: boolean | "true" | "false";
  /** Indicates the availability and type of an interactive popup element. */
  "aria-haspopup"?: boolean | "false" | "true" | "menu" | "listbox" | "tree" | "grid" | "dialog";
  /** Whether the element is exposed to an accessibility API. */
  "aria-hidden"?: boolean | "true" | "false";
  /** Whether the entered value does not conform to the expected format. */
  "aria-invalid"?: boolean | "false" | "true" | "grammar" | "spelling";
  /** Keyboard shortcuts an author has implemented to activate or focus an element. */
  "aria-keyshortcuts"?: string;
  /** A string value that labels the current element. */
  "aria-label"?: string;
  /** Identifies the element(s) that labels the current element. */
  "aria-labelledby"?: string;
  /** Defines the hierarchical level of an element within a structure. */
  "aria-level"?: number;
  /** Indicates that an element will be updated, and how live updates are described. */
  "aria-live"?: "off" | "assertive" | "polite";
  /** Whether an element is modal when displayed. */
  "aria-modal"?: boolean | "true" | "false";
  /** Whether a text box accepts multiple lines of input or only a single line. */
  "aria-multiline"?: boolean | "true" | "false";
  /** Whether the user may select more than one item from the current selectable descendants. */
  "aria-multiselectable"?: boolean | "true" | "false";
  /** Whether the element's orientation is horizontal, vertical, or unknown/ambiguous. */
  "aria-orientation"?: "horizontal" | "vertical";
  /** Identifies an element in order to define a visual, functional, or contextual relationship. */
  "aria-owns"?: string;
  /** A short hint intended to aid the user with data entry when the control has no value. */
  "aria-placeholder"?: string;
  /** The number or position of an item in the current set of listitems or treeitems. */
  "aria-posinset"?: number;
  /** The current "pressed" state of toggle buttons. */
  "aria-pressed"?: boolean | "false" | "mixed" | "true";
  /** Whether the element is not editable but is otherwise operable. */
  "aria-readonly"?: boolean | "true" | "false";
  /** What notifications the user agent triggers when the accessibility tree is modified. */
  "aria-relevant"?: "additions" | "additions removals" | "additions text" | "all" | "removals" | "removals additions" | "removals text" | "text" | "text additions" | "text removals";
  /** Whether user input is required on the element before a form may be submitted. */
  "aria-required"?: boolean | "true" | "false";
  /** A human-readable, author-localized description for the role of an element. */
  "aria-roledescription"?: string;
  /** Defines the total number of rows in a table, grid, or treegrid. */
  "aria-rowcount"?: number;
  /** Defines an element's row index or position within a table, grid, or treegrid. */
  "aria-rowindex"?: number;
  /** A human-readable text alternative of aria-rowindex. */
  "aria-rowindextext"?: string;
  /** Defines the number of rows spanned by a cell or gridcell. */
  "aria-rowspan"?: number;
  /** The current "selected" state of various widgets. */
  "aria-selected"?: boolean | "true" | "false";
  /** Defines the number of items in the current set of listitems or treeitems. */
  "aria-setsize"?: number;
  /** Indicates if items in a table or grid are sorted in ascending or descending order. */
  "aria-sort"?: "none" | "ascending" | "descending" | "other";
  /** Defines the maximum allowed value for a range widget. */
  "aria-valuemax"?: number;
  /** Defines the minimum allowed value for a range widget. */
  "aria-valuemin"?: number;
  /** Defines the current value for a range widget. */
  "aria-valuenow"?: number;
  /** Defines the human-readable text alternative of aria-valuenow. */
  "aria-valuetext"?: string;
  /** Custom data-* attributes for the element. */
  [key: `data-${string}`]: string | number | boolean | null | undefined;
  /** Content added between the opening and closing tags of the element */
  children?: any;
  /** Used for declaratively styling one or more elements using CSS (Cascading Stylesheets) */
  class?: ClassValue;
  /** Takes an object where the key is the class name(s) and the value is a boolean expression. When true, the class is applied, and when false, it is removed. */
  classList?: Record<string, boolean | undefined>;
  /** Specifies the text direction of the element. */
  dir?: "ltr" | "rtl" | "auto";
  /** Contains a space-separated list of the part names of the element that should be exposed on the host element. */
  exportparts?: string;
  /** Specifies whether the element should be hidden. */
  hidden?: boolean | string;
  /** A unique identifier for the element. */
  id?: string;
  /** Sets the HTML or XML markup contained within the element. */
  innerHTML?: string;
  /** Specifies the language of the element. */
  lang?: string;
  /** Contains a space-separated list of the part names of the element. Part names allows CSS to select and style specific elements in a shadow tree via the ::part pseudo-element. */
  part?: string;
  /** Use the ref attribute with a variable to assign a DOM element to the variable once the element is rendered. */
  ref?: unknown | ((e: unknown) => void);
  /** Adds a reference for a custom element slot */
  slot?: string;
  /** Prop for setting inline styles */
  style?: string | Record<string, any>;
  /** Overrides the default Tab button behavior. Avoid using values other than -1 and 0. */
  tabIndex?: number;
  /** Sets the text content of the element */
  textContent?: string;
  /** Specifies the tooltip text for the element. */
  title?: string;
  /** Passing 'no' excludes the element content from being translated. */
  translate?: "yes" | "no" | "";
};

/**
 * Globals the generator omits, mapped apart from `BaseProps` so a component's own
 * declaration of the same name wins.
 */
type AddedGlobals = {
  /** Keyboard shortcut hint for activating or focusing the element. */
  accesskey?: string;
  /** Focuses the element when it is rendered. */
  autofocus?: boolean;
  /** Whether the element's content is editable by the user. */
  contenteditable?: boolean | "true" | "false" | "inherit" | "plaintext-only";
  /** Whether the element can be dragged with the HTML Drag and Drop API. */
  draggable?: boolean | "true" | "false";
  /** Label hint for the enter key on virtual keyboards. */
  enterkeyhint?: "enter" | "done" | "go" | "next" | "previous" | "search" | "send";
  /** Makes the element and its subtree non-interactive and hidden from assistive technologies. */
  inert?: boolean | "";
  /** Hint for which virtual keyboard to display. */
  inputmode?: "none" | "text" | "tel" | "url" | "email" | "numeric" | "decimal" | "search";
  /** Name of a customized built-in element to use. */
  is?: string;
  /** Cryptographic nonce used by Content Security Policy. */
  nonce?: string;
  /** Whether the element's content is checked for spelling errors. */
  spellcheck?: boolean | "true" | "false";
  /** Designates the element as a popover; the empty string is the same as `auto`. */
  popover?: "" | "auto" | "hint" | "manual";
  /** Turns the element into a popover control button; takes the ID of the popover element to control. */
  popovertarget?: string;
  /** The action to perform on the popover element controlled by this element. */
  popovertargetaction?: "show" | "hide" | "toggle";
  /** How text typed into the element is capitalized on virtual keyboards. */
  autocapitalize?: "characters" | "off" | "on" | "none" | "sentences" | "words";
  /** Whether the browser corrects spelling as the user types. */
  autocorrect?: "on" | "off" | "";
  /** Whether the browser offers writing suggestions for the element's content. */
  writingsuggestions?: boolean | "true" | "false";
  /** The global identifier of a microdata item. */
  itemid?: string;
  /** Adds a microdata property to an item. */
  itemprop?: string;
  /** IDs of elements elsewhere in the document that hold more properties of this microdata item. */
  itemref?: string;
  /** Creates a microdata item. */
  itemscope?: boolean;
  /** The URL of the vocabulary that defines the microdata item's properties. */
  itemtype?: string;
  /** Binds the element's `clientWidth` (read-only). */
  "bind:clientWidth"?: number;
  /** Binds the element's `clientHeight` (read-only). */
  "bind:clientHeight"?: number;
  /** Binds the element's `offsetWidth` (read-only). */
  "bind:offsetWidth"?: number;
  /** Binds the element's `offsetHeight` (read-only). */
  "bind:offsetHeight"?: number;
  /** Binds the element's content rectangle from a `ResizeObserver` (read-only). */
  "bind:contentRect"?: DOMRectReadOnly;
  /** Binds the element's content box size from a `ResizeObserver` (read-only). */
  "bind:contentBoxSize"?: ResizeObserverSize[];
  /** Binds the element's border box size from a `ResizeObserver` (read-only). */
  "bind:borderBoxSize"?: ResizeObserverSize[];
  /** Binds the element's content box size in device pixels from a `ResizeObserver` (read-only). */
  "bind:devicePixelContentBoxSize"?: ResizeObserverSize[];
  /** Binds whether the element has focus (read-only). */
  "bind:focused"?: boolean;
  /** Binds the element's `innerHTML`. The element must be `contenteditable`. */
  "bind:innerHTML"?: string;
  /** Binds the element's `innerText`. The element must be `contenteditable`. */
  "bind:innerText"?: string;
  /** Binds the element's `textContent`. The element must be `contenteditable`. */
  "bind:textContent"?: string;
};

/**
 * An event handler whose `currentTarget` is the element it's on, the shape of
 * Svelte's own `EventHandler` type.
 */
type EventHandler<E, T> = (event: E & { currentTarget: EventTarget & T }) => any;

/**
 * The DOM event type `Name`, or `Event` when this TypeScript release's lib.dom
 * doesn't declare it.
 */
type DomEvent<Name extends string> = typeof globalThis extends Record<Name, { prototype: infer E }> ? E : Event;

type BaseEvents<T> = {
  // Clipboard events
  "on:copy"?: EventHandler<ClipboardEvent, T>;
  oncopy?: EventHandler<ClipboardEvent, T>;
  oncopycapture?: EventHandler<ClipboardEvent, T>;
  "on:cut"?: EventHandler<ClipboardEvent, T>;
  oncut?: EventHandler<ClipboardEvent, T>;
  oncutcapture?: EventHandler<ClipboardEvent, T>;
  "on:paste"?: EventHandler<ClipboardEvent, T>;
  onpaste?: EventHandler<ClipboardEvent, T>;
  onpastecapture?: EventHandler<ClipboardEvent, T>;
  // Composition events
  "on:compositionend"?: EventHandler<CompositionEvent, T>;
  oncompositionend?: EventHandler<CompositionEvent, T>;
  oncompositionendcapture?: EventHandler<CompositionEvent, T>;
  "on:compositionstart"?: EventHandler<CompositionEvent, T>;
  oncompositionstart?: EventHandler<CompositionEvent, T>;
  oncompositionstartcapture?: EventHandler<CompositionEvent, T>;
  "on:compositionupdate"?: EventHandler<CompositionEvent, T>;
  oncompositionupdate?: EventHandler<CompositionEvent, T>;
  oncompositionupdatecapture?: EventHandler<CompositionEvent, T>;
  // Focus events
  "on:focus"?: EventHandler<FocusEvent, T>;
  onfocus?: EventHandler<FocusEvent, T>;
  onfocuscapture?: EventHandler<FocusEvent, T>;
  "on:focusin"?: EventHandler<FocusEvent, T>;
  onfocusin?: EventHandler<FocusEvent, T>;
  onfocusincapture?: EventHandler<FocusEvent, T>;
  "on:focusout"?: EventHandler<FocusEvent, T>;
  onfocusout?: EventHandler<FocusEvent, T>;
  onfocusoutcapture?: EventHandler<FocusEvent, T>;
  "on:blur"?: EventHandler<FocusEvent, T>;
  onblur?: EventHandler<FocusEvent, T>;
  onblurcapture?: EventHandler<FocusEvent, T>;
  // Form events
  "on:change"?: EventHandler<Event, T>;
  onchange?: EventHandler<Event, T>;
  onchangecapture?: EventHandler<Event, T>;
  "on:beforeinput"?: EventHandler<InputEvent, T>;
  onbeforeinput?: EventHandler<InputEvent, T>;
  onbeforeinputcapture?: EventHandler<InputEvent, T>;
  "on:input"?: EventHandler<Event, T>;
  oninput?: EventHandler<Event, T>;
  oninputcapture?: EventHandler<Event, T>;
  "on:reset"?: EventHandler<Event, T>;
  onreset?: EventHandler<Event, T>;
  onresetcapture?: EventHandler<Event, T>;
  "on:submit"?: EventHandler<SubmitEvent, T>;
  onsubmit?: EventHandler<SubmitEvent, T>;
  onsubmitcapture?: EventHandler<SubmitEvent, T>;
  "on:invalid"?: EventHandler<Event, T>;
  oninvalid?: EventHandler<Event, T>;
  oninvalidcapture?: EventHandler<Event, T>;
  "on:formdata"?: EventHandler<FormDataEvent, T>;
  onformdata?: EventHandler<FormDataEvent, T>;
  onformdatacapture?: EventHandler<FormDataEvent, T>;
  // Resource events
  "on:load"?: EventHandler<Event, T>;
  onload?: EventHandler<Event, T>;
  onloadcapture?: EventHandler<Event, T>;
  "on:error"?: EventHandler<Event, T>;
  onerror?: EventHandler<Event, T>;
  onerrorcapture?: EventHandler<Event, T>;
  // Popover events
  "on:beforetoggle"?: EventHandler<DomEvent<"ToggleEvent">, T>;
  onbeforetoggle?: EventHandler<DomEvent<"ToggleEvent">, T>;
  onbeforetogglecapture?: EventHandler<DomEvent<"ToggleEvent">, T>;
  "on:toggle"?: EventHandler<DomEvent<"ToggleEvent">, T>;
  ontoggle?: EventHandler<DomEvent<"ToggleEvent">, T>;
  ontogglecapture?: EventHandler<DomEvent<"ToggleEvent">, T>;
  // Content visibility events
  "on:contentvisibilityautostatechange"?: EventHandler<DomEvent<"ContentVisibilityAutoStateChangeEvent">, T>;
  oncontentvisibilityautostatechange?: EventHandler<DomEvent<"ContentVisibilityAutoStateChangeEvent">, T>;
  oncontentvisibilityautostatechangecapture?: EventHandler<DomEvent<"ContentVisibilityAutoStateChangeEvent">, T>;
  // Keyboard events
  "on:keydown"?: EventHandler<KeyboardEvent, T>;
  onkeydown?: EventHandler<KeyboardEvent, T>;
  onkeydowncapture?: EventHandler<KeyboardEvent, T>;
  "on:keypress"?: EventHandler<KeyboardEvent, T>;
  onkeypress?: EventHandler<KeyboardEvent, T>;
  onkeypresscapture?: EventHandler<KeyboardEvent, T>;
  "on:keyup"?: EventHandler<KeyboardEvent, T>;
  onkeyup?: EventHandler<KeyboardEvent, T>;
  onkeyupcapture?: EventHandler<KeyboardEvent, T>;
  // Media events
  "on:abort"?: EventHandler<Event, T>;
  onabort?: EventHandler<Event, T>;
  onabortcapture?: EventHandler<Event, T>;
  "on:canplay"?: EventHandler<Event, T>;
  oncanplay?: EventHandler<Event, T>;
  oncanplaycapture?: EventHandler<Event, T>;
  "on:canplaythrough"?: EventHandler<Event, T>;
  oncanplaythrough?: EventHandler<Event, T>;
  oncanplaythroughcapture?: EventHandler<Event, T>;
  "on:cuechange"?: EventHandler<Event, T>;
  oncuechange?: EventHandler<Event, T>;
  oncuechangecapture?: EventHandler<Event, T>;
  "on:durationchange"?: EventHandler<Event, T>;
  ondurationchange?: EventHandler<Event, T>;
  ondurationchangecapture?: EventHandler<Event, T>;
  "on:emptied"?: EventHandler<Event, T>;
  onemptied?: EventHandler<Event, T>;
  onemptiedcapture?: EventHandler<Event, T>;
  "on:encrypted"?: EventHandler<Event, T>;
  onencrypted?: EventHandler<Event, T>;
  onencryptedcapture?: EventHandler<Event, T>;
  "on:ended"?: EventHandler<Event, T>;
  onended?: EventHandler<Event, T>;
  onendedcapture?: EventHandler<Event, T>;
  "on:loadeddata"?: EventHandler<Event, T>;
  onloadeddata?: EventHandler<Event, T>;
  onloadeddatacapture?: EventHandler<Event, T>;
  "on:loadedmetadata"?: EventHandler<Event, T>;
  onloadedmetadata?: EventHandler<Event, T>;
  onloadedmetadatacapture?: EventHandler<Event, T>;
  "on:loadstart"?: EventHandler<Event, T>;
  onloadstart?: EventHandler<Event, T>;
  onloadstartcapture?: EventHandler<Event, T>;
  "on:pause"?: EventHandler<Event, T>;
  onpause?: EventHandler<Event, T>;
  onpausecapture?: EventHandler<Event, T>;
  "on:play"?: EventHandler<Event, T>;
  onplay?: EventHandler<Event, T>;
  onplaycapture?: EventHandler<Event, T>;
  "on:playing"?: EventHandler<Event, T>;
  onplaying?: EventHandler<Event, T>;
  onplayingcapture?: EventHandler<Event, T>;
  "on:progress"?: EventHandler<Event, T>;
  onprogress?: EventHandler<Event, T>;
  onprogresscapture?: EventHandler<Event, T>;
  "on:ratechange"?: EventHandler<Event, T>;
  onratechange?: EventHandler<Event, T>;
  onratechangecapture?: EventHandler<Event, T>;
  "on:seeked"?: EventHandler<Event, T>;
  onseeked?: EventHandler<Event, T>;
  onseekedcapture?: EventHandler<Event, T>;
  "on:seeking"?: EventHandler<Event, T>;
  onseeking?: EventHandler<Event, T>;
  onseekingcapture?: EventHandler<Event, T>;
  "on:stalled"?: EventHandler<Event, T>;
  onstalled?: EventHandler<Event, T>;
  onstalledcapture?: EventHandler<Event, T>;
  "on:suspend"?: EventHandler<Event, T>;
  onsuspend?: EventHandler<Event, T>;
  onsuspendcapture?: EventHandler<Event, T>;
  "on:timeupdate"?: EventHandler<Event, T>;
  ontimeupdate?: EventHandler<Event, T>;
  ontimeupdatecapture?: EventHandler<Event, T>;
  "on:volumechange"?: EventHandler<Event, T>;
  onvolumechange?: EventHandler<Event, T>;
  onvolumechangecapture?: EventHandler<Event, T>;
  "on:waiting"?: EventHandler<Event, T>;
  onwaiting?: EventHandler<Event, T>;
  onwaitingcapture?: EventHandler<Event, T>;
  // Mouse and drag events
  "on:auxclick"?: EventHandler<MouseEvent, T>;
  onauxclick?: EventHandler<MouseEvent, T>;
  onauxclickcapture?: EventHandler<MouseEvent, T>;
  "on:click"?: EventHandler<MouseEvent, T>;
  onclick?: EventHandler<MouseEvent, T>;
  onclickcapture?: EventHandler<MouseEvent, T>;
  "on:contextmenu"?: EventHandler<MouseEvent, T>;
  oncontextmenu?: EventHandler<MouseEvent, T>;
  oncontextmenucapture?: EventHandler<MouseEvent, T>;
  "on:dblclick"?: EventHandler<MouseEvent, T>;
  ondblclick?: EventHandler<MouseEvent, T>;
  ondblclickcapture?: EventHandler<MouseEvent, T>;
  "on:drag"?: EventHandler<DragEvent, T>;
  ondrag?: EventHandler<DragEvent, T>;
  ondragcapture?: EventHandler<DragEvent, T>;
  "on:dragend"?: EventHandler<DragEvent, T>;
  ondragend?: EventHandler<DragEvent, T>;
  ondragendcapture?: EventHandler<DragEvent, T>;
  "on:dragenter"?: EventHandler<DragEvent, T>;
  ondragenter?: EventHandler<DragEvent, T>;
  ondragentercapture?: EventHandler<DragEvent, T>;
  "on:dragexit"?: EventHandler<DragEvent, T>;
  ondragexit?: EventHandler<DragEvent, T>;
  ondragexitcapture?: EventHandler<DragEvent, T>;
  "on:dragleave"?: EventHandler<DragEvent, T>;
  ondragleave?: EventHandler<DragEvent, T>;
  ondragleavecapture?: EventHandler<DragEvent, T>;
  "on:dragover"?: EventHandler<DragEvent, T>;
  ondragover?: EventHandler<DragEvent, T>;
  ondragovercapture?: EventHandler<DragEvent, T>;
  "on:dragstart"?: EventHandler<DragEvent, T>;
  ondragstart?: EventHandler<DragEvent, T>;
  ondragstartcapture?: EventHandler<DragEvent, T>;
  "on:drop"?: EventHandler<DragEvent, T>;
  ondrop?: EventHandler<DragEvent, T>;
  ondropcapture?: EventHandler<DragEvent, T>;
  "on:mousedown"?: EventHandler<MouseEvent, T>;
  onmousedown?: EventHandler<MouseEvent, T>;
  onmousedowncapture?: EventHandler<MouseEvent, T>;
  "on:mouseenter"?: EventHandler<MouseEvent, T>;
  onmouseenter?: EventHandler<MouseEvent, T>;
  "on:mouseleave"?: EventHandler<MouseEvent, T>;
  onmouseleave?: EventHandler<MouseEvent, T>;
  "on:mousemove"?: EventHandler<MouseEvent, T>;
  onmousemove?: EventHandler<MouseEvent, T>;
  onmousemovecapture?: EventHandler<MouseEvent, T>;
  "on:mouseout"?: EventHandler<MouseEvent, T>;
  onmouseout?: EventHandler<MouseEvent, T>;
  onmouseoutcapture?: EventHandler<MouseEvent, T>;
  "on:mouseover"?: EventHandler<MouseEvent, T>;
  onmouseover?: EventHandler<MouseEvent, T>;
  onmouseovercapture?: EventHandler<MouseEvent, T>;
  "on:mouseup"?: EventHandler<MouseEvent, T>;
  onmouseup?: EventHandler<MouseEvent, T>;
  onmouseupcapture?: EventHandler<MouseEvent, T>;
  // Selection events
  "on:select"?: EventHandler<Event, T>;
  onselect?: EventHandler<Event, T>;
  onselectcapture?: EventHandler<Event, T>;
  "on:selectionchange"?: EventHandler<Event, T>;
  onselectionchange?: EventHandler<Event, T>;
  onselectionchangecapture?: EventHandler<Event, T>;
  "on:selectstart"?: EventHandler<Event, T>;
  onselectstart?: EventHandler<Event, T>;
  onselectstartcapture?: EventHandler<Event, T>;
  // Touch events
  "on:touchcancel"?: EventHandler<TouchEvent, T>;
  ontouchcancel?: EventHandler<TouchEvent, T>;
  ontouchcancelcapture?: EventHandler<TouchEvent, T>;
  "on:touchend"?: EventHandler<TouchEvent, T>;
  ontouchend?: EventHandler<TouchEvent, T>;
  ontouchendcapture?: EventHandler<TouchEvent, T>;
  "on:touchmove"?: EventHandler<TouchEvent, T>;
  ontouchmove?: EventHandler<TouchEvent, T>;
  ontouchmovecapture?: EventHandler<TouchEvent, T>;
  "on:touchstart"?: EventHandler<TouchEvent, T>;
  ontouchstart?: EventHandler<TouchEvent, T>;
  ontouchstartcapture?: EventHandler<TouchEvent, T>;
  // Pointer events
  "on:gotpointercapture"?: EventHandler<PointerEvent, T>;
  ongotpointercapture?: EventHandler<PointerEvent, T>;
  ongotpointercapturecapture?: EventHandler<PointerEvent, T>;
  "on:pointercancel"?: EventHandler<PointerEvent, T>;
  onpointercancel?: EventHandler<PointerEvent, T>;
  onpointercancelcapture?: EventHandler<PointerEvent, T>;
  "on:pointerdown"?: EventHandler<PointerEvent, T>;
  onpointerdown?: EventHandler<PointerEvent, T>;
  onpointerdowncapture?: EventHandler<PointerEvent, T>;
  "on:pointerenter"?: EventHandler<PointerEvent, T>;
  onpointerenter?: EventHandler<PointerEvent, T>;
  onpointerentercapture?: EventHandler<PointerEvent, T>;
  "on:pointerleave"?: EventHandler<PointerEvent, T>;
  onpointerleave?: EventHandler<PointerEvent, T>;
  onpointerleavecapture?: EventHandler<PointerEvent, T>;
  "on:pointermove"?: EventHandler<PointerEvent, T>;
  onpointermove?: EventHandler<PointerEvent, T>;
  onpointermovecapture?: EventHandler<PointerEvent, T>;
  "on:pointerout"?: EventHandler<PointerEvent, T>;
  onpointerout?: EventHandler<PointerEvent, T>;
  onpointeroutcapture?: EventHandler<PointerEvent, T>;
  "on:pointerover"?: EventHandler<PointerEvent, T>;
  onpointerover?: EventHandler<PointerEvent, T>;
  onpointerovercapture?: EventHandler<PointerEvent, T>;
  "on:pointerup"?: EventHandler<PointerEvent, T>;
  onpointerup?: EventHandler<PointerEvent, T>;
  onpointerupcapture?: EventHandler<PointerEvent, T>;
  "on:lostpointercapture"?: EventHandler<PointerEvent, T>;
  onlostpointercapture?: EventHandler<PointerEvent, T>;
  onlostpointercapturecapture?: EventHandler<PointerEvent, T>;
  // Gamepad events
  "on:gamepadconnected"?: EventHandler<GamepadEvent, T>;
  ongamepadconnected?: EventHandler<GamepadEvent, T>;
  "on:gamepaddisconnected"?: EventHandler<GamepadEvent, T>;
  ongamepaddisconnected?: EventHandler<GamepadEvent, T>;
  // Scroll and resize events
  "on:scroll"?: EventHandler<UIEvent, T>;
  onscroll?: EventHandler<UIEvent, T>;
  onscrollcapture?: EventHandler<UIEvent, T>;
  "on:scrollend"?: EventHandler<UIEvent, T>;
  onscrollend?: EventHandler<UIEvent, T>;
  onscrollendcapture?: EventHandler<UIEvent, T>;
  "on:resize"?: EventHandler<UIEvent, T>;
  onresize?: EventHandler<UIEvent, T>;
  onresizecapture?: EventHandler<UIEvent, T>;
  // Wheel events
  "on:wheel"?: EventHandler<WheelEvent, T>;
  onwheel?: EventHandler<WheelEvent, T>;
  onwheelcapture?: EventHandler<WheelEvent, T>;
  // Animation events
  "on:animationstart"?: EventHandler<AnimationEvent, T>;
  onanimationstart?: EventHandler<AnimationEvent, T>;
  onanimationstartcapture?: EventHandler<AnimationEvent, T>;
  "on:animationend"?: EventHandler<AnimationEvent, T>;
  onanimationend?: EventHandler<AnimationEvent, T>;
  onanimationendcapture?: EventHandler<AnimationEvent, T>;
  "on:animationiteration"?: EventHandler<AnimationEvent, T>;
  onanimationiteration?: EventHandler<AnimationEvent, T>;
  onanimationiterationcapture?: EventHandler<AnimationEvent, T>;
  // Transition events
  "on:transitionstart"?: EventHandler<TransitionEvent, T>;
  ontransitionstart?: EventHandler<TransitionEvent, T>;
  ontransitionstartcapture?: EventHandler<TransitionEvent, T>;
  "on:transitionrun"?: EventHandler<TransitionEvent, T>;
  ontransitionrun?: EventHandler<TransitionEvent, T>;
  ontransitionruncapture?: EventHandler<TransitionEvent, T>;
  "on:transitionend"?: EventHandler<TransitionEvent, T>;
  ontransitionend?: EventHandler<TransitionEvent, T>;
  ontransitionendcapture?: EventHandler<TransitionEvent, T>;
  "on:transitioncancel"?: EventHandler<TransitionEvent, T>;
  ontransitioncancel?: EventHandler<TransitionEvent, T>;
  ontransitioncancelcapture?: EventHandler<TransitionEvent, T>;
  // Svelte transition events
  "on:outrostart"?: EventHandler<CustomEvent<null>, T>;
  onoutrostart?: EventHandler<CustomEvent<null>, T>;
  onoutrostartcapture?: EventHandler<CustomEvent<null>, T>;
  "on:outroend"?: EventHandler<CustomEvent<null>, T>;
  onoutroend?: EventHandler<CustomEvent<null>, T>;
  onoutroendcapture?: EventHandler<CustomEvent<null>, T>;
  "on:introstart"?: EventHandler<CustomEvent<null>, T>;
  onintrostart?: EventHandler<CustomEvent<null>, T>;
  onintrostartcapture?: EventHandler<CustomEvent<null>, T>;
  "on:introend"?: EventHandler<CustomEvent<null>, T>;
  onintroend?: EventHandler<CustomEvent<null>, T>;
  onintroendcapture?: EventHandler<CustomEvent<null>, T>;
  // Message events
  "on:message"?: EventHandler<MessageEvent, T>;
  onmessage?: EventHandler<MessageEvent, T>;
  onmessagecapture?: EventHandler<MessageEvent, T>;
  "on:messageerror"?: EventHandler<MessageEvent, T>;
  onmessageerror?: EventHandler<MessageEvent, T>;
  onmessageerrorcapture?: EventHandler<MessageEvent, T>;
  // Document events
  "on:visibilitychange"?: EventHandler<Event, T>;
  onvisibilitychange?: EventHandler<Event, T>;
  onvisibilitychangecapture?: EventHandler<Event, T>;
  // Other global events
  "on:beforematch"?: EventHandler<Event, T>;
  onbeforematch?: EventHandler<Event, T>;
  onbeforematchcapture?: EventHandler<Event, T>;
  "on:cancel"?: EventHandler<Event, T>;
  oncancel?: EventHandler<Event, T>;
  oncancelcapture?: EventHandler<Event, T>;
  "on:close"?: EventHandler<Event, T>;
  onclose?: EventHandler<Event, T>;
  onclosecapture?: EventHandler<Event, T>;
  "on:fullscreenchange"?: EventHandler<Event, T>;
  onfullscreenchange?: EventHandler<Event, T>;
  onfullscreenchangecapture?: EventHandler<Event, T>;
  "on:fullscreenerror"?: EventHandler<Event, T>;
  onfullscreenerror?: EventHandler<Event, T>;
  onfullscreenerrorcapture?: EventHandler<Event, T>;
};

type AuroButtonProps = {
  /** 【myapp-button】 Disables the button. */
  disabled?: boolean;
  /** 【myapp-button】 Stretches to full width. */
  fluid?: boolean;
  /** 【myapp-button】 Visual style variant. */
  variant?: "primary" | "secondary" | "tertiary" | "ghost" | "flat";

  /** 【myapp-button】 Fired on activation. */
  "on:click"?: EventHandler<CustomEvent<any>, HTMLElement>;
  "onclick"?: EventHandler<CustomEvent<any>, HTMLElement>;
};

type AuroInputProps = {
  /** 【legacy-input】 Marks the field as required. */
  required?: boolean;
};

export type CustomElements = {
  /**
   * A clickable button styled per the Auro Design System.
   * ---
   *
   *
   * ### **Events:**
   *  - **click** - Fired on activation.
   *
   * ### **Slots:**
   *  - _default_ - Button label content.
   *
   * ### **CSS Parts:**
   *  - **button** - The native button element.
   * - **contentWrapper** - Wraps the slotted label.
   * - **link** - The anchor when rendered as a link.
   * - **loader** - The loading indicator.
   * - **text** - The button label text.
   */
  "myapp-button": Nullable<Omit<AuroButtonProps, keyof BaseProps> & BaseProps & Omit<AddedGlobals, keyof AuroButtonProps> & Omit<BaseEvents<HTMLElement>, keyof AuroButtonProps>>;

  /**
   * A text input field with built-in validation.
   * ---
   *
   *
   * ### **Slots:**
   *  - **label** - The field label.
   */
  "legacy-input": Nullable<Omit<AuroInputProps, keyof BaseProps> & BaseProps & Omit<AddedGlobals, keyof AuroInputProps> & Omit<BaseEvents<HTMLElement>, keyof AuroInputProps>>;
};

declare global {
  namespace svelteHTML {
    // eslint-disable-next-line @typescript-eslint/no-empty-interface
    interface IntrinsicElements extends CustomElements {}
  }
}
