/**
 * The document's table of the Editor's own keys (`docs/keybindings.md`)
 * against the entries' declarations: every key it gives is bound to a
 * command of its row, and every key of those commands is in it.
 */

import { expect, it } from "vitest";
import { coded, table } from "../../model/documents.testKit";
import { PLATFORMS } from "../../model/keyNotation";
import { ACT_KEYS } from "../../model/vimKeys";
import { builtinRegistry } from "./builtins";
import { parseKeys, printKeys } from "./keys";

/** The rows: the keys each gives, and the commands it gives them for. */
const said = table(
  "docs/keybindings.md",
  "### The Editor's own keys",
  "Key (mode)",
).map(([keys = "", , command = ""]) => ({
  keys: coded(keys).map((one) => printKeys(parseKeys(one))),
  commands: coded(command).filter((one) => /^\w+:\w+$/u.test(one)),
}));

it("gives the keys the declarations have, no other and none less", () => {
  const acts: readonly string[] = Object.values(ACT_KEYS);
  const bound = PLATFORMS.flatMap((platform) =>
    builtinRegistry(platform)
      .bindings()
      .flatMap(({ keys, sources }) =>
        sources.map((source) => ({
          keys: printKeys(keys),
          command: source,
        })),
      ),
  ).filter(({ keys }) => !acts.includes(keys));
  expect(said.length).toBeGreaterThan(10);
  for (const { keys, commands } of said) {
    const declared = bound
      .filter(({ command }) => commands.includes(command))
      .map((one) => one.keys);
    expect(new Set(keys), commands.join(" ")).toEqual(new Set(declared));
  }
});
