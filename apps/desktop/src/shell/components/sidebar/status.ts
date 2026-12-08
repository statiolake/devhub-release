import type { AgentStatus } from "../../../ipc/appShell";

const STATUS_LABELS: Record<AgentStatus, string> = {
  working: "処理中",
  background: "バックグラウンド",
  waiting: "応答待ち",
  idle: "待機",
  error: "エラー",
  unknown: "不明",
};

export function statusLabel(status: AgentStatus): string {
  return STATUS_LABELS[status];
}
