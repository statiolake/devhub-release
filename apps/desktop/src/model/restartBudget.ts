/**
 * How often a process DevHub keeps is started again after it dies.
 *
 * Only a death counts. A process DevHub ended itself (its page closed, the
 * person restarted it, DevHub quits), one whose link dropped (an `ssh` that
 * went away) and one made again because a peer was are not its own doing, and
 * take nothing.
 */

import { limitLength } from "./amounts.js";
import { programSaid } from "./programSaid.js";

export const DIED_TOO_OFTEN = "続けて何度か終了したため";

/** That a helper process of DevHub's, `label`, is given up on. */
export const givenUpSummary = (label: string): string =>
  `DevHub の${label}が停止しました。`;

export const GIVEN_UP_WORDS = `${DIED_TOO_OFTEN}、再起動していません。`;

/**
 * What goes on without a helper of DevHub's, and what of it the person feels,
 * after what it is.
 */
export const GOES_ON_SLOWER =
  "そのまま使えますが、キー入力への反応が遅くなることがあります。";

/** The death that would take one restart more is the last. */
export interface RestartRule {
  readonly restarts: number;
  readonly windowMs: number;
}

/**
 * DevHub's own helper processes (`main/process/supervised.ts`) run DevHub's
 * code alone, so one that dies again right after as many restarts will go on
 * dying.
 */
export const HELPER_RESTARTS: RestartRule = { restarts: 2, windowMs: 60_000 };

/**
 * What runs an extension's code, or a program it brings: the extension
 * hosts, their parts, the UI part runner and the language servers
 * (`docs/extensions.md`, "Lifecycle"). VS Code's rule: more patient,
 * since a death there is usually its author's bug in one feature, and the
 * rest of what it does is worth coming back for.
 */
export const EXTENSION_RESTARTS: RestartRule = {
  restarts: 5,
  windowMs: 3 * 60_000,
};

/** In an extension's log. */
export function spentInLog({ restarts, windowMs }: RestartRule): string {
  return ` (it has been restarted as often as the rule allows: ${String(restarts)} times in ${limitLength(windowMs, "en")})`;
}

/** To the person. */
function spent({ restarts, windowMs }: RestartRule): string {
  return `（再起動の上限に達しました: ${limitLength(windowMs)}間に ${String(restarts)} 回）`;
}

export const LAST_LINES = 5;

/**
 * The end of what a process wrote on stderr, as it follows how the process
 * ended; "" for nothing.
 */
export function lastSaid(stderr: string): string {
  const lines = stderr.trimEnd().split("\n").slice(-LAST_LINES);
  const last = programSaid(lines.join("\n"));
  return last === "" ? "" : `: ${last}`;
}

export interface Death {
  /** Else it stays down. */
  readonly again: boolean;
  /** Said after how it ended: its last lines, and that it stays down. */
  readonly rest: string;
}

export class RestartBudget {
  readonly #rule: RestartRule;
  #restarts: number[] = [];

  constructor(rule: RestartRule) {
    this.#rule = rule;
  }

  /**
   * Whether a death at `now` may be met with a restart; if so, that restart is
   * counted.
   */
  take(now: number): boolean {
    this.#restarts = this.#restarts.filter(
      (at) => now - at < this.#rule.windowMs,
    );
    if (this.#restarts.length >= this.#rule.restarts) return false;
    this.#restarts.push(now);
    return true;
  }

  /**
   * What follows a death at `now` of one that left `stderr`; `down`: how it is
   * said that it stays down.
   */
  died(now: number, stderr = "", down = spent): Death {
    const said = lastSaid(stderr);
    return this.take(now)
      ? { again: true, rest: said }
      : { again: false, rest: `${said}${down(this.#rule)}` };
  }

  reset(): void {
    this.#restarts = [];
  }
}
