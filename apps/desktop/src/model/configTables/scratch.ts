import { DEFAULT_SCRATCH_DAILY, scratchDailyProblem } from "../scratchDay.js";
import { setting, type ConfigTable } from "./declare.js";

/** `[scratch]`: where Scratch is each day. */
export const SCRATCH = {
  name: "scratch",
  docs: "README.md",
  keys: {
    /** A date path (`model/dateTemplate.ts`), e.g. `~/junk/YYYYMMDD`. */
    daily: setting(
      { type: "string" },
      {
        default: DEFAULT_SCRATCH_DAILY,
        rule: (value) =>
          scratchDailyProblem(value) === undefined
            ? undefined
            : { code: "invalid_scratch_daily" },
        means: "今日の Scratch のフォルダ。",
        typeNote: "（パス。日付の印 YYYY MM DD 入り）",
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
