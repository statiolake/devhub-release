/**
 * What a control drawn as a picture is called (`docs/design-language.md`,
 * "Controls"). The tooltip is the name, unless it says more (its keys, why it
 * is off).
 */
export const named = (name: string, tooltip: string = name) => ({
  "aria-label": name,
  title: tooltip,
});
