/**
 * The Orchestrator's three modes, in the order they are offered, with what
 * each one does: the one list the status bar's item, its picker and the
 * commands say them from.
 */
export type OrchestratorMode = "full" | "saving" | "off";

export const MODES: readonly {
  readonly mode: OrchestratorMode;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    mode: "full",
    label: "Full",
    hint: "各イベントをすぐ、それぞれ専用のリーダーのターンに送る。",
  },
  {
    mode: "saving",
    label: "Saving",
    hint: "リーダーのターンと実行中のタスクを同時に 2 つまでにした Full。",
  },
  {
    mode: "off",
    label: "Off",
    hint: "あなたの言葉だけを送り、ほかは捨てる。GitHub は取得しない。起動時は常に Off。",
  },
];
