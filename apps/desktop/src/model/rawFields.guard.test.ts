/**
 * A question with an owner is asked of it, not of the raw fields it reads: a
 * second comparison of the same field is a second answer, which stays as it is
 * when the first one changes (what counts as the person's own terminal, as a
 * state read whole). Only what a comparison of its own could be mistaken for
 * the owner's is here; a type says the rest.
 */

import { describe, expect, it } from "vitest";
import { shippedSources, withoutComments } from "./sourceImports.testKit.js";

/** What is asked, the file whose function answers it, and the comparison only that file makes. */
const ASKED: readonly {
  readonly ask: string;
  readonly owner: string;
  readonly raw: RegExp;
  /** A file that cannot ask the owner. */
  readonly apart?: string;
}[] = [
  {
    ask: "provesPerson",
    owner: "model/personGives.ts",
    raw: /\bproof\??\.kind\b/u,
  },
  {
    ask: "isLoginOf",
    owner: "main/secrets/logins.ts",
    raw: /\borigins\.includes\(/u,
  },
  {
    ask: "stateWhole",
    owner: "main/storage/stateStore.ts",
    raw: /\bgone !== true\b/u,
  },
  {
    ask: "isThisMachine",
    owner: "model/machineId.ts",
    raw: /[!=]== THIS_MACHINE\b|\bTHIS_MACHINE [!=]==|\bmachine(?:Id)? [!=]== "local"/u,
  },
  {
    ask: "isOnMachine",
    owner: "model/extensions/capabilities.ts",
    raw: /\bhostKey [!=]==|[!=]== [\w.]*\bhostKey\b/u,
  },
  {
    ask: "messagesFor",
    owner: "model/extensions/apiMembers.ts",
    raw: /\bmessage\.for [!=]==/u,
  },
  {
    ask: "declaresServer",
    owner: "model/extensions/manifest.ts",
    raw: /\bservers\.some\(\s*\((\w+)\) => \1\.id ===/u,
  },
  {
    ask: "isTaken, isProcessGone",
    owner: "model/isMissing.ts",
    raw: /[!=]== "(?:EEXIST|ESRCH)"/u,
    // The extension API's own file, which imports nothing.
    apart: "main/terminal/groupEnd.ts",
  },
  {
    ask: "isTimedOut",
    owner: "main/terminal/ports.ts",
    raw: /[!=]== "timed_out"/u,
  },
  {
    ask: "isUnexpected",
    owner: "model/failure.ts",
    raw: /[!=]== "unexpected_failure"/u,
  },
  {
    ask: "isCompose",
    owner: "main/runtime/worktreeMount.ts",
    raw: /"dockerComposeFile"\] [!=]==/u,
  },
];

describe("a question with an owner", () => {
  const sources = shippedSources().map(({ path, text }) => ({
    path,
    code: withoutComments(text),
  }));
  it.each(ASKED)("$ask is asked of $owner alone", ({ raw, owner, apart }) => {
    // The owner among them: a comparison written another way would leave the
    // rule holding nothing.
    expect(
      sources
        .filter(({ code }) => raw.test(code))
        .map(({ path }) => path)
        .sort(),
    ).toEqual([owner, ...(apart === undefined ? [] : [apart])].sort());
  });
});
