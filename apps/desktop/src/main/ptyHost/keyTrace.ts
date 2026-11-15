/**
 * The pty host's ring of the last keys (`model/keyTrace.ts`): what each
 * control client did with a key the page sent — the queue it waited in, the
 * `send-keys` line and tmux's reply. Asked for by main (`key-trace`).
 */

import { KeyTrace, traceKeyName } from "../../model/keyTrace.js";

export const hostKeyTrace = new KeyTrace(300);

/** A command's words as the trace keeps them: no typed text, keys by name. */
export function traceWords(words: readonly string[]): string {
	const at = words.indexOf("--");
	if (words[0] === "send-keys" && words.includes("-H"))
		return `send-keys -H (${String(words.length - words.indexOf("-H") - 1)} bytes)`;
	if (at < 0) return words.slice(0, 6).join(" ");
	const head = words.slice(0, at + 1);
	const tail = words.slice(at + 1);
	return head.includes("-l")
		? `${head.join(" ")} (${String(tail.join("").length)} characters)`
		: [...head, ...tail.map(traceKeyName)].join(" ");
}
