/**
 * A place in DevHub's menus as running text names it (「設定 ▸ 拡張機能」): one
 * name, so it is never broken across two lines, wherever it is drawn. A line
 * may break between any two Japanese characters, and before and after a space;
 * a word joiner between its characters and a no-break space on each side of `▸`
 * leave it no place to break, with no element of its own, so plain text and
 * Markdown keep it alike.
 *
 * DevHub writes every such path with these, never by hand.
 */

import {
  SETTINGS_SECTION_NAMES,
  type SettingsSection,
} from "./settingsSections.js";

/** U+2060 WORD JOINER: no line break here, and nothing drawn. */
const JOINER = "⁠";
const STEP = " ▸ ";

/** `menuPath("設定", "拡張機能")`. */
export function menuPath(...steps: readonly string[]): string {
  return steps.map((step) => [...step].join(JOINER)).join(STEP);
}

export function settingsPath(
  section: SettingsSection,
  ...within: readonly string[]
): string {
  return menuPath("設定", SETTINGS_SECTION_NAMES[section], ...within);
}
