import { timeLength } from "../model/amounts";

/** How the way to DevHub fails, as the phone's page says it wherever it finds out: a call, the stream, the page's start. */

export const NOT_REACHED = "DevHub に接続できません。";
export const LINK_CUT = "DevHub との接続が切れました。";
export const RESTARTED = "DevHub が再起動しました。";

/** Something answered with `status`, and it was not DevHub: what stands in front of it while it restarts, or an answer cut short. */
export const noAnswerBut = (status: number): string =>
  `DevHub が応答しませんでした（HTTP ${String(status)}）。`;

/** The stream is being opened. */
export const CONNECTING = "DevHub に接続中…";

/** Nothing came back in `ms`. */
export const noAnswerIn = (ms: number): string =>
  `DevHub が ${timeLength(ms)}以内に応答しませんでした。`;
