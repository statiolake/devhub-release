/**
 * What a Workspace's Agents may do with its browser (`[browser] mode`,
 * `docs/browser.md`), as the right area's tab row and the phone's Browser
 * panel offer it.
 */
export const BROWSER_MODES = [
  { mode: "full", label: "Full Access" },
  { mode: "secret", label: "Secret Containers Only" },
  { mode: "off", label: "OFF" },
] as const;
