import { type Result, ok, refused } from "../../model/result.js";
/**
 * What `/usr/bin/security` says, by how it ends and by what it prints of a
 * value (`docs/secrets.md`, "What the Keychain does not tell").
 *
 * One of its statuses is an answer: there is no such item. With any other the
 * item may well be there, and is never said to be missing.
 */

import { exitCodeWords } from "../../model/endedWords.js";
import { programSaid } from "../../model/programSaid.js";
import { utf8Of } from "../../model/utf8.js";

/** A process's exit code keeps the low byte. */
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
 * A search that could not be begun ends with the same code: only its line tells
 * it apart.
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
 * says, never the look of the value.
 */
export function valueIn(stderr: string): Result<string> {
	const line = /^password: (?:"(?<text>.*)"|0x(?<hex>[0-9A-F]+) .*|)$/mu.exec(
		stderr,
	);
	if (line === null)
		return refused(
			"security が値を出した形が、DevHub の知っているものではありません",
		);
	const { text, hex } = line.groups!;
	if (hex === undefined) return ok(text ?? "");
	const value = utf8Of(Buffer.from(hex, "hex"));
	return value === undefined
		? refused("値が UTF-8 の文字列ではありません")
		: ok(value);
}
