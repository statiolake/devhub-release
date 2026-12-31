/**
 * 1Password, through the person's own `op` CLI (`docs/secrets.md`,
 * "1Password"): the one place DevHub runs it. What it is given is a reference,
 * a vault's name or an item's id, none of them secret; a value comes back on
 * its stdout only.
 */

import { PROMPT_WAIT_MS } from "../promptWait.js";
import type { Login } from "../../../model/login.js";
import { limitLength } from "../../../model/amounts.js";
import { filledStringsIn } from "../../../model/record.js";
import {
	exitCodeWords,
	type ProgramRan,
	succeeded,
} from "../../../model/endedWords.js";
import type { ConfiguredProgram } from "../../../model/configuredProgram.js";
import { cutTo, withoutStop } from "../../../model/cutText.js";
import { programSaid } from "../../../model/programSaid.js";
import { runtimeUnavailableInJapanese } from "../../../model/runtimeMissing.js";
import { failureText } from "../../../model/failure.js";
import { menuPath, settingsPath } from "../../../model/menuPath.js";
import { SETTINGS_HEADINGS } from "../../../model/settingsSections.js";
import type { OpRef } from "../../../model/secretRef.js";
import { activityCounters, COUNTER } from "../../diagnostics/counters.js";
import { parseLoginOrigin } from "../logins.js";
import { SecretValue } from "../secretValue.js";
import { childEnvironment } from "../../shell/loginEnvironment.js";
import { spawnWithOwner } from "../../terminal/endsWithOwner.js";
import {
	bothRead,
	type Reason,
	reasonIn,
	Refusal,
	RETRY_CHANGES_NOTHING,
	ASK_WHY_FIRST,
	personDoes,
} from "../../../model/refusal.js";
import { oneAtATime } from "../../../model/inTurn.js";

export type OpRunResult =
	| ({ readonly kind: "output" } & Pick<ProgramRan, "stdout">)
	| ({ readonly kind: "failed" } & Pick<ProgramRan, "stderr" | "code">)
	| { readonly kind: "timeout" }
	/** It could not be started at all (`ENOENT`, `EACCES`). */
	| { readonly kind: "unstartable"; readonly reason: string };

export type OpRun = (
	program: string,
	args: readonly string[],
	timeoutMs: number,
) => Promise<OpRunResult>;

/**
 * A 1Password Login item: `user` is its username, `""` where it has none;
 * `hints` its tags.
 */
export interface OpLogin extends Login {
	readonly id: string;
	readonly title: string;
}

export class OpRefused extends Refusal {
	constructor({ message, shown }: Reason) {
		super(message, shown);
		this.name = "OpRefused";
	}
}

export interface OpSourceOptions {
	/**
	 * Where `op` is: `[runtimes] op` looked up on the login PATH. Required:
	 * no default PATH (`shell/runtimes.ts`), and no test runs the real `op`.
	 */
	readonly program: () => Promise<ConfiguredProgram>;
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

export type OpFailure =
	| "accounts"
	| "denied"
	| "noOtp"
	| "notFound"
	| "signedOut"
	| "other";

/**
 * The words are 1Password's, matched loosely and unverified against a real `op`
 * (`docs/secrets.md`, "What to verify on a Mac").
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

/** Where the 1Password app keeps `CLI_SETTING`, and its SSH agent. */
export const DEVELOPER_SETTINGS = menuPath("設定", "開発者");

const CLI_SETTING = "1Password CLI と連携";

const OP_SETTING = settingsPath("Advanced", SETTINGS_HEADINGS.programs);

function both(reason: Reason, then: string): Reason {
	return {
		message: `${reason.message}${then}`,
		shown: `${reason.shown}${then}`,
	};
}

const refused = (why: string, then: Reason): Reason => ({
	message: `${why}${then.message}`,
	shown: `${why}${then.shown}`,
});

const OP_NAMED = personDoes(
	`設定の [runtimes] op (${OP_SETTING}) に op の絶対パスを書いて`,
);

const inOrder = (first: Reason, second: Reason): Reason => ({
	message: `${first.message}${second.message}`,
	shown: `${first.shown}${second.shown}`,
});

const INSTALL: Reason = inOrder(
	both(
		personDoes(
			`1Password CLI を入れて (macOS なら \`brew install 1password-cli\`。手順は https://developer.1password.com/docs/cli/get-started/)、1Password アプリの${DEVELOPER_SETTINGS}で「${CLI_SETTING}」をオンにして`,
		),
		"そのあと、もう一度試してください。入っているのに見つからないなら、",
	),
	both(
		OP_NAMED,
		"名前だけなら、DevHub が起動時に読み込むログインシェルの PATH から探します。",
	),
);

const UNKNOWN_ANSWER =
	"この版の DevHub が知らない形を 1Password の op が返したのかもしれません。";

export function opMissing(what: string, why: Reason): Reason {
	return reasonIn(
		why,
		(said) => `${notFoundOp(what, said)}${INSTALL.message}`,
		(said) => `${notFoundOp(what, said)}${INSTALL.shown}`,
	);
}

function notFoundOp(what: string, why: string): string {
	return `1Password の CLI (op) が見つからないため (${why})、${what} を読めませんでした。`;
}

export function opRefusal(
	what: string,
	failure: OpFailure,
	stderr: string,
	code: number | null,
): Reason {
	const said = opSaid(stderr);
	const quoted = said === "" ? "" : ` (op: ${said})`;

	switch (failure) {
		case "accounts":
			return refused(
				`1Password のアカウントが複数あり、op がどれを使うか決められなかったため、${what} を読めませんでした${quoted}。`,
				personDoes(
					"ログインシェルの設定 (~/.zprofile など) で OP_ACCOUNT に使うアカウント (サインインのアドレス。例: my.1password.com) を export して、DevHub を再起動して",
				),
			);
		case "denied":
			return {
				message: `マスターが 1Password の承認をしなかった (閉じたか、拒んだか、時間内に答えなかった) ため、${what} を読めませんでした${quoted}。${ASK_WHY_FIRST}必要ならマスターに、何のために要るかを伝えてください。`,
				shown: `1Password で承認されなかったため、${what} を読めませんでした${quoted}。使うなら、もう一度実行して 1Password の確認で承認してください。`,
			};
		case "noOtp":
			return refused(
				`1Password の項目 ${what} にはワンタイムパスワードがないため、コードを読めませんでした${quoted}。`,
				{
					message: "コードが要るなら browser ask でマスターに頼んでください。",
					shown:
						"コードが要るなら、1Password の項目にワンタイムパスワードを追加してください。",
				},
			);
		case "notFound":
			return refused(
				`1Password に ${what} が見つからなかったため、読めませんでした${quoted}。`,
				((asked) => ({
					message: `${asked.message}直るまでは${RETRY_CHANGES_NOTHING}。`,
					shown: asked.shown,
				}))(
					personDoes(
						"保管庫・項目・フィールドの名前を 1Password のものと見比べて、設定の参照を直すか、1Password に項目を作って",
					),
				),
			);
		case "signedOut":
			return refused(
				`1Password の CLI (op) が 1Password にサインインしていないため (1Password アプリが起動していないかロックされているか、アプリの${DEVELOPER_SETTINGS}の「${CLI_SETTING}」がオフ)、${what} を読めませんでした${quoted}。`,
				both(
					personDoes(
						"1Password アプリを開いてロックを解除し、その連携をオンにして",
					),
					"そのあと、もう一度試してください。",
				),
			);
		case "other":
			return refused(
				`1Password の CLI (op) が ${what} を読めませんでした (${exitCodeWords(code)}${said === "" ? "" : `、op: ${said}`})。`,
				personDoes(
					"1Password アプリが開いていて、CLI との連携がオンか確かめて",
					"この文を伝えて",
				),
			);
	}
}

export function opTimedOut(what: string, timeoutMs: number): Reason {
	const why = `1Password の CLI (op) が ${limitLength(timeoutMs)}以内に答えなかったため (1Password の承認に誰も答えなかったのかもしれません)、${what} を読めませんでした。`;
	return {
		message: `${why}マスターがいるときに一度だけ頼み直してください (何度も繰り返さないでください)。`,
		shown: `${why}もう一度実行して、1Password の確認に答えてください。`,
	};
}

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
			return origin.kind === "refused" ? [] : [origin.value];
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
				hints: filledStringsIn(tags),
			},
		];
	});
}

/**
 * Started here, in main and in main's own session, not by the process host,
 * which gives each program a session of its own: 1Password's approval is for
 * the session `op` is run in, and whether a new one each time would ask the
 * person at every value is not known (`docs/secrets.md`, "What to verify on a
 * Mac").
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
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
			if (err.length < 16_384) err += chunk;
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
				succeeded({ code })
					? { kind: "output", stdout }
					: { kind: "failed", stderr: err, code },
			);
		});
	});

export class OpSource {
	readonly #program: OpSourceOptions["program"];
	readonly #run: OpRun;
	readonly #timeoutMs: number;
	readonly #inTurn = oneAtATime();

	constructor(options: OpSourceOptions) {
		this.#program = options.program;
		this.#run = options.run ?? spawnOp;
		this.#timeoutMs = options.timeoutMs ?? PROMPT_WAIT_MS;
	}

	async read(ref: OpRef): Promise<SecretValue> {
		const what = ref.uri;
		const stdout = await this.#call(
			["read", "--no-newline", ref.uri],
			what,
			false,
		);
		if (stdout === "") {
			const why = `1Password の ${ref.uri} は空のため、使いませんでした。`;
			throw new OpRefused(
				refused(
					why,
					personDoes("その項目のフィールドに値を入れるか、設定の参照を直して"),
				),
			);
		}
		return new SecretValue(stdout);
	}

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
			throw new OpRefused({
				message: `${what} を読めませんでした (${failureText(failure)})。${UNKNOWN_ANSWER}マスターに伝えてください。`,
				shown: `${what} を読めませんでした。${UNKNOWN_ANSWER}`,
			});
		}
	}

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

	/**
	 * After the one before it: two at once would be two prompts the person cannot
	 * tell apart.
	 */
	#call(args: readonly string[], what: string, otp: boolean): Promise<string> {
		return this.#inTurn(() => this.#once(args, what, otp));
	}

	async #once(
		args: readonly string[],
		what: string,
		otp: boolean,
	): Promise<string> {
		const program = await this.#program();
		if (program.kind === "unavailable") {
			throw new OpRefused(
				opMissing(
					what,
					reasonIn(runtimeUnavailableInJapanese(program), (why) =>
						withoutStop(why),
					),
				),
			);
		}
		const result = await this.#run(program.value, args, this.#timeoutMs);
		switch (result.kind) {
			case "output":
				return result.stdout;
			case "unstartable":
				throw new OpRefused(
					opMissing(
						what,
						bothRead(`${program.value} を起動できません: ${result.reason}`),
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
