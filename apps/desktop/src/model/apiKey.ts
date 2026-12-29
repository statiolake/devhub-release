/** An API key as it is told, never the key itself: whether it is there, and what the person does or is asked about it. */

import type { AgentId } from "./ids.js";

/** The variable Claude Code bills its requests to the key of. */
export const API_KEY_VARIABLE = "ANTHROPIC_API_KEY";

/** The variable of a bearer token (a gateway's, say), which Claude Code uses before the key. */
export const AUTH_TOKEN_VARIABLE = "ANTHROPIC_AUTH_TOKEN";

/**
 * The variables that make Claude Code bill a key rather than the plan it is
 * signed in to: the Console API key, and a bearer token (a gateway's, say).
 * Claude Code in `-p` stream-json mode, a GUI Agent's CLI, uses either one
 * when its environment has it. (`CLAUDE_CODE_OAUTH_TOKEN` is the plan's.)
 */
export const CLAUDE_KEY_VARIABLES: readonly string[] = [
  API_KEY_VARIABLE,
  AUTH_TOKEN_VARIABLE,
];

/** The two answers to a used-up window. */
export const GO_ON_BY_API_LABEL = "API で続ける";
export const WAIT_FOR_RESET_LABEL = "待つ";
/** The API said its account has no credit left. */
export const CREDIT_REFUSED = "API がリクエストを拒否: クレジットの残高不足";
/** A provider's API key that is not in the store. */
export const NO_KEY_REGISTERED = "API キーが登録されていません";
/**
 * What is known of an API key, said without it: it is there; none is; or it
 * could not be looked at (a locked Keychain), and may be there: `unread` says
 * why, complete on its own.
 */
export type KeyState = "registered" | "missing" | { readonly unread: string };

/**
 * What the person does about an API key that cannot be had, never the key:
 * register it at the reference `register` (`ShellBridge.registerSecret`),
 * which is offered only where none is there, or what `hint` says of why it
 * could not be read.
 */
export type KeyRemedy =
  | { readonly register: string; readonly hint?: undefined }
  | { readonly register?: undefined; readonly hint: string };

/**
 * The question standing on the Agents one of Claude's 5-hour limits stopped:
 * whether to go on with the API key (`[claude] api_switch_five_hour = "ask"`).
 */
export interface ApiAsk {
  /** When the limit resets; undefined: the CLI did not say. */
  readonly resetsAt?: number | undefined;
  /** Every Agent the answer covers. */
  readonly agents: readonly AgentId[];
  /**
   * No API key can be read now: 「API で続ける」 is not offered, and this
   * is what the person does about it instead (never the key).
   */
  readonly noKey?: KeyRemedy;
}
