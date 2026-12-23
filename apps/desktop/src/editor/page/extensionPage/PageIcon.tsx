/**
 * An icon a page's node names (`icon`: a toolbar's button, a list's row): a
 * codicon by VS Code's name, from the library Monaco has. `<name>~spin` is
 * VS Code's way to say that something is on its way, and is the one spinner.
 */

import "monaco-editor/base/common/codicons.js";
import { getCodiconFontCharacters } from "monaco-editor/base/common/codiconsUtil.js";

/** Names already said to be none, so a page drawn often says it once. */
const said = new Set<string>();

export function PageIcon({ icon }: { readonly icon: string }) {
  const [name = "", modifier] = icon.split("~");
  if (modifier === "spin")
    return <span className="mac-spinner" aria-hidden="true" />;
  const character = getCodiconFontCharacters()[name];
  if (character === undefined) {
    if (!said.has(name)) {
      said.add(name);
      console.error(
        `an extension's page names the icon "${name}", which is no codicon: nothing is drawn for it`,
      );
    }
    return null;
  }
  return (
    <span
      className="mac-icon"
      data-icon={String.fromCodePoint(character)}
      aria-hidden="true"
    />
  );
}
