/**
 * 1Password, through the person's own `op` CLI (`docs/secrets.md`,
 * "1Password"; `docs/decisions/secrets.md`, record 2: "1Password through the
 * `op` CLI first"). The one place DevHub runs `op`, behind the resolver
 * (`resolver.ts`: values) and the login list (`credentials.ts`: logins and
 * their one-time codes). The SDK can replace it behind the same three
 * methods later.
 *
 * - `read(ref)`: `op read --no-newline <reference>`, the value on `op`'s
 *   stdout, read into a `SecretValue`.
 * - `logins(vault)`: `op item list --categories Login --vault=<vault>
 *   --format json`: each item's id, title, websites, username and tags,
 *   never its password.
 * - `otp(vault, id)`: `op item get <id> --vault=<vault> --otp`, the item's
 *   current one-time code on stdout.
 *
 * **Never a value in an argv.** What `op` is given is a reference, a vault's
 * name or an item's id, none of them secret; the values come back on its
 * stdout only. Its stdin is closed, so a question `op` would ask on a
 * terminal fails instead of waiting.
 *
 * **`op` is the person's program**, as their git is: not bundled, found by
 * `[runtimes] op` (default `op`, looked up on the login shell's PATH, as
 * `[runtimes] git` is). Missing, it is a refusal naming what to install and
 * where the path is set.
 *
 * **Which account.** `op`'s own rule: `OP_ACCOUNT` in DevHub's environment
 * (the login shell's, imported at start), else the account `op` uses by
 * default. When `op` says it cannot choose, the refusal says to set
 * `OP_ACCOUNT`.
 *
 * **One call at a time.** Each call may make 1Password ask the person
 * (Touch ID); two at once would be two prompts the person cannot tell
 * apart, so calls wait for each other. A call that gets no answer within
 * `OP_TIMEOUT_MS` (a 1Password prompt nobody answered) is stopped and
 * refused.
 *
 * Every refusal is an `OpRefused`, complete on its own in Japanese. What
 * `op` printed on stderr is classified by its words (which are 1Password's
 * and not checked against a real `op` here: `docs/secrets.md`, "What to
 * verify on a Mac") and quoted, so a form not recognized still says what
 * `op` said.
 */

import { cutTo } from "../../../model/cutText.js";
import { programSaid } from "../../../model/programSaid.js";
import type { SettingsResolvedRuntimeWire } from "../../../ipc/settings.js";
import { runtimeUnavailableInJapanese } from "../../../model/runtimeMissing.js";
import { failureText } from "../../../model/failure.js";
import type { OpRef } from "../../../model/secretRef.js";
import { activityCounters, COUNTER } from "../../diagnostics/counters.js";
import { parseLoginOrigin } from "../logins.js";
import { SecretValue } from "../secretValue.js";
import { childEnvironment } from "../../shell/loginEnvironment.js";
import { spawnWithOwner } from "../../terminal/endsWithOwner.js";
import { reasonIn, Refusal } from "../../../model/refusal.js";

/** How long one call of `op` may take: a 1Password prompt waits for the person. */
export const OP_TIMEOUT_MS = 2 * 60_000;

/** What one run of `op` gave. */
export type OpRunResult =
	| { readonly kind: "output"; readonly stdout: string }
	| {
			readonly kind: "failed";
			readonly stderr: string;
			readonly code: number | null;
	  }
	| { readonly kind: "timeout" }
	/** It could not be started at all (`ENOENT`, `EACCES`). */
	| { readonly kind: "unstartable"; readonly reason: string };

/** Run `program` with `args`, stdin closed, for at most `timeoutMs`. */
export type OpRun = (
	program: string,
	args: readonly string[],
	timeoutMs: number,
) => Promise<OpRunResult>;

/** A 1Password Login item, as `op item list` gives it. Nothing in it is secret. */
export interface OpLogin {
	readonly id: string;
	readonly title: string;
	/** Its username (`additional_information`); `""`: none. */
	readonly user: string;
	/** Its websites, as origins; one without a scheme is taken as `https`. */
	readonly origins: readonly string[];
	/** Its tags: what the Agent chooses by, as a DevHub entry's hints. */
	readonly tags: readonly string[];
}

/** A refusal of 1Password: the message says what happened, why, and what to do. */
export class OpRefused extends Refusal {
	constructor(message: string, shown?: string) {
		super(message, shown);
		this.name = "OpRefused";
	}
}

export interface OpSourceOptions {
	/**
	 * Where `op` is: `[runtimes] op` looked up on the login PATH. Required:
	 * no default PATH (`shell/runtimes.ts`), and no test runs the real `op`.
	 */
	readonly program: () => Promise<SettingsResolvedRuntimeWire>;
	/** Overridden by tests: how `op` is run. */
	readonly run?: OpRun;
	readonly timeoutMs?: number;
}

/** What `op` printed, as one line: its `[ERROR] <date> <time>` prefixes taken off. */
export function opSaid(stderr: string): string {
	const said = programSaid(stderr)
		.split("\n")
		.map((line) =>
			line
				.replace(/^\[(?:ERROR|WARN|WARNING)\]\s*/u, "")
				.replace(/^\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}\s*/u, "")
				.trim(),
		)
		.filter((line) => line !== "")
		.join(" ");
	return cutTo(said, 400);
}

/** Why `op` failed, by its words. */
export type OpFailure =
	| "accounts"
	| "denied"
	| "noOtp"
	| "notFound"
	| "signedOut"
	| "other";

/**
 * `op`'s stderr, classified. The words are 1Password's, matched loosely;
 * unverified against a real `op` (`docs/secrets.md`, "What to verify on a
 * Mac").
 */
export function classifyOp(stderr: string, otp = false): OpFailure {
	const said = stderr.toLowerCase();
	if (/multiple accounts|--account\b|op_account|which account/u.test(said))
		return "accounts";
	if (
		/dismissed|denied|declined|cancel|not authorized|unauthorized|authorization timeout|authorization timed out/u.test(
			said,
		)
	)
		return "denied";
	if (otp && /one-time password|one time password|\botp\b|totp/u.test(said))
		return "noOtp";
	if (
		/isn't an item|isn't a vault|isn't a field|not an item|not a vault|not found|no item|no such|could not find|couldn't find|does not have a field|doesn't have a field|no field/u.test(
			said,
		)
	)
		return "notFound";
	if (
		/not currently signed in|not signed in|sign in|signin|signed out|no accounts|desktop app|app integration|unlock|locked|connect/u.test(
			said,
		)
	)
		return "signedOut";
	return "other";
}

const INSTALL =
	"マスターに、1Password CLI を入れて (macOS なら `brew install 1password-cli`。手順は https://developer.1password.com/docs/cli/get-started/)、1Password アプリの 設定 > 開発者 で「1Password CLI と連携」をオンにしてもらってから、もう一度試してください。入っているのに見つからないなら、設定の [runtimes] op (設定ウインドウの 詳細設定 > プログラム) に op の絶対パスを書いてもらってください (名前だけなら、DevHub が起動時に読み込むログインシェルの PATH から探します)。";

/** The refusal of `op` missing. */
export function opMissing(what: string, why: string): string {
	return `1Password の CLI (op) が見つからないため (${why})、${what} を読めませんでした。${INSTALL}`;
}

/** The refusal of one failed run of `op`, by what it said. */
export function opRefusal(
	what: string,
	failure: OpFailure,
	stderr: string,
	code: number | null,
): string {
	const said = opSaid(stderr);
	const quoted = said === "" ? "" : ` (op: ${said})`;
	switch (failure) {
		case "accounts":
			return `1Password のアカウントが複数あり、op がどれを使うか決められなかったため、${what} を読めませんでした${quoted}。マスターに、ログインシェルの設定 (~/.zprofile など) で OP_ACCOUNT に使うアカウント (サインインのアドレス。例: my.1password.com) を export して、DevHub を再起動してもらってください。`;
		case "denied":
			return `マスターが 1Password の承認をしなかった (閉じたか、拒んだか、時間内に答えなかった) ため、${what} を読めませんでした${quoted}。理由を聞かずに繰り返さないでください。必要ならマスターに、何のために要るかを伝えてください。`;
		case "noOtp":
			return `1Password の項目 ${what} にはワンタイムパスワードがないため、コードを読めませんでした${quoted}。コードが要るなら browser ask でマスターに頼んでください。`;
		case "notFound":
			return `1Password に ${what} が見つからなかったため、読めませんでした${quoted}。保管庫・項目・フィールドの名前が 1Password のものと合っているか、マスターに確かめてもらってください (設定の参照を直すか、1Password に項目を作る)。直るまでは再試行しても結果は変わりません。`;
		case "signedOut":
			return `1Password の CLI (op) が 1Password にサインインしていないため (1Password アプリが起動していないかロックされているか、アプリの 設定 > 開発者 の「1Password CLI と連携」がオフ)、${what} を読めませんでした${quoted}。マスターに、1Password アプリを開いてロックを解除し、その連携をオンにしてもらってから、もう一度試してください。`;
		case "other":
			return `1Password の CLI (op) が ${what} を読めませんでした (終了コード ${code === null ? "なし" : String(code)}${said === "" ? "" : `、op: ${said}`})。マスターにこの文を伝えて、1Password アプリが開いていて CLI との連携がオンか確かめてもらってください。`;
	}
}

/** The refusal of `op` that did not answer in time. */
export function opTimedOut(what: string, timeoutMs: number): string {
	return `1Password の CLI (op) が ${String(Math.round(timeoutMs / 60_000))} 分以内に答えなかったため (1Password の承認に誰も答えなかったのかもしれません)、${what} を読めませんでした。マスターがいるときに一度だけ頼み直してください (何度も繰り返さないでください)。`;
}

/** `op`'s JSON item list as Login items, or why it is not one. */
export function parseItemList(stdout: string): readonly OpLogin[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout === "" ? "[]" : stdout);
	} catch {
		throw new Refusal("op item list の出力が JSON ではありません");
	}
	if (!Array.isArray(parsed))
		throw new Refusal("op item list の出力が配列ではありません");
	return parsed.flatMap((raw: unknown): OpLogin[] => {
		const item = raw as Record<string, unknown> | null;
		const id = item?.["id"];
		if (typeof id !== "string" || id === "") return [];
		const urls = Array.isArray(item?.["urls"]) ? item["urls"] : [];
		const origins = urls.flatMap((url: unknown) => {
			const href = (url as { href?: unknown } | null)?.href;
			if (typeof href !== "string" || href.trim() === "") return [];
			const text = /^[a-z][a-z0-9+.-]*:\/\//iu.test(href.trim())
				? href.trim()
				: `https://${href.trim()}`;
			const origin = parseLoginOrigin(text);
			return "problem" in origin ? [] : [origin.origin];
		});
		if (origins.length === 0) return [];
		const user = item?.["additional_information"];
		const tags = item?.["tags"];
		const title = item?.["title"];
		return [
			{
				id,
				title: typeof title === "string" ? title : "",
				user: typeof user === "string" ? user : "",
				origins: [...new Set(origins)],
				tags: Array.isArray(tags)
					? tags.filter(
							(tag): tag is string => typeof tag === "string" && tag !== "",
						)
					: [],
			},
		];
	});
}

/**
 * Run `op` by its path: stdout kept, stderr kept for the refusal, stdin
 * closed. Started here, in main and in main's own session, not by the process
 * host, which gives each program a session of its own: 1Password's approval is
 * for the session `op` is run in, and whether a new one each time would ask
 * the person at every value is not known (`docs/secrets.md`, "What to verify
 * on a Mac").
 */
export const spawnOp: OpRun = (program, args, timeoutMs) =>
	new Promise<OpRunResult>((resolve) => {
		activityCounters.record(COUNTER.process("op"));
		const child = spawnWithOwner(
			{ file: program, args, env: childEnvironment(), what: "alone" },
			"ignore",
		);
		const out: Buffer[] = [];
		let err = "";
		let timedOut = false;
		child.stdout.on("data", (chunk: Buffer) => {
			out.push(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			if (err.length < 16_384) err += chunk.toString("utf8");
		});
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, timeoutMs);
		child.once("error", (error: NodeJS.ErrnoException) => {
			clearTimeout(timer);
			resolve({
				kind: "unstartable",
				reason: error.code ?? failureText(error),
			});
		});
		child.once("close", (code) => {
			clearTimeout(timer);
			if (timedOut) {
				resolve({ kind: "timeout" });
				return;
			}
			const stdout = Buffer.concat(out).toString("utf8");
			out.length = 0;
			resolve(
				code === 0
					? { kind: "output", stdout }
					: { kind: "failed", stderr: err, code },
			);
		});
	});

export class OpSource {
	readonly #program: () => Promise<SettingsResolvedRuntimeWire>;
	readonly #run: OpRun;
	readonly #timeoutMs: number;
	#queue: Promise<unknown> = Promise.resolve();

	constructor(options: OpSourceOptions) {
		this.#program = options.program;
		this.#run = options.run ?? spawnOp;
		this.#timeoutMs = options.timeoutMs ?? OP_TIMEOUT_MS;
	}

	/** The value `ref` names, from `op read`. */
	async read(ref: OpRef): Promise<SecretValue> {
		const what = ref.uri;
		const stdout = await this.#call(
			["read", "--no-newline", ref.uri],
			what,
			false,
		);
		if (stdout === "")
			throw new OpRefused(
				`1Password の ${ref.uri} は空のため、使いませんでした。マスターに、その項目のフィールドに値を入れてもらうか、設定の参照を直してもらってください。`,
			);
		return new SecretValue(stdout);
	}

	/** The Login items of `vault`, without their passwords. */
	async logins(vault: string): Promise<readonly OpLogin[]> {
		const what = `1Password の保管庫 ${vault} のログイン項目の一覧`;
		const stdout = await this.#call(
			[
				"item",
				"list",
				"--categories",
				"Login",
				`--vault=${vault}`,
				"--format",
				"json",
			],
			what,
			false,
		);
		try {
			return parseItemList(stdout);
		} catch (failure: unknown) {
			throw new OpRefused(
				`${what} を読めませんでした (${failureText(failure)})。この版の DevHub が知らない形を op が返したのかもしれません。マスターに伝えてください。`,
				`${what} を読めませんでした。この版の DevHub が知らない形を 1Password の op が返したのかもしれません。`,
			);
		}
	}

	/** The current one-time code of item `id` of `vault`. */
	async otp(vault: string, id: string): Promise<SecretValue> {
		const what = `op://${vault} の ${id}`;
		const stdout = await this.#call(
			["item", "get", id, `--vault=${vault}`, "--otp"],
			what,
			true,
		);
		const code = stdout.trim();
		if (code === "") throw new OpRefused(opRefusal(what, "noOtp", "", 0));
		return new SecretValue(code);
	}

	/** One run of `op`, after the one before it: its stdout, or an `OpRefused`. */
	#call(args: readonly string[], what: string, otp: boolean): Promise<string> {
		const run = this.#queue.then(() => this.#once(args, what, otp));
		this.#queue = run.catch(() => undefined);
		return run;
	}

	async #once(
		args: readonly string[],
		what: string,
		otp: boolean,
	): Promise<string> {
		const program = await this.#program();
		if (program.kind === "unavailable") {
			const { message, shown } = reasonIn(
				runtimeUnavailableInJapanese(program),
				(why) => opMissing(what, why.replace(/。$/u, "")),
			);
			throw new OpRefused(message, shown);
		}
		const result = await this.#run(program.value, args, this.#timeoutMs);
		switch (result.kind) {
			case "output":
				return result.stdout;
			case "unstartable":
				throw new OpRefused(
					opMissing(
						what,
						`${program.value} を起動できません: ${result.reason}`,
					),
				);
			case "timeout":
				throw new OpRefused(opTimedOut(what, this.#timeoutMs));
			case "failed":
				throw new OpRefused(
					opRefusal(
						what,
						classifyOp(result.stderr, otp),
						result.stderr,
						result.code,
					),
				);
		}
	}
}
