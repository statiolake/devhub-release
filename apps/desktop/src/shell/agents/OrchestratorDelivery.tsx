/**
 * The board header's mode control (full · saving · off), and, on hover or
 * focus, a card with why the mode is as it is: saving entered by itself,
 * the nightly switch. Nothing waits to be delivered — there is no queue —
 * so the card has no delivery to show. The card is the GitHub pill's
 * (`OrchestratorGitHub.tsx`).
 */

import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import { clockTime } from "../../model/clockTime";
import {
  ORCHESTRATOR_MODES,
  modeWords,
  type OrchestratorMode,
} from "../../model/orchestratorModes";
import type { StatusItem } from "../statusBar/registry";
import { runCommandLine } from "../window/runCommandLine";
import type { UsageLimitsWire } from "../../ipc/usageLimits";
import { usageShareWords, windowAt } from "../../model/usage";
import { planWindowWords } from "../../model/usageClis";

/**
 * Why saving is on, when the usage readout turned it on: one quiet line. How
 * full the window is now is the plan's limits' to say; while they do not say
 * it (they have not arrived yet), the line is without it.
 */
export function autoSavingWords(
  auto: OrchestratorBoardWire["autoSaving"],
  limits: UsageLimitsWire,
): string | undefined {
  if (auto === undefined) return undefined;
  const resets =
    auto.resetsAt === undefined
      ? "枠のリセット時"
      : `${clockTime(auto.resetsAt, Date.now())} のリセット時`;
  const window = limits.clis
    .find((one) => one.cli === auto.cli)
    ?.windows?.find((one) => one.window === auto.window);
  const used = window && windowAt(window, Date.now()).usedPercent;
  const threshold = `${String(auto.threshold)}% 以上`;
  return `自動で Saving: ${planWindowWords(auto)}が ${used === undefined ? threshold : `${usageShareWords(used)}（${threshold}）`}。${resets}に Full に戻る。`;
}

const offAt = (at: number): string =>
  `${clockTime(at, Date.now())} に自動で Off`;

/**
 * The nightly switch, as the mode control says it: when it turned the mode
 * off (the note beside the control), and when it next will (the card).
 */
export function autoOffWords(auto: OrchestratorBoardWire["autoOff"]): {
  readonly note?: string;
  readonly next?: string;
} {
  return {
    ...(auto?.at === undefined ? {} : { note: offAt(auto.at) }),
    ...(auto?.nextAt === undefined
      ? {}
      : {
          next: `${offAt(auto.nextAt)}。以降は夜間の毎正時。`,
        }),
  };
}

/**
 * The run mode in the window's status bar: the three modes side by side,
 * the one in force filled, one press to change it (the status bar's
 * choices). Why the mode is as it is (the usage readout, the nightly
 * switch) is the set's tooltip.
 */
export function useModeStatus(
  board: OrchestratorBoardWire,
  limits: UsageLimitsWire,
): StatusItem {
  const current: OrchestratorMode = board.mode;
  const mode = modeWords(current);
  const auto = autoSavingWords(board.autoSaving, limits);
  const night = autoOffWords(board.autoOff);
  const why = [auto, night.note, night.next].filter(
    (one): one is string => one !== undefined,
  );
  return {
    id: "orchestrator.mode",
    side: "right",
    order: 1,
    tooltip: [
      `Orchestrator のモード: ${mode.label}。${mode.hint}`,
      ...why,
    ].join(" "),
    choices: {
      options: ORCHESTRATOR_MODES.map((one) => ({
        id: one.mode,
        label:
          one.mode === current && auto !== undefined
            ? `${one.label}（自動）`
            : one.label,
        tooltip: one.hint,
      })),
      chosen: current,
      onChoose: (id) => {
        const chosen = ORCHESTRATOR_MODES.find((one) => one.mode === id);
        // Its command (`orchestrator_full` …), as the line runs it.
        if (chosen !== undefined) runCommandLine(`orchestrator_${chosen.mode}`);
      },
    },
  };
}
