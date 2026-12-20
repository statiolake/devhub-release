/**
 * The commands a phone may run (`docs/web-ui.md`, "What a phone may do"):
 * the presses of the pages the phone shares run their commands
 * (`shell/window/runCommandLine.ts`), and the phone's line runs only
 * these (`main/web/webCalls.ts` refuses every other line before anything
 * runs). Each names the call on the phone's list that does the same act,
 * so running a command gives the phone nothing it did not have, and
 * whether what it does is drawn on the desktop, which the phone says.
 *
 * Only commands of no subject: a command acts on the desktop's selection,
 * which the phone's page need not show.
 */

import type { CommandId } from "./commands.js";

export interface PhoneCommand {
  /** The phone's call that does the same act (`WEB_CALLS`). */
  readonly call: string;
  /** What it does is drawn on the desktop (a sheet): the phone says so. */
  readonly onDesktop?: true;
}

export const PHONE_COMMANDS: Readonly<
  Partial<Record<CommandId, PhoneCommand>>
> = {
  add_workspace: { call: "openModal", onDesktop: true },
  open_issue_picker: { call: "openModal", onDesktop: true },
  orchestrator_start: { call: "startOrchestrator" },
  orchestrator_recheck: { call: "recheckOrchestrator" },
  orchestrator_full: { call: "setOrchestratorMode" },
  orchestrator_saving: { call: "setOrchestratorMode" },
  orchestrator_off: { call: "setOrchestratorMode" },
};

/** The phone's command named by `line`, alone (no words, no range, no `--help`), or none. */
export function phoneCommandOf(
  line: string,
): (PhoneCommand & { readonly id: CommandId }) | undefined {
  const id = line.trim();
  if (!Object.hasOwn(PHONE_COMMANDS, id)) return undefined;
  const command = PHONE_COMMANDS[id as CommandId];
  return command === undefined
    ? undefined
    : { ...command, id: id as CommandId };
}

/** Why a command line from the phone is refused. */
export const NOT_A_PHONE_COMMAND =
  "この操作はスマートフォンからは実行できません。デスクトップの DevHub で実行してください。";
