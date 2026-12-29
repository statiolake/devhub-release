/**
 * An Agent's loop (「繰り返し」): the same words sent to it again and again by
 * DevHub, at an interval the person gives or the Agent chooses
 * (`docs/agent-gui.md`, "A loop"). A reminder is a loop that runs once.
 *
 * It is DevHub's own for every kind of Agent: a CLI's own schedule fires only
 * while its process runs, and DevHub puts an idle one to sleep. This module is
 * the one reading of a `/loop` line, for the composer and `devhub --tell agent
 * loop` alike, and the one wording of a loop; what it does when is
 * `main/agent/conversation/loopKeeper.ts`.
 */

import { isOneOf } from "./oneOf.js";
import { slashArgs, type SlashRead } from "./slashLine.js";
import { DAY_MS, MINUTE_MS } from "./clock.js";
import type { SessionId } from "./ids.js";
import { clockTime, dateTime } from "./clockTime.js";
import {
  loopIsFixed,
  loopOfAnother,
  NO_LOOP_FOR_AGENT,
  NO_LOOP_RUNS,
  LOOP_STOP_LINE,
} from "./agentLoopForAgents.js";
import { standingOf } from "./conversationStanding.js";
import {
  heldFirst,
  type SlashCommand,
  type Transcript,
} from "./conversation.js";
import { timeLength } from "./amounts.js";
import { AGENTS } from "./configTables/agents.js";
import { formatInterval, parseInterval } from "./interval.js";
import { SETTINGS_SECTION_NAMES } from "./settingsSections.js";

/** Who set it: the person, the Agent itself, or another Agent, by its name. */
export type LoopSetter =
  | { readonly kind: "person" }
  | { readonly kind: "self" }
  | { readonly kind: "agent"; readonly name: string };

/** A loop as DevHub keeps it (a line of its own in the Agent's journal, `ownLines.ts`). */
export interface AgentLoop {
  /** What is sent each time, in the words it was asked in. */
  readonly instruction: string;
  readonly by: LoopSetter;
  /** Whether the interval was given, or is the Agent's to say after each run. */
  readonly paced: "fixed" | "agent";
  /** The interval that holds now, in ms. */
  readonly every: number;
  /** When it comes next, in epoch ms. */
  readonly next: number;
  /** How many times it was sent. */
  readonly runs: number;
  /** It ends once it was sent this many times: `--times`, else `[agents] loop_max_runs`. */
  readonly maxRuns: number;
  /** It ends at this time, in epoch ms (`[agents] loop_max_days`). */
  readonly until: number;
  /** The session it was set in, once the CLI has named it: it ends with it. */
  readonly session: SessionId | undefined;
  /** It stands still until somebody resumes it, for this reason. */
  readonly paused: LoopPause | undefined;
  /** It is over, and why: said until the person puts it away. */
  readonly ended: LoopEnd | undefined;
  /** Why its last run was not sent; the next goes at its time all the same. */
  readonly failure: string | undefined;
}

/** `asked`: somebody paused it. `program`: the Agent's program was gone. `closed`: the Agent was closed, and opened again. */
export type LoopPause = "asked" | "program" | "closed";

/** `agent`: an Agent stopped it. `runs`: sent as often as it may be. `days`: the days it may last. `session`: another session, `/clear` included. */
export type LoopEnd = "agent" | "runs" | "days" | "session";

/** A loop as it is drawn. */
export interface ShownLoop extends AgentLoop {
  /** Its time has come and it has not gone yet: it goes once the Agent can take it. */
  readonly due: boolean;
  /** What it waits for at a usage limit, while it is due and one is in the way. */
  readonly limit: LoopLimit | undefined;
}

/**
 * What a due loop waits for at a usage limit: that it has reset; that the turn it
 * stopped was gone on with first, by DevHub at `at` or by the Orchestrator; or, where
 * nothing says when it resets, that somebody has a word for the Agent.
 */
export type LoopLimit =
  | { readonly for: "reset"; readonly at: number }
  | { readonly for: "resume"; readonly at: number | undefined }
  | { readonly for: "orchestrator" }
  | { readonly for: "word" };

/** `[agents] loop_max_runs` and `loop_max_days`. */
export interface LoopCaps {
  readonly maxRuns: number;
  readonly maxDays: number;
}

/** What the person asks of a loop: the one shape the composer, the buttons and `--tell` send. */
export type PersonsLoopRequest =
  | {
      readonly action: "set";
      readonly instruction: string;
      /** In ms; undefined: the Agent says after each run. */
      readonly every: number | undefined;
      /** How often it is sent; undefined: until it is stopped, or the cap. */
      readonly times: number | undefined;
    }
  | { readonly action: LoopControl };

/** What is asked of a loop there is, by one word. */
export const LOOP_CONTROLS = ["pause", "resume", "stop"] as const;
export type LoopControl = (typeof LOOP_CONTROLS)[number];

/** What is asked of a loop, by the person or by its own Agent. */
export type LoopRequest =
  | PersonsLoopRequest
  /** When the Agent wants its own loop to come back, in ms from now. */
  | { readonly action: "next"; readonly every: number };

/** The command's name, typed after `/`. */
export const LOOP_COMMAND = "loop";

/** It as every GUI Agent is offered it (`OWN_COMMANDS`, `composerLine.ts`). */
export const LOOP_SLASH: SlashCommand = {
  trigger: "/",
  name: LOOP_COMMAND,
  description: `同じ指示を間隔をあけて繰り返し送る。間隔を省くとエージェントが決める（${LOOP_CONTROLS.join("・")} も）`,
  argumentHint: `[10m] [--times <回数>] <指示> | ${LOOP_CONTROLS.join(" | ")}`,
  route: "loop",
};

export const LOOP_USAGE =
  "/loop 10m <指示> で 10 分ごとに、/loop <指示> でエージェントが決める間隔で繰り返し、/loop stop で止めます。";

export const MIN_LOOP_INTERVAL_MS = MINUTE_MS / 2;
/** The longest the Agent may put its own loop off. */
export const MAX_AGENT_INTERVAL_MS = 60 * MINUTE_MS;
/** What an Agent that says nothing is sent its loop after. */
export const FIRST_AGENT_INTERVAL_MS = 10 * MINUTE_MS;

/**
 * The words after `/loop` when `text` is a `/loop` line — the command as its
 * first word, alone or followed by whitespace — else undefined.
 */
export function loopArgsOf(text: string): string | undefined {
  return slashArgs(text, LOOP_COMMAND);
}

type Read = SlashRead<PersonsLoopRequest>;

const LEADING_WORD = /^(\S+)\s*/u;

/**
 * The words after `/loop`, as a request: `pause`, `resume` and `stop` alone
 * (in any case) are those; anything else is the instruction, after an
 * interval and `--times <n>` when they are given. Whether it can be done is
 * `loopRefused`'s.
 */
export function loopRequestOf(args: string): Read {
  let rest = args.trim();
  const word = rest.toLowerCase();
  if (word === "") return { refused: `指示を書いてください。${LOOP_USAGE}` };
  if (isOneOf(LOOP_CONTROLS, word)) return { request: { action: word } };
  let every: number | undefined;
  let times: number | undefined;
  for (;;) {
    const first = LEADING_WORD.exec(rest);
    if (first === null) break;
    if (times === undefined && first[1]!.startsWith("--times")) {
      const found = /^--times(?:=|\s+)(\S+)\s*/u.exec(rest);
      if (found === null || !/^[1-9][0-9]{0,8}$/u.test(found[1]!))
        return {
          refused:
            "--times には 1 以上の回数を続けてください (例: /loop 10m --times 5 <指示>)。",
        };
      times = Number(found[1]);
      rest = rest.slice(found[0].length);
      continue;
    }
    if (every !== undefined || !/^\d+(?:\.\d+)?[a-z]/iu.test(first[1]!)) break;
    every = parseInterval(first[1]!);
    if (every === undefined) return { refused: intervalRefused(first[1]!) };
    rest = rest.slice(first[0].length);
  }
  const instruction = rest.trim();
  if (instruction === "")
    return { refused: `間隔のあとに指示を書いてください。${LOOP_USAGE}` };
  return { request: { action: "set", instruction, every, times } };
}

/** Why `text` is no interval. */
export function intervalRefused(text: string): string {
  return `${JSON.stringify(text)} は間隔として読めません。5m、2h、1d のように書いてください。`;
}

/** Why `request` is not done, in the person's terms, with what is; undefined when it is. */
export function loopRefused(
  request: LoopRequest,
  loop: AgentLoop | undefined,
  by: LoopSetter,
  caps: LoopCaps,
): string | undefined {
  const live = liveLoop(loop);
  if (request.action === "set") {
    if (by.kind === "self" && live !== undefined && live.by.kind !== "self")
      return loopOfAnother(
        live.by.kind === "agent" ? ` ${live.by.name} が` : "人が",
      );
    if (request.instruction.trim() === "")
      return `繰り返す指示が空です。${LOOP_USAGE}`;
    if (request.every !== undefined && request.every < MIN_LOOP_INTERVAL_MS)
      return `間隔は ${intervalWords(MIN_LOOP_INTERVAL_MS)} (${formatInterval(MIN_LOOP_INTERVAL_MS)}) 以上にしてください。`;
    if (request.every !== undefined && request.every >= caps.maxDays * DAY_MS)
      return `繰り返しは ${String(caps.maxDays)} 日で終わるので、間隔はそれより短くしてください（上限は設定の「${SETTINGS_SECTION_NAMES.Agents}」の「${AGENTS.keys.loop_max_days.row.label}」）。`;
    if (request.times !== undefined && request.times > caps.maxRuns)
      return `回数は ${String(caps.maxRuns)} 回までです（上限は設定の「${SETTINGS_SECTION_NAMES.Agents}」の「${AGENTS.keys.loop_max_runs.row.label}」）。`;
    return undefined;
  }
  if (request.action === "stop" && loop !== undefined) return undefined;
  if (live === undefined)
    return by.kind === "person"
      ? `${NO_LOOP_RUNS}始めるには、入力欄で /loop <間隔> <指示> を使ってください。`
      : NO_LOOP_FOR_AGENT;
  if (request.action !== "next") return undefined;
  if (live.paced === "fixed") return loopIsFixed(intervalWords(live.every));
  if (
    request.every < MIN_LOOP_INTERVAL_MS ||
    request.every > MAX_AGENT_INTERVAL_MS
  )
    return `次までの間隔は ${formatInterval(MIN_LOOP_INTERVAL_MS)} から ${formatInterval(MAX_AGENT_INTERVAL_MS)} の間で指定してください。`;
  return undefined;
}

/**
 * The loop `request` sets, `now`. The first run goes at once, but for what is
 * set for later: a loop that runs once is a reminder, and the Agent that sets
 * its own is on the work already.
 */
export function newLoop(
  request: Extract<LoopRequest, { readonly action: "set" }>,
  by: LoopSetter,
  session: SessionId | undefined,
  caps: LoopCaps,
  now: number,
): AgentLoop {
  const every = request.every ?? FIRST_AGENT_INTERVAL_MS;
  const later = request.times === 1 || by.kind === "self";
  return {
    instruction: request.instruction.trim(),
    by,
    paced: request.every === undefined ? "agent" : "fixed",
    every,
    next: later ? now + every : now,
    runs: 0,
    maxRuns: request.times ?? caps.maxRuns,
    until: now + caps.maxDays * DAY_MS,
    session,
    paused: undefined,
    ended: undefined,
    failure: undefined,
  };
}

/** The first of a loop's times after `now`, counted from `from`: what was missed is not made up for. */
export function nextSlot(from: number, every: number, now: number): number {
  return from > now
    ? from
    : from + (Math.floor((now - from) / every) + 1) * every;
}

/** Why a due loop does not go into the conversation now. */
export type LoopHold = LoopLimit | "request" | "turn" | "message";

/**
 * What a due loop waits for in the conversation as it is, the longest first;
 * undefined: nothing in it is in the way.
 */
export function loopHeldBy(
  transcript: Transcript,
  limit: LoopLimit | undefined,
): LoopHold | undefined {
  if (limit !== undefined) return limit;
  if (transcript.requests.length > 0) return "request";
  if (heldFirst(transcript.pending)) return "message";
  switch (standingOf(transcript)) {
    case "changing":
    case "turn":
    case "written":
      return "turn";
    default:
      return undefined;
  }
}

/** What it waits for at a usage limit, and from when it goes on, for a reader at `now`. */
function limitWords(limit: LoopLimit, now: number): string {
  switch (limit.for) {
    case "reset":
      return `使用上限が解けたら送る（${clockTime(limit.at, now)} 以降）`;
    case "resume":
      return `使用上限で止まった番を再開し、それが終わったら送る${limit.at === undefined ? "" : `（${clockTime(limit.at, now)} 以降）`}`;
    case "orchestrator":
      return "使用上限で止まった番を Orchestrator が再開し、それが終わったら送る";
    case "word":
      return "使用上限がいつ解けるか分からないので、メッセージを送って動き出したら送る";
  }
}

const HOLD_WORDS: Readonly<Record<Exclude<LoopHold, LoopLimit>, string>> = {
  request: "回答を待っている",
  message: "待っているメッセージのあとに送る",
  turn: "今の番が終わったら送る",
};

function endWords(loop: AgentLoop, end: LoopEnd): string {
  switch (end) {
    case "agent":
      return "エージェントが終えた";
    case "runs":
      return `${String(loop.maxRuns)} 回送り終えた`;
    case "days":
      return "続けてよい日数が過ぎた";
    case "session":
      return "別のセッションになった";
  }
}

/** An interval as the person reads it: `10 分`, `2 時間`, `1 日`. */
export function intervalWords(ms: number): string {
  return timeLength(ms);
}

/** Whether it goes on: neither over nor paused. */
export function loopGoesOn<L extends Pick<ShownLoop, "ended" | "paused">>(
  loop: L | undefined,
): loop is L {
  return (
    loop !== undefined && loop.ended === undefined && loop.paused === undefined
  );
}

/** What an Agent with a loop that goes on is said to do, in its row. */
export const LOOP_WORD = "繰り返し中";

/** The same, where its row is explained. */
export const LOOP_SENTENCE = `${LOOP_WORD}: 同じ指示を何度も送っています。会話の入力欄の上で止められます。`;

/** `loop` while it is to go on, paused or not: not one that ended, nor none. */
export function liveLoop<L extends { readonly ended?: unknown }>(
  loop: L | undefined,
): L | undefined {
  return loop?.ended === undefined ? loop : undefined;
}

/** A loop's state in a word or two, as the bar and `--tell` say it. */
export function loopStatusWords(loop: ShownLoop): string {
  if (loop.ended !== undefined) return "終了";
  if (loop.paused !== undefined) return "一時停止中";
  return loop.due ? "実行待ち" : "動作中";
}

/** Why what an Agent goes on with by itself (a goal, a loop) paused when its program ended. */
export const PROGRAM_GONE_WHY = "エージェントのプログラムが止まったため";
/** The same when the Agent was closed. */
export const AGENT_CLOSED_WHY = "エージェントを閉じたため";

/** Why it stands as it does, where the state alone does not say, for a reader at `now`; `hold`: `loopHeldBy`. */
export function loopWhy(
  loop: ShownLoop,
  hold: LoopHold | undefined,
  now: number,
): string | undefined {
  if (loop.ended !== undefined) return endWords(loop, loop.ended);
  if (loop.paused === "program") return PROGRAM_GONE_WHY;
  if (loop.paused === "closed") return AGENT_CLOSED_WHY;
  if (loop.paused !== undefined) return undefined;
  if (loop.due)
    return hold === undefined
      ? "エージェントが受け取れるようになったら送る"
      : typeof hold === "string"
        ? HOLD_WORDS[hold]
        : limitWords(hold, now);
  return loop.failure === undefined
    ? undefined
    : `前回は送れなかった: ${loop.failure}`;
}

/** When it comes, how often it came and when it ends at the latest, for a reader at `now`: the time first, which a narrow pane still shows. */
export function loopFacts(loop: ShownLoop, now: number): string {
  const rhythm =
    loop.maxRuns === 1
      ? "1 回だけ"
      : loop.paced === "agent"
        ? `間隔はエージェントが決める (いまは ${intervalWords(loop.every)})`
        : `${intervalWords(loop.every)}ごと`;
  return [
    ...(loopGoesOn(loop) && !loop.due
      ? [`次回 ${clockTime(loop.next, now)}`]
      : []),
    rhythm,
    ...(loop.maxRuns === 1
      ? []
      : [`${String(loop.runs)}/${String(loop.maxRuns)} 回`]),
    ...(loop.ended === undefined && loop.maxRuns !== 1
      ? [`${dateTime(loop.until)} まで`]
      : []),
    ...(loop.by.kind === "person"
      ? []
      : [
          loop.by.kind === "self"
            ? "エージェントが設定"
            : `${loop.by.name} が設定`,
        ]),
  ].join(" · ");
}

/** The requests a loop offers as buttons, in the order they are drawn. */
export function loopActions(loop: AgentLoop): readonly LoopControl[] {
  if (loop.ended !== undefined) return ["stop"];
  return [loop.paused === undefined ? "pause" : "resume", "stop"];
}

/**
 * What the Agent is sent for the run the loop now stands at (`runs`, this one
 * counted): the instruction, and what it can do about its loop. A CLI's own
 * command at a given interval goes alone: what follows one is its argument.
 */
export function loopMessage(loop: AgentLoop): string {
  if (loop.paced === "fixed" && loop.instruction.startsWith("/"))
    return loop.instruction;
  const note =
    loop.runs >= loop.maxRuns
      ? loop.maxRuns === 1
        ? "DevHub の予定。1 回だけ届く"
        : `DevHub の繰り返し、最後の ${String(loop.runs)} 回目`
      : `DevHub の繰り返し、${String(loop.runs)} 回目。${
          loop.paced === "agent"
            ? `次に来る時は devhub --tell agent loop next <${formatInterval(MIN_LOOP_INTERVAL_MS)}〜${formatInterval(MAX_AGENT_INTERVAL_MS)}> で決める。決めなければ ${intervalWords(loop.every)}後にまた来る`
            : `${intervalWords(loop.every)}ごとに来る`
        }。用が済んだら ${LOOP_STOP_LINE} で終える`;
  return `${loop.instruction}\n\n(${note}。)`;
}
