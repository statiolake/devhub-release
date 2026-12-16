/**
 * What a Workspace's Agents may do with its terminals (`[terminal]
 * agent_access`, `docs/terminal-permission.md`), in the order they are
 * offered, with what each one does: the one list the status bar's choices,
 * the phone's sheet, `devhub --tell terminal-access` and the Agents'
 * refusals say them from — as `BROWSER_MODES` are the browser's.
 *
 * It is about anyone but the person (an Agent, a `devhub` run outside
 * DevHub): the person types and runs anything whatever it says.
 */

/**
 * What a Workspace's Agents may do with its terminals (`[terminal]
 * agent_access`): `full` — type and run; `text` — type text, and ask the
 * person before anything runs; `off` — write nothing. Offered in this
 * order, the most an Agent may do first, as the browser's
 * (`BROWSER_MODE_IDS`): every switch of an Agent's reach runs from it down
 * to `off`.
 */
export const TERMINAL_ACCESSES = ["full", "text", "off"] as const;
export type TerminalAccess = (typeof TERMINAL_ACCESSES)[number];

/** What each access says, to the person (`hint`) and to an Agent (`reach`). */
const WORDS: Readonly<
  Record<
    TerminalAccess,
    {
      readonly label: string;
      /** What it lets an Agent do, as the person reads it. */
      readonly hint: string;
      /** The same, as an Agent reads it (`pane list`, a refusal). */
      readonly reach: string;
    }
  >
> = {
  full: {
    label: "Full access",
    hint: "確かめずに実行できる（Enter を含む）。",
    reach: "you may type and run in its terminals without asking",
  },
  text: {
    label: "Text only",
    hint: "文字は打てる。実行（Enter、制御キー、コマンド）は毎回あなたに確かめる。「このペーンはこの相手に任せる」で許したペーンは確かめずに実行できる。",
    reach:
      "you may type text; anything that runs (Return, a control key, a command) asks the person first, except in a pane they left to you",
  },
  off: {
    label: "Off",
    hint: "ターミナルに何も書き込めない。文字を打つことも、コマンドを実行することもできない。",
    reach:
      "you may not write to its terminals at all: no text, no key, no command",
  },
};

/** In `TERMINAL_ACCESSES`' order: the most an Agent may do first, as the browser's. */
export const TERMINAL_ACCESS: readonly {
  readonly access: TerminalAccess;
  readonly label: string;
  /** What it lets an Agent do, as the person reads it. */
  readonly hint: string;
  /** The same, as an Agent reads it (`pane list`, a refusal). */
  readonly reach: string;
}[] = TERMINAL_ACCESSES.map((access) => ({ access, ...WORDS[access] }));

/** What every Workspace starts with unless `[terminal] agent_access` says. */
export const DEFAULT_TERMINAL_ACCESS: TerminalAccess = "text";

/** One of the list's entries. */
export function terminalAccessOf(
  access: TerminalAccess,
): (typeof TERMINAL_ACCESS)[number] {
  const found = TERMINAL_ACCESS.find((one) => one.access === access);
  if (found === undefined) throw new Error(`no terminal access ${access}`);
  return found;
}

/** An access's label: `Text only`. */
export function terminalAccessLabel(access: TerminalAccess): string {
  return terminalAccessOf(access).label;
}

/**
 * The refusal an Agent gets while its Workspace's terminals are Off: what
 * it may not do, and where the person changes it.
 */
export function terminalOffRefusal(workspace: string): string {
  return `the person has ${workspace}'s terminals switched off for agents (terminal access ${terminalAccessLabel("off")}: ${terminalAccessOf("off").reach}). Only the person changes it: ${terminalAccessLabel("text")} or ${terminalAccessLabel("full")} in the status bar, for this workspace. Ask the person, or do it without a terminal.`;
}
