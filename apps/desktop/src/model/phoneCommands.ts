/**
 * The commands a phone may run (`docs/web-ui.md`, "What a phone may do"). Each
 * does the act of a call already on the phone's list, so running a command
 * gives the phone nothing it did not have (`webServer.test.ts` names that call
 * for each). `main/web/phoneParts.ts` refuses every other line before anything
 * runs.
 *
 * Only commands of no subject: a command acts on the desktop's selection, which
 * the phone's page need not show.
 */

import type { CommandId } from "./commands.js";

export interface PhoneCommand {
  /**
   * The sheet it is, which the page draws itself (`web/phoneModals.ts`): DevHub
   * is not asked.
   */
  readonly opens?: "workspace-picker" | "issue-assignment";
}

export const PHONE_COMMANDS: Readonly<
  Partial<Record<CommandId, PhoneCommand>>
> = {
  add_workspace: { opens: "workspace-picker" },
  open_issue_picker: { opens: "issue-assignment" },
  orchestrator_start: {},
  orchestrator_recheck: {},
  orchestrator_full: {},
  orchestrator_saving: {},
  orchestrator_off: {},
};

/**
 * The page asks it before it offers a press that is a command, so that it
 * offers none that would only be refused.
 */
export function isPhoneCommand(id: CommandId): boolean {
  return Object.hasOwn(PHONE_COMMANDS, id);
}

/** Named alone: no words, no range, no `--help`. */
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

export const NOT_A_PHONE_COMMAND =
  "この操作はスマートフォンからは実行できません。デスクトップの DevHub で実行してください。";
