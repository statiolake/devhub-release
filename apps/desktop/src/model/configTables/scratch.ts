import { DEFAULT_SCRATCH_DAILY, scratchDailyProblem } from "../scratchDay.js";
import { setting, type ConfigTable } from "./declare.js";

export const SCRATCH = {
  kind: "table",
  name: "scratch",
  docs: "docs/window-and-pages.md#scratch",
  keys: {
    daily: setting(
      { type: "string" },
      {
        default: DEFAULT_SCRATCH_DAILY,
        rule: (value) =>
          scratchDailyProblem(value) === undefined
            ? undefined
            : { code: "invalid_scratch_daily" },
        means: "今日の Scratch のフォルダのパス。",
        example: "~/scratch/YYYY-MM-DD",
        machine: true,
        row: {
          label: "日ごとのフォルダ",
          name: "Scratch の日ごとのフォルダ",
          help: "YYYY、MM、DD（MMDD）が日付になる。[text] はそのまま。",
          mono: true,
        },
      },
    ),
  },
} as const satisfies ConfigTable;
