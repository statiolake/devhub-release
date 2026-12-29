/**
 * An Agent or a Workspace named by its id that is not open any more: the
 * refusal every place that looks one up makes, naming it to an Agent and the
 * log, and saying it of what is on the screen to the person.
 */
import type { AgentId, WorkspaceId } from "./ids.js";
import { Refusal } from "./refusal.js";

export class AgentNotOpen extends Refusal {
  constructor(agentId: AgentId) {
    super(
      `エージェント ${agentId} はもう開いていません`,
      "このエージェントはもう開いていません。",
    );
  }
}

export class WorkspaceNotOpen extends Refusal {
  /**
   * `of`: whose it is, where the person knows it by that (`このファイル`).
   * `undone`: what was not done for it, a whole clause (`… を書き込みませんでした`).
   */
  constructor(
    /** The one asked for; undefined: none was named. */
    workspaceId: WorkspaceId | undefined,
    { of, undone }: { readonly of?: string; readonly undone?: string } = {},
  ) {
    const so =
      undone === undefined
        ? "はもう開いていません"
        : `はもう開いていないため、${undone}`;
    super(
      `ワークスペース ${workspaceId ?? "?"} ${so}`,
      `${of === undefined ? "この" : `${of}の`}ワークスペース${so}。`,
    );
  }
}
