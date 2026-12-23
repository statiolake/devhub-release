/**
 * What an extension's web frame may name (`docs/extensions.md`, "The UI
 * parts"): each public class, by the primitive of DevHub's that it is, and
 * the public tokens. The build (`scripts/build-frame-parts.mjs`) takes the
 * rules of these primitives out of DevHub's own sheets and writes them under
 * the public names, so a frame's `dh-button` is DevHub's `.mac-button` and a
 * change to the one is a change to the other.
 *
 * A name is here once it is offered: taking one away, or giving it another
 * meaning, is a change of the extension API's version.
 */

import { CODE_COLORS } from "../model/palette.js";

/** Public class (after `dh-`) by DevHub's class. */
export const PART_CLASSES: Readonly<Record<string, string>> = {
  // Text.
  "mac-message": "message",
  "mac-caption": "caption",
  "mac-mono": "mono",
  "mac-sr-only": "sr-only",
  "conversation-selectable": "selectable",
  // Buttons.
  "mac-button": "button",
  "mac-icon-button": "icon-button",
  "mac-button-glyph": "button-glyph",
  "mac-spinner": "spinner",
  "mac-segmented": "segmented",
  // Fields.
  "mac-field": "field",
  "mac-field-box": "field-box",
  "mac-field-note": "field-note",
  "mac-popup": "select",
  "mac-checkbox": "checkbox",
  "mac-switch": "switch",
  // Rows.
  "mac-hit": "hit",
  "mac-list": "list",
  "mac-list-row": "row",
  "mac-list-glyph": "row-glyph",
  "mac-list-text": "row-text",
  "mac-list-title": "row-title",
  "mac-list-subtitle": "row-subtitle",
  "mac-twisty": "twisty",
  "mac-path": "path",
  "mac-path-head": "path-head",
  "mac-path-tail": "path-tail",
  // Tabs inside a page.
  "mac-inner-tabs": "tabs",
  "mac-inner-tab": "tab",
  "mac-inner-tab-name": "tab-name",
  "mac-inner-tab-title": "tab-title",
  "mac-inner-tab-close": "tab-close",
  // Marks.
  "mac-badge": "badge",
  "mac-flag": "flag",
  "mac-keycap": "keycap",
  "mac-count": "count",
  "mac-icon": "icon",
  "mac-severity": "severity",
  "mac-severity-error": "severity-error",
  "mac-severity-warning": "severity-warning",
  "mac-severity-info": "severity-info",
  "mac-severity-hint": "severity-hint",
  "mac-status": "status",
  "mac-status-marks": "status-marks",
  "mac-status-mark": "status-mark",
  "mac-status-was": "status-was",
  "mac-status-word": "status-word",
  "mac-progress": "progress",
  "mac-progress-bar": "progress-bar",
  "mac-place-chip": "place-chip",
  "mac-place-chip-glyph": "place-chip-glyph",
  "mac-place-chip-name": "place-chip-name",
  "mac-place-chip-sub": "place-chip-sub",
  "mac-card": "card",
  // Floats.
  "mac-float": "float",
  "mac-float-section": "float-section",
  "mac-float-code": "float-code",
  "mac-menu": "menu",
  "mac-menu-intro": "menu-intro",
  "mac-menu-check": "menu-check",
  "mac-dialog": "dialog",
  "mac-dialog-title": "dialog-title",
  "mac-dialog-question": "dialog-question",
  "mac-dialog-note": "dialog-note",
  "mac-answers": "answers",
  // The parts of a page.
  "mac-toolbar": "toolbar",
  "mac-toolbar-text": "toolbar-text",
  "mac-sash": "splitter",
  "is-resizing-row": "resizing-row",
  "is-resizing-column": "resizing-column",
  // Nothing, a wait, a failure.
  "mac-empty": "empty",
  "mac-empty-glyph": "empty-glyph",
  "mac-empty-title": "empty-title",
  "mac-empty-message": "empty-message",
  "mac-empty-actions": "empty-actions",
  "mac-wait": "wait",
  "mac-wait-line": "wait-line",
};

/** Of these, the ones that carry no look of their own: a hook in a part's structure. */
export const PART_HOOKS: readonly string[] = ["mac-status-word"];

/**
 * The Editor's colours and size for code a frame draws itself (after
 * `--dh-`). They are the theme's and the settings' alone (`codeColors`,
 * `--code-size`): no sheet has a value of its own for them.
 */
export const CODE_TOKENS: readonly string[] = [
  ...CODE_COLORS.map((name) => `code-${name}`),
  "code-size",
];

/** Public tokens (after `--dh-`), DevHub's own names. */
export const PART_TOKENS: readonly string[] = [
  // Grounds and ink.
  "chrome",
  "surface",
  "sunken",
  "raised",
  "ground",
  "primary",
  "secondary",
  "tertiary",
  "accent",
  "accent-ink",
  "line",
  "line-soft",
  "line-strong",
  "wash",
  "wash-strong",
  "selection",
  "selection-focused",
  "focus-ring",
  "severity-error",
  "severity-error-wash",
  "severity-warning",
  "severity-warning-wash",
  "severity-info",
  "severity-info-wash",
  "severity-hint",
  "severity-hint-wash",
  "status-working",
  "status-waiting",
  "status-idle",
  "status-done",
  "status-error",
  // Sizes.
  "space-1",
  "space-2",
  "space-3",
  "space-4",
  "space-5",
  "space-6",
  "space-8",
  "inset",
  "gutter",
  "hairline",
  "radius-small",
  "radius-medium",
  "radius-large",
  "radius-pill",
  "control-height",
  "control-height-small",
  "row-height",
  "row-height-double",
  "strip-height",
  "handle-span",
  "icon-size",
  "icon-size-small",
  "measure",
  "float-width",
  // Type.
  "font-ui",
  "font-mono",
  "text-caption",
  "text-small",
  "text-body",
  "text-title",
  "text-heading",
  "weight-regular",
  "weight-medium",
  "weight-semibold",
  "leading",
  "leading-tight",
  "leading-heading",
  "leading-code",
  // Height and order.
  "elevation-float",
  "elevation-modal",
  "scrim",
  "z-sticky",
  // Motion.
  "motion-fast",
  "motion-base",
  "motion-slow",
  "motion-exit",
  "motion-rise",
  "motion-travel",
  "ease-enter",
  "ease-exit",
  "ease-standard",
  "wait-after",
];
