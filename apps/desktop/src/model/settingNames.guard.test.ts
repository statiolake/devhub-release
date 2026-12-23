/**
 * A sentence that names a setting names one the tables declare
 * (`configTables/`): the person who is told which key to write is never sent
 * to one DevHub refuses. Read are the sentences in Japanese that name a table
 * as the file writes it, `[orchestrator]` or `[[ssh.keys]]`, on one line of
 * the source; of each, the table, the key right after it (`[secrets]
 * for_agents`, `[agents] の agent_access`) and any it is told to write
 * (`passphrase = …`). The tables' own words are theirs: they name the keys
 * they refuse, and hold whole pieces of the file.
 */

import { describe, expect, it } from "vitest";
import { declaredAt } from "./configTables/declare.js";
import { SETTINGS_FILE } from "./configTables/index.js";
import { shippedSources, type Source } from "./sourceImports.testKit.js";

const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/u;
const TABLE = /(?<![\w$)\]."'\\])(\[\[?)([a-z_]+(?:\.[a-z_]+)*)\]\]?/u;

/** Whether brackets around a name no table has can only be a table's: by its first name, or a key after them. */
const namesTable = (open: string, name: string, rest: string): boolean =>
  open === "[[" ||
  Object.hasOwn(SETTINGS_FILE.keys, name.split(".")[0]!) ||
  /^ の [a-z]|^ [a-z]+_[a-z]/u.test(rest);

/** What `sentence` names that is not declared, with `[table]` before it. */
function undeclaredIn(sentence: string): string[] {
  const found: string[] = [];
  const [before, open, name, after] = sentence.split(TABLE);
  if (before === undefined || open === undefined) return [];
  const header = `${open}${name!}${open === "[[" ? "]]" : "]"}`;
  const table = declaredAt(SETTINGS_FILE, name!.split("."));
  const kind = table === undefined ? "" : "entry" in table ? "[[" : "[";
  const rest = sentence.slice(before.length + header.length);
  if (table === undefined && !namesTable(open, name!, rest)) {
    // An event's name (`[task.cleanup]`) or a list in the code.
  } else if (table === undefined || "schema" in table || kind !== open)
    found.push(header);
  else {
    const of = "entry" in table ? table.entry : table;
    const own = rest.split(TABLE)[0]!;
    const keys = [
      ...(/^ (?:の )?([a-z][a-z_]*)/u.exec(own)?.slice(1) ?? []),
      ...[...own.matchAll(/(?<![\w.-])([a-z][a-z_]*) = /gu)].map(
        ([, key]) => key!,
      ),
    ];
    for (const key of keys)
      if (declaredAt(of, [key]) === undefined) found.push(`${header} ${key}`);
  }
  return [...found, ...(after === undefined ? [] : undeclaredIn(rest))];
}

/** Of one source: comments are not sentences for the person. */
const undeclared = ({ path, text }: Source): string[] =>
  text.split("\n").flatMap((line, at) =>
    JAPANESE.test(line) && !/^\s*(?:\/?\*|\/\/)/u.test(line)
      ? line
          .split("。")
          .flatMap(undeclaredIn)
          .map((name) => `${path}:${String(at + 1)} ${name}`)
      : [],
  );

describe("a setting named in a sentence", () => {
  it("is one the tables declare", () => {
    expect(
      shippedSources()
        .filter(({ path }) => !path.startsWith("model/configTables/"))
        .flatMap(undeclared),
    ).toEqual([]);
  });

  it.each([
    ["[orchestrator] の model を書いてください", []],
    ['[[ssh.keys]] のこの鍵に passphrase = "<参照>" を書いて', []],
    ["[orchestrator] の modle を書いてください", ["[orchestrator] modle"]],
    ['[[ssh.keys]] に passphrse = "x" を', ["[[ssh.keys]] passphrse"]],
    ["[ssh.keys] を直して", ["[ssh.keys]"]],
    [
      "[orchestrater] の model と [web] hots を",
      ["[orchestrater]", "[web] hots"],
    ],
    ["[orchestrator.timer] を直して", ["[orchestrator.timer]"]],
    ["[task.cleanup] が届いたら", []],
  ])("is read of: %s", (sentence, found) => {
    expect(undeclaredIn(sentence)).toEqual(found);
  });
});
