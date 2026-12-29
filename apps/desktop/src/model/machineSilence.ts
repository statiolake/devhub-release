/**
 * A machine that does not answer: since when, and what DevHub does about it.
 *
 * One fact with one owner, the machine's runtime (`main/runtime/machineStanding.ts`),
 * carried by its Workspaces (`WorkspaceWire.silence`). Everything drawn from
 * that machine reads it there: its rows, its panes, and a terminal deciding
 * whether a key goes anywhere (`docs/design-language.md`, "Out of date").
 */

import type { Sent } from "./sent.js";
import { clockTime } from "./clockTime.js";
import type { Workspace } from "./workspace.js";

export interface MachineSilence {
  /** When it last answered (epoch ms); undefined: not since DevHub started. */
  readonly since: number | undefined;
  /**
   * What DevHub is doing about it:
   *
   * - `asking`: the connection stands, and whether the machine answers over
   *   it is being asked;
   * - `connecting`: the connection is gone, and another is being opened;
   * - `network`: this computer has no network, and either waits for one;
   * - `sign_in`: Tailscale wants the person to sign in (its own notice);
   * - `person`: opening it needs an answer (a password, a passphrase, a new
   *   host's key), and an opening of DevHub's own never asks for one.
   */
  readonly doing: "asking" | "connecting" | "network" | "sign_in" | "person";
}

/** What DevHub is doing, as whatever says it names it: a wait's line, a refusal. */
const DOING: Readonly<
  Record<MachineSilence["doing"], (host: string) => string>
> = {
  asking: (host) => `${host} への接続を確認中`,
  connecting: (host) => `${host} に接続中`,
  network: (host) => `${host} への接続はネットワーク待ち`,
  sign_in: (host) =>
    `${host} は Tailscale のサインイン待ちです（お知らせからサインインします）`,
  person: (host) => `${host} への接続にはパスワードなどが必要です`,
};

/** The same in a word or two, beside other words (a row's name). */
const WORDS: Readonly<Record<MachineSilence["doing"], string>> = {
  asking: "接続を確認中…",
  connecting: "接続中…",
  network: "オフライン",
  sign_in: "サインイン待ち",
  person: "入力が必要",
};

export function silenceWords(silence: MachineSilence): string {
  return WORDS[silence.doing];
}

/** Whether nothing moves until the person does something. */
export function silenceWaitsOnPerson({
  doing,
}: Pick<MachineSilence, "doing">): boolean {
  return doing === "sign_in" || doing === "person";
}

/**
 * Whether what the person does is to connect, here (`retry_workspace`): a
 * sign-in is its notice's, and anything else is under way without them.
 */
export function connectsByPerson(silence: MachineSilence): boolean {
  return silence.doing === "person";
}

/** The same to whoever is refused for it, and what comes of it once it is over. */
export function silenceRefusal(
  host: string,
  doing: MachineSilence["doing"],
  then: string,
): string {
  const stands = DOING[doing](host);
  return `${silenceWaitsOnPerson({ doing }) ? stands : `${stands}です`}。${then}`;
}

/** A Workspace's place, with the silence of its machine (`Runtime.silence`) beside it. */
export interface SilentWorkspace
  extends Sent<
    Workspace,
    { readonly location: { readonly kind: true; readonly host: true } }
  > {
  readonly silence?: MachineSilence | undefined;
}

/**
 * What is shown is of `at`: no news came since. The time stays with what it
 * is the time of where the line breaks.
 */
export function shownAsOf(at: number, now: number): string {
  return `${clockTime(at, now)}\u00a0時点の表示`;
}

/**
 * The one line that says it, wherever it is said: what is under way, and of
 * when what is shown is. Undefined: its machine answers.
 */
export function silenceLine(
  { location, silence }: SilentWorkspace,
  now: number,
): string | undefined {
  // Only one that is reached is ever silent (`Runtime.silence`).
  if (silence === undefined || location.kind === "local") return undefined;
  const { host } = location;
  const waits = silenceWaitsOnPerson(silence);
  const doing = `${DOING[silence.doing](host)}${waits ? "" : "…"}`;
  if (silence.since === undefined) return doing;
  const shown = shownAsOf(silence.since, now);
  return waits ? `${doing}。${shown}` : `${doing} ${shown}`;
}
