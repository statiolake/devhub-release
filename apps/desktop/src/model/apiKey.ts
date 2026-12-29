/** An API key as it is told, never the key itself: whether it is there, and what the person does or is asked about it. */

/** The two answers to a used-up window. */
export const GO_ON_BY_API_LABEL = "API で続ける";
export const WAIT_FOR_RESET_LABEL = "待つ";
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
  /** The names of every Agent the answer covers. */
  readonly agents: readonly string[];
  /**
   * No API key can be read now: 「API で続ける」 is not offered, and this
   * is what the person does about it instead (never the key).
   */
  readonly noKey?: KeyRemedy;
}
