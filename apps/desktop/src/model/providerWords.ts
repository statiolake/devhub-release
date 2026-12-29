/**
 * A provider's refusals as its CLI words them — at a usage limit, not signed
 * in, out of credit — and the command that signs each CLI in again.
 */

import { hasWords } from "./hasWords.js";
import { UNIT_MS } from "./interval.js";
import { isRecord } from "./record.js";
import {
  programOf,
  type KnownCliKind,
  type AgentProfileKind,
} from "./agentProfile.js";

/**
 * When a usage limit lifts, as a CLI's failure says it (`usageLimitSaid`):
 * an instant, a clock time (the next one after the failure was seen, in
 * the machine's local time), or a span from then.
 */
export type LimitResetSaid =
  | { readonly kind: "at"; readonly at: number }
  | { readonly kind: "clock"; readonly hour: number; readonly minute: number }
  | { readonly kind: "in"; readonly ms: number };

/**
 * Whether a failed turn's words are its CLI's usage-limit message, and when
 * they say it lifts (`reset`, absent: they do not say). The one place a
 * usage limit is read from text, beside the structured readings
 * (`usedUpReset`, the adapters' signals, `TurnStopped`), which come first wherever
 * they exist:
 *
 * - Codex: "You've hit your usage limit. … try again at 5:18 AM." (or
 *   "try again in 2 hours 5 minutes");
 * - Claude Code: "Claude AI usage limit reached|1760000000" (the reset in
 *   epoch seconds), "5-hour limit reached ∙ resets 3pm", "You've hit your
 *   limit · resets 5:30am (Asia/Tokyo)".
 *
 * Undefined: not a usage-limit message — the failure stays what it is.
 */
export function usageLimitSaid(
  text: string | undefined,
): { readonly reset?: LimitResetSaid } | undefined {
  if (text === undefined) return undefined;
  const limited =
    /you'?ve hit your (?:usage |session |weekly )?limit/iu.test(text) ||
    /usage limit (?:reached|exceeded)/iu.test(text) ||
    /\b(?:\d+-hour|weekly|session) limit reached\b/iu.test(text);
  if (!limited) return undefined;
  const epoch = /usage limit reached\|(\d{9,11})\b/iu.exec(text);
  if (epoch !== null)
    return { reset: { kind: "at", at: Number(epoch[1]) * 1000 } };
  const clock =
    /(?:try again at|resets(?: at)?)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/iu.exec(
      text,
    );
  if (clock !== null) {
    const raw = Number(clock[1]);
    const minute = clock[2] === undefined ? 0 : Number(clock[2]);
    const half = clock[3]?.toLowerCase();
    // A bare hour with no minutes and no am/pm is not a time.
    if (clock[2] === undefined && half === undefined) return {};
    const hour =
      half === undefined ? raw : (raw % 12) + (half === "pm" ? 12 : 0);
    if (hour > 23 || minute > 59) return {};
    return { reset: { kind: "clock", hour, minute } };
  }
  const span =
    /try again in\s+((?:~?\d+\s*(?:days?|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,and]*)+)/iu.exec(
      text,
    );
  if (span !== null) {
    const units: Record<string, number> = UNIT_MS;
    let ms = 0;
    for (const part of span[1]!.matchAll(/(\d+)\s*([dhms])/giu))
      ms += Number(part[1]) * units[part[2]!.toLowerCase()]!;
    if (ms > 0) return { reset: { kind: "in", ms } };
  }
  return {};
}

/** A failure as it is shown, and the whole of it where that is more than its words. */
export interface FailureSaid {
  /** What it says, in words; undefined: nothing in it is. */
  readonly words: string | undefined;
  /** The whole text, when `words` is only part of it. */
  readonly raw?: string;
}

/**
 * What a CLI's failure says in words. Several print the provider's reply as it
 * came ("API Error: 529 {"type":"error","error":{…,"message":"Overloaded"}}"):
 * the words before it and the message in it are what the person reads, and the
 * reply itself is kept whole beside them (`raw`). A text with no such reply is
 * its own words.
 */
export function failureSaid(text: string): FailureSaid {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) return { words: text };
  let reply: unknown;
  try {
    reply = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { words: text };
  }
  const before = text.slice(0, start).trim();
  const message = messageIn(reply);
  const words = [before, message].filter(
    (each) => each !== undefined && each !== "",
  );
  return {
    words: words.length === 0 ? undefined : words.join(" "),
    raw: text,
  };
}

/** The same where a sentence quotes it: its words, else the text itself. */
export function inWords(text: string): string {
  return failureSaid(text).words ?? text;
}

/** The message of a provider's reply: `error.message`, `message` or `error`, itself a reply or its words. */
function messageIn(reply: unknown): string | undefined {
  if (!isRecord(reply)) return undefined;
  const { error, message } = reply as {
    readonly error?: unknown;
    readonly message?: unknown;
  };
  const said =
    messageIn(error) ??
    (typeof message === "string" ? message : undefined) ??
    (typeof error === "string" ? error : undefined);
  return hasWords(said) ? failureSaid(said.trim()).words : undefined;
}

/**
 * Whether a provider's refusal, in its own words, says the agent is not
 * signed in: its sign-in is missing, expired or revoked, and only the
 * person signing in again gets past it. The one place it is read from
 * text, beside the structured signals the adapters read first (Claude's
 * `authentication_failed`, Codex's `unauthorized` and `account/read`):
 * the writer every adapter draws by reads a refusal of the provider's
 * (never a tool's output) through it (`TranscriptWriter.signInRefused`), so a
 * sign-in stop is the same condition (`ConversationFailure` `not_signed_in`)
 * whichever CLI said it, and in whichever words:
 *
 * - Claude Code: "Invalid API key · Please run /login", "OAuth token has
 *   expired. Please obtain a new token or refresh your existing token.",
 *   "API Error: 401 … authentication_error";
 * - Codex: "Your access token could not be refreshed because your refresh
 *   token has expired. Please log out and sign in again.";
 * - OpenCode, Cursor (ACP): "Authentication required", "Unauthorized".
 */
export function signInSaid(text: string | undefined): boolean {
  if (text === undefined) return false;
  return (
    /\b(?:unauthori[sz]ed|unauthenticated|authentication(?:_| )(?:required|failed|error))\b/iu.test(
      text,
    ) ||
    /\bnot (?:signed|logged) in\b/iu.test(text) ||
    /\bplease (?:run \/login|log ?in|sign ?in)\b/iu.test(text) ||
    /\b(?:sign|log) ?in again\b/iu.test(text) ||
    /\binvalid (?:api key|x-api-key|bearer token|access token|credentials?)\b/iu.test(
      text,
    ) ||
    /\b(?:oauth|access|refresh|auth) token (?:has |was |is )?(?:expired|revoked|been revoked|invalid)\b/iu.test(
      text,
    ) ||
    /\brefresh token\b.*\b(?:expired|revoked|already used|invalid)\b/iu.test(
      text,
    )
  );
}

/** What each vendor's CLI is given to sign in, as documented: the arguments of its program (`programOf`). */
const SIGN_IN: Readonly<Record<KnownCliKind, readonly string[]>> = {
  claude: ["auth", "login"],
  codex: ["login"],
  opencode: ["auth", "login"],
  cursor: ["login"],
};

/**
 * What the CLI of `kind` (a profile's kind) is given to sign in, in a
 * terminal on the agent's machine (`main/shell/agentCliTerminal.ts`).
 * Undefined where DevHub knows no command of its own for it: an `acp`
 * profile's command is the agent's protocol server, and the person's own
 * program has whatever sign-in it has.
 */
export function signInArguments(
  kind: AgentProfileKind,
): readonly string[] | undefined {
  return (SIGN_IN as Readonly<Record<string, readonly string[]>>)[kind];
}

/**
 * The documented command that signs CLI `kind` in, as DevHub tells it to the
 * person when the provider says the agent is not signed in. DevHub never
 * signs in itself.
 */
export function signInCommand(kind: AgentProfileKind): string {
  const program = programOf(kind);
  const given = signInArguments(kind);
  if (program !== undefined && given !== undefined)
    return [program, ...given].join(" ");
  return kind === "acp"
    ? "エージェント自身のドキュメントにあるサインイン手順"
    : `${kind} のサインイン`;
}

/** What else signs a vendor's CLI in, or what its sign-in asks: after the command, and after signing in. */
const SIGN_IN_NOTES: ReadonlyMap<
  string,
  { readonly command?: string; readonly done?: string }
> = new Map([
  ["claude", { command: " (claude の中なら `/login`)" }],
  ["cursor", { done: " (または CURSOR_API_KEY を設定し)" }],
  [
    "opencode",
    {
      done: " (OpenCode Go なら OpenCode Go を選んで API キーを貼り付け)",
    },
  ],
]);

/**
 * What the person does about CLI `kind` not being signed in, after which
 * Retry gets past it (`TranscriptWriter.notSignedIn`).
 */
export function signInHow(kind: AgentProfileKind): string {
  const note = SIGN_IN_NOTES.get(kind);
  const how =
    signInArguments(kind) !== undefined
      ? `で \`${signInCommand(kind)}\`${note?.command ?? ""} を実行して`
      : "で、そのエージェントの説明書どおりに";
  return `このエージェントのマシンのターミナル${how}サインインし${note?.done ?? ""}、もう一度試してください。`;
}

/**
 * Whether an API error is Anthropic's "no credit left": a 400
 * `invalid_request_error` (the CLI says `invalid_request`, or
 * `billing_error`) whose text says the credit balance is too low ("Your
 * credit balance is too low to access the Anthropic API…", Claude Code's
 * "Credit balance too low · Add funds: …").
 */
export function creditRefusal(error: string, text: string): boolean {
  return (
    /invalid_request|billing_error/u.test(error) &&
    /credit balance/iu.test(text)
  );
}
