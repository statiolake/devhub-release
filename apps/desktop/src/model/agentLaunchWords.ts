/**
 * What an Agent's launch is doing (`AgentLaunch`), as its row and its pane
 * say it: one set of words for the one state.
 */

import type { AgentLaunchStep } from "./agentLaunch.js";

/** The pane's wait: what is waited for, `name` the Agent's and `host` its machine's. */
export function launchWait(
  step: AgentLaunchStep,
  name: string,
  host: string | undefined,
): string {
  switch (step) {
    case "connecting":
      return host === undefined ? "マシンに接続中…" : `${host} に接続中…`;
    case "starting":
      return `${name} を起動中…`;
  }
}

/** The row's note, beside its name. */
export function launchNote(step: AgentLaunchStep): string {
  switch (step) {
    case "connecting":
      return "接続中";
    case "starting":
      return "起動中";
  }
}

/** A launch that failed, as the mark's word; why is the Agent's failure. */
export const LAUNCH_FAILED_WORD = "起動に失敗";
