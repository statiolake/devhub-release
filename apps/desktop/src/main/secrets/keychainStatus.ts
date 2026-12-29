/**
 * What `/usr/bin/security` says, by how it ends and by what it prints of a
 * value (`valueIn`).
 *
 * A command of it ends with the Keychain's own status, an `OSStatus`, of which
 * a process's exit code keeps the low byte. That is so by its source (`main`
 * returns what the command did: `SecurityTool/macOS/security.c` in Apple's
 * open-source `Security`), and not said by its man page. The statuses, and
 * what each means, are the `errSec…` of `SecBase.h`; `security error -25300`
 * prints what one means.
 *
 * One of them is an answer: there is no such item. With any other the item may
 * well be there, and is never said to be missing: the Keychain is locked, the
 * person cancelled what it asked, it refused, or `security` did not run.
 */

import { exitCodeWords } from "../../model/endedWords.js";
import { programSaid } from "../../model/programSaid.js";

/** The exit code a command that came to `status` ends with. */
const exitOf = (status: number): number => status & 0xff;

/** `errSecItemNotFound`: 44. */
export const ITEM_NOT_FOUND = exitOf(-25_300);

/**
 * The statuses a read of a value ends with and prints nothing about
 * (`do_password_item_printing` in `keychain_find.c`), in words.
 */
const UNSAID: ReadonlyMap<number, string> = new Map([
	// errSecUserCanceled: 128.
	[
		exitOf(-128),
		"キーチェーンのロックの解除か、この項目を使う許可がキャンセルされました",
	],
	// errSecAuthFailed: 51.
	[
		exitOf(-25_293),
		"キーチェーンのパスワードが違うか、この項目を使う許可がありません",
	],
	// errSecInteractionNotAllowed: 36.
	[
		exitOf(-25_308),
		"キーチェーンがロックされていて、macOS が解除の確認を画面に出せませんでした",
	],
]);

/** How a run of `security` ended. */
export interface SecurityEnd {
	readonly code: number;
	/** What it printed as errors, a value among them: for `whyRefused` and `valueIn` alone. */
	readonly stderr: string;
	/** Why it did not run as asked, and what it was to do is not done. */
	readonly failure?: string;
}

/**
 * What the Keychain's own calls said, a line each: `security: SecKeychain…:
 * <why>`. No other line is passed on, since one that `security` could not take
 * as a command is printed whole, a value in it.
 */
function saidBy(stderr: string): readonly string[] {
	return [...stderr.matchAll(/^security: (SecKeychain.+)$/gmu)].map((match) =>
		programSaid(match[1]!),
	);
}

/**
 * Whether it ended with there being no such item. A search that could not be
 * begun ends with the same code: only its line tells it apart.
 */
export function isNotThere(end: SecurityEnd): boolean {
	return (
		end.failure === undefined &&
		end.code === ITEM_NOT_FOUND &&
		!saidBy(end.stderr).some((line) =>
			line.startsWith("SecKeychainSearchCreateFromAttributes"),
		)
	);
}

/**
 * Why it did not do what it was asked: what it said itself, every line of it
 * (an update that is refused goes on to add the item, and ends with that one
 * being there already), what its code means where it says nothing, and the code.
 */
export function whyRefused(end: SecurityEnd): string {
	if (end.failure !== undefined) return end.failure;
	const said = saidBy(end.stderr);
	const why = said.length > 0 ? said.join(" / ") : UNSAID.get(end.code);
	const code = `security の${exitCodeWords(end.code)}`;
	return why === undefined ? code : `${why}、${code}`;
}

/**
 * The value `find-generic-password -g` printed, on stderr (`print_buffer` in
 * `keychain_utilities.c`): `password: "<text>"` for one of printable ASCII with
 * no backslash, nothing after the colon for an empty one, and for any other
 * `password: 0x<hex>`, what of it is ASCII after that. Which it is, the form
 * says, never the look of the value; `-w` prints the hex alone, as it prints a
 * value that is those digits. What cannot be read by this is a `problem`.
 */
export function valueIn(
	stderr: string,
): { readonly value: string } | { readonly problem: string } {
	const line = /^password: (?:"(?<text>.*)"|0x(?<hex>[0-9A-F]+) .*|)$/mu.exec(
		stderr,
	);
	if (line === null)
		return {
			problem:
				"security が値を出した形が、DevHub の知っているものではありません",
		};
	const { text, hex } = line.groups!;
	if (hex === undefined) return { value: text ?? "" };
	try {
		return {
			value: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
				Buffer.from(hex, "hex"),
			),
		};
	} catch {
		return { problem: "値が UTF-8 の文字列ではありません" };
	}
}
