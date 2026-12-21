/**
 * Logins and secrets an Agent asks DevHub to fill into its page, and
 * secrets it asks DevHub to hand to a program it runs (`docs/secrets.md`,
 * "Logins in the browser" and "Programs"; `docs/decisions/secrets.md`,
 * records 1 and 2): where logins are found, the one approval of each fill
 * and each program run, what is remembered until DevHub quits, and the log.
 *
 * - **Candidates.** A login is any entry of a source in `[credentials]
 *   sources` whose origin matches the page (`logins.ts`). `devhub://<ns>`
 *   is DevHub's own entries whose reference is in that namespace;
 *   `op://<vault>` is that vault's Login items in 1Password, listed by `op`
 *   without their passwords (`sources/op.ts`): their username is the user
 *   id, their tags the hints. A source that could not be read is said,
 *   never skipped quietly. Nothing secret is in a candidate: its user id
 *   and hints are for the Agent to choose by. A 1Password vault's list is
 *   kept until DevHub quits when the vault is in `[secrets]
 *   remember_until_quit` (each listing may make 1Password ask).
 * - **Approval.** Every fill an Agent asks for is approved by the person, in
 *   a question of DevHub's window naming the Agent, the page's origin and
 *   the item (several: a list to pick from), then Touch ID on a Mac that has
 *   it. Without Touch ID the window's button is the approval, said in the
 *   question as the weaker one. The question is never answered by `pane
 *   answer` (any shell of the person's user can claim to be the person);
 *   with Touch ID, `devhub --tell secrets approve <request>` answers it from
 *   a terminal and Touch ID is still asked. Unanswered within two minutes,
 *   it is refused. A program run with secrets (`approveProgram`) is asked
 *   the same way (`#ask`), naming the Agent, every reference, the whole
 *   argv and the directory.
 * - **Remembering.** For an item of a source in `[secrets]
 *   remember_until_quit`, an approval holds for the same Agent, item and
 *   origin until DevHub quits (or the settings, the store or the Agent's
 *   grant change: `forget`); for a program, when every reference's source
 *   is listed, for the same Agent, references, argv and directory; for
 *   ssh, a signature only (`approveSsh`): a password the askpass hands out
 *   is asked for every time.
 * - **One-time codes.** An approved fill of an item that may have one (a
 *   1Password item: `op` is asked for its code when it is filled; DevHub's
 *   own entries hold none) leaves the code to be filled on the same tab and
 *   origin within two minutes, without asking again (`fill-login --otp`).
 *   The code is read from 1Password each time, never kept.
 * - **The log.** `<state>/credentials-audit.jsonl`, by the browser audit's
 *   rules (`main/browser/audit.ts`): who, where, which item and user id,
 *   and the outcome; never a value, nor a length beyond the one the Agent
 *   was told.
 *
 * Every refusal is a `CredentialRefused`, complete on its own in Japanese.
 */

import {
	sourceOf,
	parseSecretRef,
	secretRef,
	type SecretRef,
} from "../../model/secretRef.js";
import type { AuditEntry, AuditLog } from "../browser/audit.js";
import { matchLogins, recordRef, type LoginBook } from "./logins.js";
import type { SecretResolver } from "./resolver.js";
import type { SecretValue } from "./secretValue.js";
import type { OpLogin } from "./sources/op.js";

/** How long a fill waits for the person, and an approved code stays fillable. */
export const APPROVAL_MS = 2 * 60_000;

/** A fill refused: the message says what happened, why, and what to do next. */
export class CredentialRefused extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CredentialRefused";
	}
}

/** One login that matches a page. Nothing in it is secret. */
export interface LoginCandidate {
	/** `devhub://web`, `op://Private`. */
	readonly source: string;
	/** The item, as the log and the person name it: its reference, or a 1Password item's id. */
	readonly item: string;
	readonly title: string;
	readonly user: string;
	readonly hints: readonly string[];
	/** The item's origin that matched the page. */
	readonly origin: string;
	readonly exact: boolean;
	/** Where its password is. */
	readonly password: SecretRef;
	/** Its current one-time code, when the item has one. */
	readonly otp?: (why: string) => Promise<SecretValue>;
}

/** What a page's logins are, as `browser logins` says them. */
export interface LoginList {
	readonly candidates: readonly LoginCandidate[];
	/** Items of the same site refused because the page is `http:` and the item `https:`. */
	readonly insecure: readonly LoginCandidate[];
	/** Each source listed that was not read, and why. */
	readonly unread: readonly string[];
	/** The sources searched, as configured. */
	readonly sources: readonly string[];
}

/** One fill the person is asked to approve. */
export interface FillRequest {
	readonly agentId: string;
	readonly agentName: string;
	readonly workspaceId: string;
	readonly tab: number;
	/** The page's origin. */
	readonly origin: string;
	/** A login, or a value of `[secrets] for_agents` into a field. */
	readonly kind: "login" | "secret";
	/** For a login: the user id the Agent named, if it did. */
	readonly user?: string;
	readonly candidates: readonly LoginCandidate[];
	/** For a secret: the field it goes into, as the snapshot names it. */
	readonly field?: string;
	/** The asking command went away: the question is withdrawn. */
	readonly gone?: AbortSignal;
}

/** How a fill was approved. */
export type ApprovedVia = "touch-id" | "dialog" | "remembered";

export interface Approved {
	readonly chosen: LoginCandidate;
	readonly via: ApprovedVia;
}

/** One question to the person in DevHub's window (`PaneService.question`). */
export interface ApprovalQuestion {
	readonly who: string;
	readonly workspaceId: string;
	/** Where `pane asks` says it is: ブラウザ, コマンド. */
	readonly about: string;
	readonly what: string;
	readonly title: string;
	readonly question: string;
	readonly rows: readonly {
		readonly word: string;
		readonly label: string;
		readonly english: string;
	}[];
	/** What `pane answer` says instead of answering it. */
	readonly cliRefusal: string;
	readonly timeoutMs: number;
}

/** How the person is asked: the window's question, and Touch ID. */
export interface Approver {
	/** The word of the row chosen; undefined: none (closed, timed out, `gone`). */
	ask(
		question: ApprovalQuestion,
		gone: AbortSignal,
	): Promise<string | undefined>;
	/** Whether Touch ID can be asked now (a Mac with the sensor, unlocked). */
	touchId(): boolean;
	/** Touch ID: whether the person approved. */
	promptTouchId(reason: string): Promise<boolean>;
}

export interface CredentialsPorts {
	readonly book: LoginBook;
	readonly resolver: SecretResolver;
	/** `[credentials] sources`. */
	sources(): readonly string[];
	/** `[secrets] for_agents`. */
	forAgents(): readonly string[];
	/** `[secrets] remember_until_quit`. */
	rememberUntilQuit(): readonly string[];
	readonly approver: Approver;
	readonly audit: AuditLog;
	readonly now?: () => number;
}

/**
 * One run of a program with secrets the person is asked to approve
 * (`devhub --tell secrets exec`, `exec.ts`): who asks, every reference, the
 * whole argv and where it runs.
 */
export interface ProgramRequest {
	/** The asking Agent; undefined: a terminal that is not an Agent's. */
	readonly agentId: string | undefined;
	readonly agentName: string;
	readonly workspaceId: string;
	/** Each variable and the reference it is given. */
	readonly env: readonly { readonly name: string; readonly ref: SecretRef }[];
	/** The reference written to its stdin. */
	readonly stdin?: SecretRef;
	readonly argv: readonly string[];
	/** Its directory, on the machine it runs on. */
	readonly cwd: string;
	/** `""` on this machine, ` on <host>` on another (`Runtime.where`). */
	readonly where: string;
	/** The asking command went away: the question is withdrawn. */
	readonly gone?: AbortSignal;
}

/**
 * One use of a secret by an ssh an Agent (or a terminal that is no Agent)
 * runs (`main/secrets/ssh/sshSecrets.ts`): a login's password through the
 * askpass, or a signature with a key DevHub holds (a key's passphrase never
 * leaves DevHub).
 */
export interface SshRequest {
	/** The asking Agent; undefined: a terminal that is not an Agent's. */
	readonly agentId: string | undefined;
	readonly agentName: string;
	readonly workspaceId: string;
	/**
	 * What is used: a password the askpass hands to the program that asked
	 * (never remembered), or a signature of DevHub's agent (the key stays in
	 * DevHub; remembered per `remember_until_quit`).
	 */
	readonly use: "password" | "signature";
	/** The login, or the key, as the person reads it. */
	readonly item: string;
	/** The references whose sources decide `remember_until_quit`. */
	readonly refs: readonly SecretRef[];
	/** The host, as far as it is known: `build.example.com`, or a sentence that it is not. */
	readonly host: string;
	/**
	 * Whether the connection told DevHub's agent its host (`session-bind`,
	 * not forwarded). Only then is a signature's approval remembered: on an
	 * unbound one, `host` names no host, and an approval kept for it would
	 * sign anything for any host.
	 */
	readonly bound: boolean;
	readonly gone?: AbortSignal;
}

/**
 * What the one approval (`Credentials.#ask`) puts to the person, whatever
 * is approved: a fill or a program. Its refusals are complete sentences
 * made of `nothing` (what was not done) and `purpose` (what the Agent says
 * in an escalation instead of retrying).
 */
interface Asking {
	readonly agentName: string;
	readonly workspaceId: string;
	/** Where `pane asks` says it is: ブラウザ, コマンド. */
	readonly about: string;
	readonly title: string;
	/** What would be done, for `pane asks`. */
	readonly what: string;
	/** The question's sentence, before how it is approved. */
	readonly body: string;
	/** The rows to choose from, in order; the refusing row follows. */
	readonly rows: readonly {
		readonly label: string;
		readonly english: string;
	}[];
	readonly deny: { readonly label: string; readonly english: string };
	/** Each row's name, for `secrets approve <id> --user <name>` and its list. */
	readonly choices: readonly string[];
	/** The page's origin, or the program's directory: for `secrets approve`'s list. */
	readonly place: string;
	/** What Touch ID says, for the row chosen. */
	touchReason(index: number): string;
	/** The refusal when the person chose the refusing row. */
	readonly denied: string;
	/** `入力していません`: what was not done. */
	readonly nothing: string;
	/** `何のためにどのサイトに入りたいか`: what an escalation says. */
	readonly purpose: string;
	readonly gone?: AbortSignal;
}

/** A request waiting for the person, answerable by `secrets approve`. */
interface Pending {
	readonly id: string;
	readonly asking: Asking;
	settle(word: string): void;
}

/** A code approved with its login, fillable until `until`. */
interface OtpWindow {
	readonly agentId: string;
	readonly tab: number;
	readonly origin: string;
	readonly chosen: LoginCandidate;
	readonly until: number;
}

/** How each use of an SSH secret is said. */
const SSH_USE_WORDS: Readonly<
	Record<
		SshRequest["use"],
		{ readonly noun: string; readonly english: string; readonly how: string }
	>
> = {
	password: {
		noun: "パスワード",
		english: "the password",
		how: "パスワードそのものが、尋ねてきたプログラムにそのまま渡ります。ふつうは ssh ですが、DevHub にはそれを確かめる方法がありません。エージェントが devhub --tell secrets askpass を自分で実行したのなら、エージェントがパスワードを読めます。この承認は覚えず、渡すたびに尋ねます。",
	},
	signature: {
		noun: "鍵での署名",
		english: "a signature",
		how: "鍵は DevHub の中にあって署名だけをし、エージェントには鍵は渡りません。",
	},
};

/** A word of an argv as a shell would take it back: quoted when it needs it. */
export function quoteWord(word: string): string {
	return /^[A-Za-z0-9_@%+=:,./-]+$/u.test(word)
		? word
		: `'${word.replaceAll("'", "'\\''")}'`;
}

/** A candidate as the person and the Agent read it: `alice@example.test (devhub://web、ヒント: admin)`. */
export function candidateWords(candidate: LoginCandidate): string {
	return `${candidate.user} (${candidate.source}${candidate.title === "" ? "" : `、${candidate.title}`}${candidate.hints.length === 0 ? "" : `、ヒント: ${candidate.hints.join(" / ")}`})`;
}

export class Credentials {
	readonly #ports: CredentialsPorts;
	readonly #pending = new Map<string, Pending>();
	/** `agentId \0 item \0 origin`: approvals kept until DevHub quits. */
	readonly #remembered = new Set<string>();
	readonly #otp: OtpWindow[] = [];
	/** `op://<vault>` of `remember_until_quit`: its Login items, listed once. */
	readonly #opLists = new Map<string, readonly OpLogin[]>();
	#next = 1;

	constructor(ports: CredentialsPorts) {
		this.#ports = ports;
	}

	get redactions() {
		return this.#ports.resolver.redactions;
	}

	/** DevHub's own login entries (`secrets logins`). */
	get book(): LoginBook {
		return this.#ports.book;
	}

	/** `[credentials] sources`, as the settings have them now. */
	sources(): readonly string[] {
		return this.#ports.sources();
	}

	#now(): number {
		return this.#ports.now?.() ?? Date.now();
	}

	// ------------------------------------------------------------ candidates

	/** The logins of the page at `pageUrl`, from every source listed. */
	async logins(pageUrl: string): Promise<LoginList> {
		const sources = this.#ports.sources();
		const unread: string[] = [];
		const candidates: LoginCandidate[] = [];
		const insecure: LoginCandidate[] = [];
		const records = this.#ports.book.list();
		for (const source of sources) {
			if (source.startsWith("op://")) {
				const vault = source.slice("op://".length);
				let items: readonly OpLogin[];
				try {
					items = await this.#opLogins(source, vault);
				} catch (failure: unknown) {
					unread.push(
						`${source}: ${failure instanceof Error ? failure.message : String(failure)}`,
					);
					continue;
				}
				const op = this.#ports.resolver.op;
				const candidate = (
					item: OpLogin,
					origin: string,
					exact: boolean,
				): LoginCandidate => ({
					source,
					item: item.id,
					title: item.title,
					user: item.user,
					hints: item.tags,
					origin,
					exact,
					// The vault as the source names it, so that `sourceOf` is the
					// source `remember_until_quit` lists.
					password: secretRef(`${source}/${item.id}/password`),
					otp: () => op.otp(vault, item.id),
				});
				const found = matchLogins(items, pageUrl);
				for (const { item, origin, exact } of found.matches)
					candidates.push(candidate(item, origin, exact));
				for (const item of found.insecure)
					insecure.push(candidate(item, item.origins[0] ?? "", false));
				continue;
			}
			const mine = records.flatMap((record) => {
				const ref = recordRef(record);
				return ref !== undefined && sourceOf(ref) === source
					? [{ ...record, password: ref }]
					: [];
			});
			const found = matchLogins(mine, pageUrl);
			for (const { item, origin, exact } of found.matches)
				candidates.push({
					source,
					item: item.ref,
					title: item.password.name,
					user: item.user,
					hints: item.hints,
					origin,
					exact,
					password: item.password,
				});
			for (const item of found.insecure)
				insecure.push({
					source,
					item: item.ref,
					title: item.password.name,
					user: item.user,
					hints: item.hints,
					origin: item.origins[0] ?? "",
					exact: false,
					password: item.password,
				});
		}
		// Exact origins first, whichever source.
		candidates.sort((a, b) => Number(b.exact) - Number(a.exact));
		return { candidates, insecure, unread, sources };
	}

	/** A 1Password vault's Login items: kept until quit when it is listed there. */
	async #opLogins(source: string, vault: string): Promise<readonly OpLogin[]> {
		const kept = this.#opLists.get(source);
		if (kept !== undefined) return kept;
		const items = await this.#ports.resolver.op.logins(vault);
		if (this.#ports.rememberUntilQuit().includes(source))
			this.#opLists.set(source, items);
		return items;
	}

	/** Why no login matches `origin`: what the Agent is told, complete. */
	noLogin(origin: string, list: LoginList): string {
		const sources =
			list.sources.length === 0 ? "なし" : list.sources.join(", ");
		if (list.insecure.length > 0)
			return `${origin} は http のページで、合うログイン情報 (${list.insecure.map((one) => one.user).join(", ")}) は https のサイトのものなので、入力しません (暗号化されない通信にパスワードを流さないため)。https の URL を開き直してから (devhub --tell browser navigate https://…)、もう一度 fill-login してください。`;
		if (list.unread.length > 0)
			return `${origin} に合うログイン情報は、読めた出どころ ([credentials] sources: ${sources}) にはありませんでした。読めなかった出どころがあります:\n${list.unread.join("\n")}\nその理由のとおりにマスターに頼み、直ったらもう一度試してください。`;
		return `${origin} に合うログイン情報は、[credentials] sources (${sources}) のどれにもありませんでした。マスターに、このサイトのログイン情報を DevHub か 1Password に登録してもらうよう頼んでください (DevHub なら、マスターが \`devhub --tell secrets logins add devhub://web/<名前> --origin ${origin} --user <ID> [--hint …]\` を実行し、パスワードを標準入力から渡す。1Password なら、sources に書いた保管庫のログイン項目のウェブサイトに ${origin} を入れる)。再試行しても結果は変わりません。`;
	}

	/**
	 * `fill-secret`'s reference: one the person listed in `[secrets]
	 * for_agents`, as the one candidate of its own approval.
	 */
	secretCandidate(text: string, origin: string): LoginCandidate {
		const parsed = this.agentRef(text, "入力しませんでした");
		return {
			source: sourceOf(parsed),
			item: parsed.uri,
			title: "",
			user: "",
			hints: [],
			origin,
			exact: true,
			password: parsed,
		};
	}

	// -------------------------------------------------------------- approval

	#key(agentId: string, item: string, origin: string): string {
		return `${agentId}\u0000${item}\u0000${origin}`;
	}

	/**
	 * A reference an Agent named (`fill-secret`, `secrets exec`): one the
	 * person listed in `[secrets] for_agents`, or a refusal saying what was
	 * not done (`notDone`) and where the person lists it.
	 */
	agentRef(text: string, notDone: string): SecretRef {
		const parsed = parseSecretRef(text);
		if ("problem" in parsed) throw new CredentialRefused(parsed.problem);
		if (!this.#ports.forAgents().includes(parsed.uri))
			throw new CredentialRefused(
				`${parsed.uri} は [secrets] for_agents にないため、${notDone}。エージェントが使えるシークレットは、マスターがそこに書いた参照だけです。要るならマスターに「settings.toml の [secrets] for_agents に ${parsed.uri} を加えてください」と頼んでください。再試行しても結果は変わりません。`,
			);
		return parsed;
	}

	/**
	 * The person's approval of one fill, or a `CredentialRefused` that says
	 * why not. A remembered approval (`remember_until_quit`) is used only
	 * when the item is already chosen: a choice among several is the
	 * person's each time.
	 */
	async approve(request: FillRequest): Promise<Approved> {
		const offered =
			request.user === undefined
				? request.candidates
				: request.candidates.filter((one) => one.user === request.user);
		if (offered.length === 0)
			throw new CredentialRefused(
				`ユーザー ID ${JSON.stringify(request.user)} のログイン情報は ${request.origin} にありません。あるのは ${request.candidates.map((one) => JSON.stringify(one.user)).join("、")} です (devhub --tell browser logins でヒントと一緒に見られます)。そのどれかを --user に付けて、もう一度頼んでください。`,
			);
		const only = offered.length === 1 ? offered[0] : undefined;
		if (
			only !== undefined &&
			this.#remembered.has(
				this.#key(request.agentId, only.item, request.origin),
			)
		) {
			if (this.#ports.rememberUntilQuit().includes(only.source))
				return { chosen: only, via: "remembered" };
			this.#remembered.delete(
				this.#key(request.agentId, only.item, request.origin),
			);
		}
		const what =
			request.kind === "login"
				? offered.length === 1
					? `ログイン情報 ${candidateWords(offered[0]!)}`
					: `ログイン情報 (${String(offered.length)} 件から選ぶ)`
				: `シークレット ${offered[0]!.item} (欄: ${request.field ?? "?"})`;
		const code =
			request.kind === "login" && offered.some((one) => one.otp !== undefined)
				? "1Password の項目にワンタイムパスワードがあれば、この承認でそのコードも入力します (ページにコードの欄があればいっしょに、なければ 2 分以内に同じタブで頼まれたとき)。"
				: "";
		const { index, via } = await this.#ask({
			agentName: request.agentName,
			workspaceId: request.workspaceId,
			about: "ブラウザ",
			title:
				request.kind === "login" ? "ログイン情報の入力" : "シークレットの入力",
			what: `fill ${what} into ${request.origin}`,
			body: `${request.agentName} が ${request.origin} のページに${what}を入力しようとしています。エージェントには値は渡らず、DevHub が欄に入力します。${code}`,
			rows: offered.map((one) => ({
				label:
					request.kind === "login"
						? `${candidateWords(one)} を入力する`
						: `${one.item} を入力する`,
				english:
					request.kind === "login"
						? `Fill ${one.user} (${one.source})`
						: `Fill ${one.item}`,
			})),
			deny: { label: "入力しない", english: "Don't Fill" },
			choices: offered.map((one) => one.user || one.item),
			place: request.origin,
			touchReason: (chosen) =>
				`${request.agentName} が ${request.origin} に ${request.kind === "login" ? `${offered[chosen]!.user} のログイン情報` : offered[chosen]!.item} を入力します`,
			denied: `マスターが入力を承認しなかった (「入力しない」を選んだ) ため、${request.kind === "login" ? "ログイン情報" : "シークレット"}を入力していません。`,
			nothing: "入力していません",
			purpose: "何のためにどのサイトに入りたいか",
			...(request.gone === undefined ? {} : { gone: request.gone }),
			...(offered.length > 1
				? {
						several:
							"マスターが選ばずに閉じたため入力していません。候補は `devhub --tell browser logins` で見られます。使う ID が分かっているなら `--user <id>` を付けてもう一度頼んでください。",
					}
				: {}),
		});
		const chosen = offered[index]!;
		if (this.#ports.rememberUntilQuit().includes(chosen.source))
			this.#remembered.add(
				this.#key(request.agentId, chosen.item, request.origin),
			);
		return { chosen, via };
	}

	/**
	 * The person's approval of one run of a program with secrets
	 * (`secrets exec`), or a `CredentialRefused` that says why not. The
	 * question names the Agent, every reference, the whole argv and the
	 * directory. Remembered until DevHub quits only when every reference's
	 * source is in `remember_until_quit`, for the same Agent, references,
	 * argv and directory.
	 */
	async approveProgram(request: ProgramRequest): Promise<ApprovedVia> {
		const refs = [
			...request.env.map((one) => one.ref),
			...(request.stdin === undefined ? [] : [request.stdin]),
		];
		const given = [
			...request.env.map((one) => `${one.name}=${one.ref.uri}`),
			...(request.stdin === undefined ? [] : [`標準入力=${request.stdin.uri}`]),
		].join("、");
		const command = request.argv.map((word) => quoteWord(word)).join(" ");
		const key = this.#key(
			request.agentId ?? "",
			`exec ${given}`,
			`${request.where} ${request.cwd} ${JSON.stringify(request.argv)}`,
		);
		// Only an Agent's approval is kept: a terminal that is no Agent has
		// no identity of its own to keep it for.
		const kept =
			request.agentId !== undefined &&
			refs.every((ref) =>
				this.#ports.rememberUntilQuit().includes(sourceOf(ref)),
			);
		if (this.#remembered.has(key)) {
			if (kept) return "remembered";
			this.#remembered.delete(key);
		}
		const directory = `${request.cwd}${request.where}`;
		const { via } = await this.#ask({
			agentName: request.agentName,
			workspaceId: request.workspaceId,
			about: "コマンド",
			title: "シークレットを渡すコマンドの実行",
			what: `run ${command} in ${directory} with ${given}`,
			body: `${request.agentName} が、シークレット (${given}) を渡してコマンドを実行しようとしています。\nコマンド: ${command}\nディレクトリ: ${directory}\n値はコマンドだけに渡り、エージェントには出力がマスクされて返ります。ただしコマンドは値を外へ送ったり書き換えて表示したりできるので、何をするコマンドか確かめてください。`,
			rows: [
				{
					label: "シークレットを渡して実行する",
					english: "Run With Secrets",
				},
			],
			deny: { label: "実行しない", english: "Don't Run" },
			choices: [request.argv[0] ?? ""],
			place: directory,
			touchReason: () =>
				`${request.agentName} が ${request.argv[0] ?? ""} に ${given} を渡して実行します`,
			denied:
				"マスターが実行を承認しなかった (「実行しない」を選んだ) ため、シークレットを渡さず、コマンドを実行していません。",
			nothing: "実行していません",
			purpose: "何のためにそのコマンドをシークレット付きで実行したいか",
			...(request.gone === undefined ? {} : { gone: request.gone }),
		});
		if (kept) this.#remembered.add(key);
		return via;
	}

	/**
	 * The person's approval of one use of a secret by an Agent's ssh (or a
	 * terminal's), or a `CredentialRefused` that says why not: the question
	 * names the Agent, the login or key, what is used and the host.
	 * Remembered until DevHub quits only for an Agent's signature, when its
	 * references' sources are all in `remember_until_quit`, for the same
	 * Agent, key and host, on a connection bound to its host. A password never is: it is handed to whatever
	 * program asked, which nothing proves is ssh, so each is asked.
	 */
	async approveSsh(request: SshRequest): Promise<ApprovedVia> {
		const what = SSH_USE_WORDS[request.use];
		const key = this.#key(
			request.agentId ?? "",
			`ssh ${request.use} ${request.item}`,
			request.host,
		);
		const kept =
			request.use === "signature" &&
			request.agentId !== undefined &&
			request.bound &&
			request.refs.length > 0 &&
			request.refs.every((ref) =>
				this.#ports.rememberUntilQuit().includes(sourceOf(ref)),
			);
		if (this.#remembered.has(key)) {
			if (kept) return "remembered";
			this.#remembered.delete(key);
		}
		const { via } = await this.#ask({
			agentName: request.agentName,
			workspaceId: request.workspaceId,
			about: "SSH",
			title: `SSH の${what.noun}`,
			what: `use ${what.english} of ${request.item} for ssh to ${request.host}`,
			body:
				request.use === "password"
					? `${request.agentName} が、${request.item} のパスワードを求めています (ssh の問いとして)。\nホスト: ${request.host}\n${what.how}渡れば、ssh はそのホストにログインし、エージェントはそこでコマンドを実行できます。`
					: `${request.agentName} の ssh が、${request.item} の${what.noun}を使おうとしています。\nホスト: ${request.host}\n${what.how}ssh はそのホストにログインし、エージェントはそこでコマンドを実行できます。`,
			rows: [
				request.use === "password"
					? {
							label: "パスワードを尋ねたプログラムに渡す",
							english: "Hand Over the Password",
						}
					: {
							label: `${what.noun}を使わせる`,
							english: `Allow ${what.english}`,
						},
			],
			deny: { label: "使わせない", english: "Don't Allow" },
			choices: [request.item],
			place: request.host,
			touchReason: () =>
				request.use === "password"
					? `${request.agentName} が尋ねたプログラムに ${request.item} のパスワードを渡します`
					: `${request.agentName} の ssh が ${request.host} に ${request.item} の${what.noun}を使います`,
			denied: `マスターが承認しなかった (「使わせない」を選んだ) ため、ssh に ${request.item} の${what.noun}を渡していません。`,
			nothing: `ssh に${what.noun}を渡していません`,
			purpose: "何のためにどのホストへ ssh したいか",
			...(request.gone === undefined ? {} : { gone: request.gone }),
		});
		if (kept) this.#remembered.add(key);
		return via;
	}

	/**
	 * The one approval: the question in DevHub's window, raced with `secrets
	 * approve` from a terminal, then Touch ID where there is one. The index
	 * of the row chosen and how, or a `CredentialRefused` that says why not.
	 */
	async #ask(
		asking: Asking & { readonly several?: string },
	): Promise<{ readonly index: number; readonly via: ApprovedVia }> {
		const approver = this.#ports.approver;
		const touch = approver.touchId();
		const id = `l${String(this.#next++)}`;
		const answered = new AbortController();
		const deadline = AbortSignal.timeout(APPROVAL_MS);
		const signals = [answered.signal, deadline];
		if (asking.gone !== undefined) signals.push(asking.gone);
		const withdrawn = AbortSignal.any(signals);
		let cliWord: string | undefined;
		const cli = new Promise<string>((resolve) => {
			this.#pending.set(id, {
				id,
				asking,
				settle: (word) => {
					cliWord = word;
					resolve(word);
					answered.abort();
				},
			});
		});
		let word: string | undefined;
		try {
			word = await Promise.race([
				approver.ask(this.#question(id, asking, touch), withdrawn),
				cli,
			]);
			word = cliWord ?? word;
		} finally {
			this.#pending.delete(id);
			answered.abort();
		}
		const again = `理由を聞かずに繰り返さないでください。必要ならエスカレーションで、${asking.purpose}を伝えてください。`;
		if (word === undefined || word === "deny") {
			if (asking.gone?.aborted === true)
				throw new CredentialRefused(
					`頼んだコマンドが終わったため、マスターへの承認の頼みを取り下げました。何も${asking.nothing}。`,
				);
			if (word === "deny")
				throw new CredentialRefused(`${asking.denied}${again}`);
			if (deadline.aborted)
				throw new CredentialRefused(
					`マスターが ${String(APPROVAL_MS / 60_000)} 分以内に答えなかったため、${asking.nothing}。マスターがいるときに一度だけ頼み直してください (何度も繰り返さないでください)。`,
				);
			if (asking.several !== undefined)
				throw new CredentialRefused(asking.several);
			throw new CredentialRefused(
				`マスターが承認せずに閉じたため${asking.nothing}。${again}`,
			);
		}
		const index = Number(word) - 1;
		if (!Number.isInteger(index) || asking.rows[index] === undefined)
			throw new CredentialRefused(
				`マスターの答えがどの候補でもなかったため、${asking.nothing}。もう一度頼んでください。`,
			);
		if (touch) {
			const approved = await approver.promptTouchId(asking.touchReason(index));
			if (!approved)
				throw new CredentialRefused(
					`マスターが Touch ID で承認しなかったため${asking.nothing}。${again}`,
				);
		}
		return { index, via: touch ? "touch-id" : "dialog" };
	}

	#question(id: string, asking: Asking, touch: boolean): ApprovalQuestion {
		const how = touch
			? "選ぶと Touch ID を求めます。"
			: "この環境には Touch ID がないため、このボタンが承認になります (Touch ID より弱い承認です)。";
		const several = asking.rows.length > 1;
		return {
			who: asking.agentName,
			workspaceId: asking.workspaceId,
			about: asking.about,
			what: asking.what,
			title: asking.title,
			question: `${asking.body}${how}${touch ? `\nターミナルからは devhub --tell secrets approve ${id}${several ? " --user <ID>" : ""} でも答えられます (そのあとも Touch ID を求めます)。` : ""}`,
			rows: [
				...asking.rows.map((row, index) => ({
					word: String(index + 1),
					...row,
				})),
				{ word: "deny", ...asking.deny },
			],
			cliRefusal: `この質問 (${asking.what}) には pane answer では答えられません: シークレットの承認は、DevHub のウィンドウのボタン${touch ? `か、devhub --tell secrets approve ${id} (そのあと Touch ID を求めます)` : ""}で答えます。`,
			timeoutMs: APPROVAL_MS,
		};
	}

	/**
	 * `devhub --tell secrets approve <request> [--user <id>]`: the person's
	 * answer from a terminal, followed by Touch ID. Refused where there is
	 * no Touch ID: a terminal of this user could be an Agent's, approving
	 * itself.
	 */
	approveFromCli(id: string, user: string | undefined): string {
		const pending = this.#pending.get(id);
		if (pending === undefined)
			throw new Error(
				`待っている承認 ${id} はありません。待っているものは DevHub のウィンドウに出ています (頼んだコマンドが終わったか、2 分たって断られたのかもしれません)。`,
			);
		if (!this.#ports.approver.touchId())
			throw new Error(
				`${id} はターミナルからは承認できません: この環境には Touch ID がないため、ターミナルからの承認はエージェント自身のシェルからの承認と区別できないからです。DevHub のウィンドウに出ている質問のボタンで答えてください。`,
			);
		const { choices } = pending.asking;
		const index =
			user === undefined
				? choices.length === 1
					? 0
					: -1
				: choices.findIndex((one) => one === user);
		if (index < 0)
			throw new Error(
				user === undefined
					? `${id} には候補が ${String(choices.length)} 件あります: ${choices.join("、")}。--user <ID> で選んでください。`
					: `${id} の候補にユーザー ID ${JSON.stringify(user)} はありません。あるのは ${choices.join("、")} です。`,
			);
		pending.settle(String(index + 1));
		return `${id} を承認に回しました (${pending.asking.agentName}、${pending.asking.place}、${choices[index]!})。Touch ID で確かめてから進めます。`;
	}

	/** The requests waiting for the person, for `secrets approve` with no id. */
	pending(): readonly {
		id: string;
		agent: string;
		/** The page's origin, or the program's directory. */
		where: string;
		/** What it would do: a fill, or a program run. */
		what: string;
		choices: readonly string[];
	}[] {
		return [...this.#pending.values()].map((one) => ({
			id: one.id,
			agent: one.asking.agentName,
			where: one.asking.place,
			what: one.asking.what,
			choices: one.asking.choices,
		}));
	}

	// ---------------------------------------------------------------- values

	/** The password (or secret) of an approved candidate, resolved now. */
	value(candidate: LoginCandidate, why: string): Promise<SecretValue> {
		return this.resolveRef(candidate.password, why, "入力していません");
	}

	/**
	 * An approved reference's value, resolved now; a refusal ends with what
	 * was not done (`nothing`: `入力していません`, `実行していません`).
	 */
	async resolveRef(
		ref: SecretRef,
		why: string,
		nothing: string,
	): Promise<SecretValue> {
		try {
			return await this.#ports.resolver.resolve(ref, why);
		} catch (failure: unknown) {
			throw new CredentialRefused(
				`${failure instanceof Error ? failure.message : String(failure)} 何も${nothing}。`,
			);
		}
	}

	/** After an approved login fill: its code is fillable for a while, unasked. */
	openOtp(
		agentId: string,
		tab: number,
		origin: string,
		chosen: LoginCandidate,
	): void {
		if (chosen.otp === undefined) return;
		this.#otp.push({
			agentId,
			tab,
			origin,
			chosen,
			until: this.#now() + APPROVAL_MS,
		});
	}

	/** The login whose code `fill-login --otp` fills now, or why none. */
	otpFor(agentId: string, tab: number, origin: string): LoginCandidate {
		const now = this.#now();
		for (let index = this.#otp.length - 1; index >= 0; index -= 1)
			if (this.#otp[index]!.until <= now) this.#otp.splice(index, 1);
		const open = [...this.#otp]
			.reverse()
			.find(
				(one) =>
					one.agentId === agentId && one.tab === tab && one.origin === origin,
			);
		if (open === undefined)
			throw new CredentialRefused(
				`このタブ (${origin}) には、2 分以内に承認されたワンタイムパスワードつきのログインがないため、コードを入力しませんでした。ワンタイムパスワードは、それを持つ項目 (1Password のログイン項目。DevHub の項目は ID・パスワード・ヒントだけで、コードを持たない) を fill-login したあと 2 分以内に、同じタブとオリジンで入力できます。まず fill-login でログインしてください。`,
			);
		return open.chosen;
	}

	/** Every approval remembered (settings, store or an Agent's grant changed). */
	forget(agentId?: string): void {
		if (agentId === undefined) {
			this.#remembered.clear();
			this.#otp.length = 0;
			this.#opLists.clear();
			return;
		}
		for (const key of [...this.#remembered])
			if (key.startsWith(`${agentId}\u0000`)) this.#remembered.delete(key);
		for (let index = this.#otp.length - 1; index >= 0; index -= 1)
			if (this.#otp[index]!.agentId === agentId) this.#otp.splice(index, 1);
	}

	// ------------------------------------------------------------------- log

	record(entry: Omit<AuditEntry, "at">): void {
		this.#ports.audit.record(entry);
	}

	/** The latest lines of the log, oldest first, every Agent's. */
	log(last = 50): readonly AuditEntry[] {
		return this.#ports.audit.history(last);
	}
}
