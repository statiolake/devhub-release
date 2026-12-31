/** An API key as it is told, never the key itself: whether it is there, and what the person does or is asked about it. */

import type { AgentId } from "./ids.js";

export const API_KEY_VARIABLE = "ANTHROPIC_API_KEY";

/** The variable of a bearer token (a gateway's, say), which Claude Code uses before the key. */
export const AUTH_TOKEN_VARIABLE = "ANTHROPIC_AUTH_TOKEN";

/**
 * The variables that make Claude Code bill a key rather than the plan it is
 * signed in to: in `-p` stream-json mode, a GUI Agent's CLI, it uses either one
 * when its environment has it. (`CLAUDE_CODE_OAUTH_TOKEN` is the plan's.)
 */
export const CLAUDE_KEY_VARIABLES: readonly string[] = [
  API_KEY_VARIABLE,
  AUTH_TOKEN_VARIABLE,
];

export const BILLED_BECAUSE = {
  api_switch: "Claude のサブスクリプションが使用上限に達している",
  profile: "プロファイルが CLI に API キーを渡している",
} as const;

export const UNTIL_THE_RESET =
  "Claude のサブスクリプションがリセットされるまで API キーで";

export const GO_ON_BY_API_LABEL = "API で続ける";
export const WAIT_FOR_RESET_LABEL = "待つ";
export const CREDIT_REFUSED = "API がリクエストを拒否: クレジットの残高不足";
export const NO_KEY_REGISTERED = "API キーが登録されていません";
/** What is known of an API key, said without it. */
export type KeyState =
  | { readonly kind: "registered" }
  | { readonly kind: "missing" }
  /**
   * It could not be looked at (a locked Keychain), and may be there. `why` is
   * complete on its own.
   */
  | { readonly kind: "unread"; readonly why: string };

export const KEY_REGISTERED: KeyState = { kind: "registered" };
export const KEY_MISSING: KeyState = { kind: "missing" };

/**
 * What the person does about an API key that cannot be had, never the key:
 * register it at the reference `at` (`ShellBridge.registerSecret`),
 * which is offered only where none is there, or what `words` says of why it
 * could not be read.
 */
export type KeyRemedy =
  | { readonly kind: "register"; readonly at: string }
  | { readonly kind: "hint"; readonly words: string };

/**
 * The question standing on the Agents one of Claude's 5-hour limits stopped:
 * whether to go on with the API key (`[claude] api_switch_five_hour = "ask"`).
 */
export interface ApiAsk {
  /** When the limit resets; undefined: the CLI did not say. */
  readonly resetsAt?: number | undefined;
  readonly agents: readonly AgentId[];
  /**
   * No API key can be read now: 「API で続ける」 is not offered, and this
   * is what the person does about it instead (never the key).
   */
  readonly noKey?: KeyRemedy;
}

export const DEVHUB_USE_ONLY = "DevHub での使用分だけを数え";
