/**
 * The slash commands of an Agent's session that DevHub answers itself: with a
 * picker or a panel of its own, or as a goal's request. An adapter says which
 * of them its session has; what each is called and says is here. (`/btw` and
 * `/loop` are every Agent's, whatever its session: `composerLine.ts`.)
 */

import type { SlashCommand } from "./conversation.js";
import { GOAL_COMMAND, goalHint, type GoalControls } from "./goal.js";

const MODE_IS = "確認なしでできることを選ぶ";

const COMMANDS = {
  model: { route: "model", description: "モデルを選ぶ" },
  effort: { route: "effort", description: "推論の強さを選ぶ" },
  // The one setting each CLI has a word of its own for.
  permissions: {
    route: "mode",
    description: MODE_IS,
  },
  approvals: { route: "mode", description: MODE_IS },
  resume: {
    route: "resume",
    description: "このワークスペースの以前のセッションを続ける",
  },
  restart: {
    route: "restart",
    description:
      "セッションを再起動する: CLI を始め直し、MCP サーバーにつなぎ直す",
  },
  mcp: {
    route: "mcp",
    description: "MCP サーバー: 状態の確認、再接続、サインインなど",
  },
} as const satisfies Readonly<
  Record<string, Pick<SlashCommand, "route" | "description">>
>;

export type DevhubCommandName = keyof typeof COMMANDS;

/**
 * A session's commands: those its CLI `listed`, and DevHub's own that the
 * session has, each in the place of one the CLI lists by the same name, else
 * after them all.
 */
export function sessionCommands(
  listed: readonly SlashCommand[],
  has: readonly DevhubCommandName[],
  goals: GoalControls | undefined,
): readonly SlashCommand[] {
  const own = new Map<string, SlashCommand>(
    has.map((name) => [
      name,
      { trigger: "/", name, argumentHint: undefined, ...COMMANDS[name] },
    ]),
  );
  if (goals !== undefined)
    own.set(GOAL_COMMAND, {
      trigger: "/",
      name: GOAL_COMMAND,
      description:
        goals.by === "cli"
          ? "目標を決め、達成まで自分で続けさせる"
          : "目標を決め、達成まで続けさせる。達成したかは DevHub が確かめる",
      argumentHint: goalHint(goals),
      route: "goal",
    });
  const placed = listed.map((command) => {
    const ours = command.trigger === "/" ? own.get(command.name) : undefined;
    if (ours !== undefined) own.delete(command.name);
    return ours ?? command;
  });
  return [...placed, ...own.values()];
}
