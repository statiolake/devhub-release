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
 * - **Approval.** Every fill an Agent asks for is approved by the person,
 *   in a question naming the Agent, the page's origin and the item
 *   (several: a list to pick from), then Touch ID on a Mac that has it.
 *   Without Touch ID the question's button is the approval, said in the
 *   question as the weaker one. A program run with secrets
 *   (`approveProgram`) and a use of ssh (`approveSsh`) are asked the same
 *   way (`#ask`).
 * - **The questions** (`docs/decisions/secrets.md`, record 14). A question
 *   waiting for the person stands in the one register of every question
 *   (`questions/questions.ts`), which every surface draws and none owns:
 *   the card in the asking Agent's conversation, the standing notice when
 *   no Agent's conversation can show it, the Orchestrator's escalation that
 *   points at the card. It stands until the person answers it (from
 *   DevHub's window only) or its asker goes away (withdrawn, which is said
 *   as that and is nobody's answer): there is no time limit, since the
 *   person may not have been there to see it. It is never an Agent's
 *   pending request, so neither `agent answer`, `pane answer` nor a leader
 *   can answer it; with Touch ID, `devhub --tell secrets approve <request>`
 *   answers an approval from a terminal and Touch ID is still asked.
 * - **Remembering.** For an item of a source in `[secrets]
 *   remember_until_quit`, an approval holds for the same Agent, item and
 *   origin until DevHub quits (or the settings, the store or the Agent's
 *   grant change: `forget`); for a program, when every reference's source
 *   is listed, for the same Agent, references, argv and directory. For
 *   ssh, a signature only, and by the person's choice at the question
 *   (`approveSsh`), not by that setting: a password the askpass hands out
 *   is asked for every time.
 * - **One-time codes.** An approved fill of an item that may have one (a
 *   1Password item: `op` is asked for its code when it is filled; DevHub's
 *   own entries hold none) leaves the code to be filled on the same tab and
 *   origin within `LOGIN_CODE_MS`, without asking again (`fill-login --otp`).
 *   The code is read from 1Password each time, never kept.
 * - **The log.** `<state>/credentials-audit.jsonl`, by the browser audit's
 *   rules (`main/browser/audit.ts`): who, where, which item and user id,
 *   and the outcome; never a value, nor a length beyond the one the Agent
 *   was told.
 *
 * Every refusal is a `CredentialRefused`, complete on its own in Japanese.
 */

import { SETTINGS_FILE_NAME } from "../../model/workspaceSettings.js";
import type { QuickPickRowWire } from "../../ipc/quickPick.js";
import { joined } from "../../model/japaneseSpacing.js";
import { ALL_A_SITE_LEFT, EVERY_SITE, siteCalled } from "../../model/site.js";
import type { BrowserTabId } from "../../model/browserTabId.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { ExecAsk, ExecOutcome } from "./exec.js";
import type { CredentialQuestionRef } from "../../model/condition.js";
import type { QuestionInput } from "../../model/questionInput.js";
import { failureText } from "../../model/failure.js";
import type {
	PersonQuestion,
	SecretQuestionCard,
	Questions,
	StandingQuestion,
} from "../questions/questions.js";
import {
	sourceOf,
	parseSecretRef,
	reservedRefProblem,
	SECRETS_PAGE,
	secretRef,
	type SecretRef,
	vaultOf,
} from "../../model/secretRef.js";
import type { AuditedAct, AuditHistory, AuditLog } from "../browser/audit.js";
import {
	matchLogins,
	type LoginBook,
	type LoginMatch,
	type LoginRecord,
} from "./logins.js";
import type { SecretResolver } from "./resolver.js";
import { USE_YOUR_OWN_SOCKET } from "./ssh/ownHosts.js";
import { SecretValue } from "./secretValue.js";
import type { OpLogin } from "./sources/op.js";
import {
	Refusal,
	RETRY_CHANGES_NOTHING,
	ASK_WHY_FIRST,
} from "../../model/refusal.js";
import { timeLength } from "../../model/amounts.js";
import { LOGIN_CODE_MS } from "../../model/browserVerbCards.js";
import { unreadReason } from "../failureReason.js";
import {
	machineName,
	machinePrefix,
	type MachineNames,
} from "../../model/machineName.js";
import { readableCommand } from "../../model/shellQuote.js";
import type { Login } from "../../model/login.js";
import { answeredInWindow, ASKED_FOR } from "../questions/questions.js";
import { listed } from "../../model/cutText.js";

const NOTHING_FILLED = "入力していません";

/** Where the master registers a login for `origin`, of the one `user` when only that one fits. */
export function howToRegisterLogin(origin: string, user?: string): string {
	const [who, named] =
		user === undefined
			? ["ID ", ""]
			: [`ユーザー ${user} `, `、ユーザー名に ${user}`];
	return `DevHub なら、${SECRETS_PAGE}でログインとして、サイト ${origin}、${who}とパスワードを登録する。1Password なら、sources に書いた保管庫のログイン項目の Web サイトに ${origin}${named} を入れる`;
}

/** Why a question about a secret is no longer waiting. */
export const WHY_NOT_WAITING =
	"頼んだコマンドが終わって取り下げられたか、すでに答えたのかもしれません";

const ASK_AGAIN = "もう一度頼んでください。";

/** The person's noes, each quoted in what the Agent is told of it. */
const DO_NOT_FILL = { label: "入力しない", english: "Don't Fill" };
const TYPE_IT_MYSELF = { label: "自分で入力する", english: "Type It Myself" };
const DO_NOT_RUN = { label: "実行しない", english: "Don't Run" };
const DO_NOT_SIGN = { label: "使わせない", english: "Don't Allow" };

/** What one approval is of: an item (or what is done with it) and where it is used. */
const approvalKey = (item: string, where: string): string =>
	`${item}\u0000${where}`;

/** The word of the question's row for row `index` of what is asked. */
const rowOf = (index: number): string => String(index + 1);

/** A fill refused: the message says what happened, why, and what to do next. */
export class CredentialRefused extends Refusal {
	/**
	 * Whether it is the person's own refusal of a question (its refusing
	 * row), as against a question withdrawn, a rule, or a failure.
	 */
	readonly declined: boolean;
	constructor(message: string, declined = false, shown?: string) {
		super(message, shown);
		this.name = "CredentialRefused";
		this.declined = declined;
	}
}

/** One login that matches a page. Nothing in it is secret. */
export interface LoginCandidate
	extends Pick<LoginMatch<unknown>, "origin" | "exact">,
		Pick<Login, "user" | "hints"> {
	/** `devhub://web`, `op://Private`. */
	readonly source: string;
	/** The item, as the log and the person name it: its reference, or a 1Password item's id. */
	readonly item: string;
	readonly title: string;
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

/** An Agent that asks for a credential, and the Workspace it asks from. */
export interface AskingAgent {
	readonly agentId: AgentId;
	readonly agentName: string;
	readonly workspaceId: WorkspaceId;
}

/** Who asks for a credential: an Agent, or a program that is not one's. */
export interface CredentialAsker extends Pick<AskingAgent, "agentName"> {
	/** Undefined: DevHub's own ssh, or a terminal that is no Agent's, which `agentName` names. */
	readonly agentId: AgentId | undefined;
	/** Where it asks from; undefined: DevHub's own ssh, or no Workspace of DevHub's. */
	readonly workspaceId: WorkspaceId | undefined;
}

/** What an Agent asks to have filled in, as the person and the Agent are told of it. */
export const ASKED_VALUES = {
	login: "ログイン情報",
	code: "ワンタイムパスワード",
	secret: "シークレット",
} as const;
type AskedValue = keyof typeof ASKED_VALUES;

/** One fill the person is asked to approve. */
export interface FillRequest extends AskingAgent {
	readonly tab: BrowserTabId;
	/** The page's origin. */
	readonly origin: string;
	/** A login, the one-time code of one, or a value of `[secrets] for_agents` into a field. */
	readonly kind: AskedValue;
	/** For a login: the user id the Agent named, if it did. */
	readonly user?: string;
	readonly candidates: readonly LoginCandidate[];
	/** For a secret: the field it goes into, as the snapshot names it. */
	readonly field?: string;
	/**
	 * What speaks against letting DevHub fill it here, a clause: the person is
	 * asked whatever was approved before, typing it themselves comes first,
	 * and this one answer is not remembered.
	 */
	readonly warning?: string;
	/** With `warning`: the site (or `EVERY_SITE`) whose data the person may clear instead, which ends what it warns of. */
	readonly clearing?: {
		readonly site: string;
		run(): Promise<void>;
	};
	/** The asking command went away: the question is withdrawn. */
	readonly gone?: AbortSignal;
}

/** How a fill was approved. */
export type ApprovedVia = "touch-id" | "dialog" | "remembered";

/** Whose a use of a secret is: approved so, or DevHub's own, which asks nobody. */
export type UsedVia = ApprovedVia | "devhub";

export interface ApprovedLogin {
	readonly chosen: LoginCandidate;
	readonly via: ApprovedVia;
}

/**
 * One question about a secret that waits for the person. Every word of it
 * is DevHub's; what is not (a server's prompt, an agent's name for a key)
 * is inside it in quotation marks, said to be the other's. Its rows are
 * the answers in order, the refusing one (`deny`) last, but for a question
 * with a warning.
 */
export type CredentialQuestion = StandingQuestion & {
	readonly card: SecretQuestionCard;
};

/** Touch ID, where the person is asked a second time. */
export interface Approver {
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
	readonly approver: Approver;
	readonly audit: AuditLog;
	/** Where its questions stand, with every other (`questions/questions.ts`). */
	readonly questions: Pick<Questions, "put" | "standing" | "answer">;
	readonly now?: () => number;
}

/** A variable, and the reference it is to be given, as it was asked. */
export interface AskedVariable {
	readonly name: string;
	readonly ref: string;
}

/**
 * One run of a program with secrets the person is asked to approve
 * (`devhub --tell secrets exec`, `exec.ts`): who asks, every reference, the
 * whole argv and where it runs.
 */
export interface ProgramRequest extends CredentialAsker {
	/** Each variable and the reference it is given. */
	readonly env: readonly { readonly name: string; readonly ref: SecretRef }[];
	/** The reference written to its stdin. */
	readonly stdin?: SecretRef;
	readonly argv: readonly string[];
	/** Its directory, on the machine it runs on. */
	readonly cwd: string;
	/** What that machine is called (`Runtime.names`). */
	readonly machine: MachineNames;
	/** The asking command went away: the question is withdrawn. */
	readonly gone?: AbortSignal;
}

/**
 * One signature for an ssh an Agent runs (`main/secrets/ssh/sshSecrets.ts`),
 * with a key DevHub holds or one the person's own ssh-agent holds: the key
 * stays where it is. What ssh asks its askpass (a password, a passphrase,
 * a host key) is asked there, in its own words (`Credentials.ask`).
 */
export interface SshRequest extends CredentialAsker {
	/** The key, as the person reads it. */
	readonly item: string;
	/** The host, as far as it is known: `build.example.com`, or a sentence that it is not. */
	readonly host: string;
	/**
	 * What an approval may be remembered for: the key's and the host's key's
	 * fingerprints, never the words above. Only for the login of a session
	 * bound to that host (`ssh/binding.ts`), asked by a process found to be
	 * the Agent's. Absent: this use alone, and nothing remembered covers it.
	 */
	readonly remembers?: { readonly key: string; readonly hostKey: string };
}

/** A row of an approval: as DevHub's window shows it, and as a terminal prints it. */
export type AskingRow = Required<Pick<QuickPickRowWire, "label" | "english">>;

/**
 * What the one approval (`Credentials.#ask`) puts to the person, whatever
 * is approved: a fill or a program. Its refusals are complete sentences
 * made of `nothing` (what was not done) and `purpose` (what the Agent says
 * in an escalation instead of retrying).
 */
export interface CredentialAsking extends CredentialAsker {
	/** Where `pane asks` says it is. */
	readonly about: (typeof ASKED_FOR)[keyof typeof ASKED_FOR];
	readonly title: string;
	/** What would be done, for `pane asks`. */
	readonly what: string;
	/** The question's sentence, before how it is approved. */
	readonly body: string;
	/** The rows to choose from, in order; the refusing row follows. */
	readonly rows: readonly AskingRow[];
	readonly deny: AskingRow;
	/**
	 * The body warns of saying yes: the refusing row comes first, and only
	 * DevHub's window, which shows the body, answers it.
	 */
	readonly warns?: true;
	/**
	 * Something else the person may choose, last of the rows: it is done, and
	 * the asker is refused with what `run` answers. It hands nothing over, so
	 * Touch ID is not asked.
	 */
	readonly instead?: AskingRow & { run(): Promise<string> };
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
	/**
	 * What the person types with the row at index `row`
	 * (`QuestionCard.input`). Typing it in DevHub's window is the
	 * person's own act: Touch ID is not asked after that row.
	 */
	readonly input?: Omit<QuestionInput, "row"> & { readonly row: number };
	/**
	 * Nothing here is approved by a button standing in for Touch ID (a
	 * host key read and accepted, something typed): Touch ID is not asked,
	 * and the question does not say how it is approved.
	 */
	readonly plain?: true;
	readonly gone?: AbortSignal;
}

/** A code approved with its login, fillable until `until`. */
interface OtpWindow extends Pick<FillRequest, "agentId" | "tab" | "origin"> {
	readonly chosen: LoginCandidate;
	/** The person approved the login knowing of a warning. */
	readonly warned: boolean;
	readonly until: number;
}

/** The log's word for what was approved, and how. */
export const approvedBy = (via: UsedVia): string => `承認: ${viaWords(via)}`;

/** How an approval was given, as the log and the answer say it; `devhub`: DevHub's own ssh, which asks nobody. */
export function viaWords(via: UsedVia): string {
	switch (via) {
		case "touch-id":
			return "Touch ID";
		case "dialog":
			return "ダイアログのボタン";
		case "remembered":
			return "DevHub を終えるまで覚えた承認";
		case "devhub":
			return "DevHub 自身の接続 (設定どおり、承認なし)";
	}
}

/** What a program is, where it runs and what it is given, as the question, the log and the answer name them. */
export function programWords(
	run: Pick<ExecAsk, "env" | "stdin" | "argv" | "cwd">,
	machine: MachineNames,
): Pick<ExecOutcome, "command" | "directory"> & { readonly given: string } {
	return {
		command: readableCommand(run.argv),
		directory: `${machinePrefix(machine)}${run.cwd}`,
		given: [
			...run.env.map((one) => `${one.name}=${one.ref}`),
			...(run.stdin === undefined ? [] : [`標準入力=${run.stdin}`]),
		].join("、"),
	};
}

/** A candidate as the person and the Agent read it: `alice@example.test (devhub://web、ヒント: admin)`. */
export function candidateWords(candidate: LoginCandidate): string {
	return `${candidate.user} (${candidate.source}${candidate.title === "" ? "" : `、${candidate.title}`}${candidate.hints.length === 0 ? "" : `、ヒント: ${candidate.hints.join(" / ")}`})`;
}

/** Whether `question` is the one `asked` names. */
export function isQuestion(
	question: CredentialQuestion,
	asked: CredentialQuestionRef,
): boolean {
	return (
		question.id === asked.question &&
		question.since === asked.since &&
		question.card.agentId === asked.agentId
	);
}

/** The rows that hand something over, by name, in order: the refusing one has none. */
function namesOf(question: CredentialQuestion): readonly string[] {
	return question.rows.flatMap((row) =>
		row.name === undefined ? [] : [row.name],
	);
}

/** What an Agent that ran ssh is to say when it asks again. */
export const SSH_PURPOSE = "何のためにどのホストへ ssh したいか";

export class Credentials {
	readonly #ports: CredentialsPorts;
	/** `agentId \0 item \0 origin`: approvals kept until DevHub quits. */
	/** Per Agent (undefined: a terminal), what each approval is of (`approvalKey`). */
	readonly #remembered = new Map<AgentId | undefined, Set<string>>();
	readonly #otp: OtpWindow[] = [];
	/**
	 * `op://<vault>` of `remember_until_quit`: its Login items, listed once.
	 * `forget` puts another in its place: a listing under way then is kept in
	 * the one that is gone.
	 */
	#opLists = new Map<string, readonly OpLogin[]>();

	constructor(ports: CredentialsPorts) {
		this.#ports = ports;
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
		const { records, unread: bookUnread } = this.#ports.book.look();
		const take = <T extends { readonly origins: readonly string[] }>(
			items: readonly T[],
			candidate: (match: LoginMatch<T>) => LoginCandidate,
		): void => {
			const found = matchLogins(items, pageUrl);
			candidates.push(...found.matches.map(candidate));
			for (const item of found.insecure)
				insecure.push(
					candidate({ item, origin: item.origins[0] ?? "", exact: false }),
				);
		};
		for (const source of sources) {
			const vault = vaultOf(source);
			if (vault !== undefined) {
				let items: readonly OpLogin[];
				try {
					items = await this.#opLogins(source, vault);
				} catch (failure: unknown) {
					unread.push(`${source}: ${failureText(failure)}`);
					continue;
				}
				const op = this.#ports.resolver.op;
				const candidate = ({
					item,
					origin,
					exact,
				}: LoginMatch<OpLogin>): LoginCandidate => ({
					source,
					item: item.id,
					title: item.title,
					user: item.user,
					hints: item.hints,
					origin,
					exact,
					// The vault as the source names it, so that `sourceOf` is the
					// source `remember_until_quit` lists.
					password: secretRef(`${source}/${item.id}/password`),
					otp: () => op.otp(vault, item.id),
				});
				take(items, candidate);
				continue;
			}
			if (bookUnread !== undefined) {
				unread.push(`${source}: ${bookUnread}`);
				continue;
			}
			const mine = records.filter(({ ref }) => sourceOf(ref) === source);
			const candidate = ({
				item: { ref, user, hints },
				origin,
				exact,
			}: LoginMatch<LoginRecord>): LoginCandidate => ({
				source,
				item: ref.uri,
				title: ref.name,
				user,
				hints,
				origin,
				exact,
				password: ref,
			});
			take(mine, candidate);
		}
		// Exact origins first, whichever source.
		candidates.sort((a, b) => Number(b.exact) - Number(a.exact));
		return { candidates, insecure, unread, sources };
	}

	/** A 1Password vault's Login items: kept until quit when it is listed there. */
	async #opLogins(source: string, vault: string): Promise<readonly OpLogin[]> {
		const lists = this.#opLists;
		const kept = lists.get(source);
		if (kept !== undefined) return kept;
		const items = await this.#ports.resolver.op.logins(vault);
		if (this.#ports.resolver.keeps(source)) lists.set(source, items);
		return items;
	}

	/** Why no login matches `origin`: what the Agent is told, complete. */
	noLogin(origin: string, list: LoginList): string {
		const sources = listed(list.sources);
		if (list.insecure.length > 0)
			return `${origin} は http のページで、合うログイン情報 (${list.insecure.map((one) => one.user).join(", ")}) は https のサイトのものなので、入力しません (暗号化されない通信にパスワードを流さないため)。https の URL を開き直してから (devhub --tell browser navigate https://…)、もう一度 fill-login してください。`;
		if (list.unread.length > 0)
			return `${origin} に合うログイン情報は、読めた出どころ ([credentials] sources: ${sources}) にはありませんでした。読めなかった出どころがあります:\n${list.unread.join("\n")}\nその理由のとおりにマスターに頼み、直ったらもう一度試してください。`;
		return `${origin} に合うログイン情報は、[credentials] sources (${sources}) のどれにもありませんでした。マスターに、このサイトのログイン情報を DevHub か 1Password に登録してもらうよう頼んでください (${howToRegisterLogin(origin)})。${RETRY_CHANGES_NOTHING}。`;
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

	/** `agentId`'s approval of `key` is remembered until DevHub quits. */
	#remember(agentId: AgentId | undefined, key: string): void {
		this.#remembered.set(
			agentId,
			(this.#remembered.get(agentId) ?? new Set<string>()).add(key),
		);
	}

	/**
	 * A reference an Agent named (`fill-secret`, `secrets exec`): one the
	 * person listed in `[secrets] for_agents`, or a refusal saying what was
	 * not done (`notDone`) and where the person lists it.
	 */
	agentRef(text: string, notDone: string): SecretRef {
		const parsed = parseSecretRef(text);
		if ("problem" in parsed) throw new CredentialRefused(parsed.problem);
		const reserved = reservedRefProblem(parsed);
		if (reserved !== undefined)
			throw new CredentialRefused(
				`${reserved}そのため${notDone}。${USE_YOUR_OWN_SOCKET}パスフレーズは聞かれません。`,
			);
		if (!this.#ports.forAgents().includes(parsed.uri))
			throw new CredentialRefused(
				`${parsed.uri} は [secrets] for_agents にないため、${notDone}。エージェントが使えるシークレットは、マスターがそこに書いた参照だけです。要るならマスターに「${SETTINGS_FILE_NAME} の [secrets] for_agents に ${parsed.uri} を加えてください」と頼んでください。${RETRY_CHANGES_NOTHING}。`,
			);
		return parsed;
	}

	/**
	 * The person's approval of one fill, or a `CredentialRefused` that says
	 * why not. A remembered approval (`remember_until_quit`) is used only
	 * when the item is already chosen: a choice among several is the
	 * person's each time.
	 */
	async approve(request: FillRequest): Promise<ApprovedLogin> {
		const offered =
			request.user === undefined
				? request.candidates
				: request.candidates.filter((one) => one.user === request.user);
		if (offered.length === 0)
			throw new CredentialRefused(
				`ユーザー ID ${JSON.stringify(request.user)} のログイン情報は ${request.origin} にありません。あるのは ${request.candidates.map((one) => JSON.stringify(one.user)).join("、")} です (devhub --tell browser logins でヒントと一緒に見られます)。そのどれかを --user に付けて、${ASK_AGAIN}`,
			);
		const only = offered.length === 1 ? offered[0] : undefined;
		const { warning, clearing } = request;
		const cleared = siteCalled(clearing?.site ?? "");
		const clearsData = joined(cleared, "のデータを消す");
		const signedOut = joined(
			clearing?.site === EVERY_SITE ? "どのサイト" : cleared,
			"へのサインインも切れます。",
		);
		if (
			only !== undefined &&
			warning === undefined &&
			this.#remembered
				.get(request.agentId)
				?.has(approvalKey(only.item, request.origin)) === true
		) {
			if (this.#ports.resolver.keeps(only.source))
				return { chosen: only, via: "remembered" };
			this.#remembered
				.get(request.agentId)
				?.delete(approvalKey(only.item, request.origin));
		}
		const value = ASKED_VALUES[request.kind];
		const what =
			request.kind === "secret"
				? `${value} ${offered[0]!.item}（欄: ${request.field ?? "?"}）`
				: offered.length === 1
					? `${value} ${candidateWords(offered[0]!)}`
					: `${value}（${String(offered.length)} 件から選ぶ）`;
		const named = (one: LoginCandidate): string =>
			({
				login: candidateWords(one),
				code: `${candidateWords(one)} の${value}`,
				secret: one.item,
			})[request.kind];
		const code =
			request.kind === "login" && offered.some((one) => one.otp !== undefined)
				? `1Password の項目にワンタイムパスワードがあれば、この承認でそのコードも入力します（ページにコードの欄があればいっしょに、なければ ${timeLength(LOGIN_CODE_MS)}以内に同じタブで頼まれたとき）。`
				: "";
		const { index, via } = await this.#ask({
			agentId: request.agentId,
			agentName: request.agentName,
			workspaceId: request.workspaceId,
			about: ASKED_FOR.browser,
			title: `${value}の入力`,
			what: `fill ${what} into ${request.origin}`,
			body: `${request.agentName} が ${request.origin} のページに${what}を入力しようとしています。エージェントには値は渡らず、DevHub が欄に入力します。${code}${warning === undefined ? "" : `\n${warning}。それがまだ残っていて、入れた値をエージェントが読めるおそれがあります。自分で入力するときも、新しいプライベートタブで開けば、残っているものは動きません。${clearing === undefined ? "" : `「${clearsData}」を選ぶと、${joined("このブラウザに", cleared, "が残したもの")}${ALL_A_SITE_LEFT}を消して、開いているページを読み込み直します。残っているものはなくなり、${signedOut}${clearing.site === EVERY_SITE ? "DevHub の記録も新しくなり、このことでは確かめなくなります。" : ""}`}\n`}`,
			rows: offered.map((one) => ({
				label: `${named(one)} を入力する`,
				english:
					request.kind === "secret"
						? `Fill ${one.item}`
						: `Fill ${request.kind === "code" ? "Code of " : ""}${one.user} (${one.source})`,
			})),
			...(warning === undefined
				? { deny: DO_NOT_FILL }
				: {
						deny: TYPE_IT_MYSELF,
						warns: true as const,
					}),
			...(clearing === undefined
				? {}
				: {
						instead: {
							label: clearsData,
							english: `Clear Data of ${clearing.site === EVERY_SITE ? "All Sites" : clearing.site}`,
							run: async () => {
								try {
									await clearing.run();
								} catch (error) {
									return `${warning}ため、マスターに確かめました。${joined("マスターは", clearsData)}ことを選びましたが、消し切れませんでした: ${failureText(error)} ${value}を入力していません。マスターにもそう知らせました。もう一度頼むと、マスターにまた確かめます。`;
								}
								return `${warning}ため、マスターに確かめました。マスターは、${joined("このブラウザの", cleared, "のデータ")}${ALL_A_SITE_LEFT}を消すことを選び、DevHub が消して、開いていたページを読み込み直しました。${joined(cleared, "へのサインイン")}は切れています。${value}はまだ入力していません。snapshot でページを確かめ、evaluate も CDP も使わずに、${ASK_AGAIN}`;
							},
						},
					}),
			choices: offered.map((one) => one.user || one.item),
			place: request.origin,
			touchReason: (chosen) =>
				`${request.agentName} が ${request.origin} に ${request.kind === "secret" ? offered[chosen]!.item : `${offered[chosen]!.user} の${value}`} を入力します`,
			denied:
				warning === undefined
					? `マスターが入力を承認しなかった (「${DO_NOT_FILL.label}」を選んだ) ため、${value}を入力していません。`
					: `${warning}ため、マスターに確かめました。マスターは、DevHub に入力させず、自分で入力することを選びました (「${TYPE_IT_MYSELF.label}」)。${value}を入力していません。マスターが入力し終えたと言うまで待ってください。`,
			nothing: NOTHING_FILLED,
			purpose: "何のためにどのサイトに入りたいか",
			...(request.gone === undefined ? {} : { gone: request.gone }),
		});
		const chosen = offered[index]!;
		if (warning === undefined && this.#ports.resolver.keeps(chosen.source))
			this.#remember(request.agentId, approvalKey(chosen.item, request.origin));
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
		const { command, directory, given } = programWords(
			{
				env: request.env.map((one) => ({ name: one.name, ref: one.ref.uri })),
				...(request.stdin === undefined ? {} : { stdin: request.stdin.uri }),
				argv: request.argv,
				cwd: request.cwd,
			},
			request.machine,
		);
		const key = approvalKey(
			`exec ${given}`,
			`${machineName(request.machine)} ${request.cwd} ${JSON.stringify(request.argv)}`,
		);
		// Only an Agent's approval is kept: a terminal that is no Agent has
		// no identity of its own to keep it for.
		const kept =
			request.agentId !== undefined &&
			refs.every((ref) => this.#ports.resolver.keeps(sourceOf(ref)));
		if (this.#remembered.get(request.agentId)?.has(key) === true) {
			if (kept) return "remembered";
			this.#remembered.get(request.agentId)?.delete(key);
		}
		const { via } = await this.#ask({
			agentId: request.agentId,
			agentName: request.agentName,
			workspaceId: request.workspaceId,
			about: ASKED_FOR.command,
			title: "シークレットを渡すコマンドの実行",
			what: `run ${command} in ${directory} with ${given}`,
			body: `${request.agentName} が、シークレット（${given}）を渡してコマンドを実行しようとしています。\nコマンド: ${command}\nフォルダ: ${directory}\n値はコマンドだけに渡り、エージェントには出力がマスクされて返ります。ただしコマンドは値を外へ送ったり書き換えて表示したりできるので、何をするコマンドか確かめてください。`,
			rows: [
				{
					label: "シークレットを渡して実行する",
					english: "Run With Secrets",
				},
			],
			deny: DO_NOT_RUN,
			choices: [request.argv[0] ?? ""],
			place: directory,
			touchReason: () =>
				`${request.agentName} が ${request.argv[0] ?? ""} に ${given} を渡して実行します`,
			denied: `マスターが実行を承認しなかった (「${DO_NOT_RUN.label}」を選んだ) ため、シークレットを渡さず、コマンドを実行していません。`,
			nothing: "実行していません",
			purpose: "何のためにそのコマンドをシークレット付きで実行したいか",
			...(request.gone === undefined ? {} : { gone: request.gone }),
		});
		if (kept) this.#remember(request.agentId, key);
		return via;
	}

	/**
	 * The person's approval of one use of a secret by an Agent's ssh (or a
	 * terminal's), or a `CredentialRefused` that says why not: the question
	 * names the Agent, the login or key, what is used and the host. A
	 * signature's is remembered until DevHub quits when the person chooses
	 * that row, which is offered only where it may be (`remembers`): for the
	 * same Agent, key and host's key. A password never is: it is handed to whatever program asked,
	 * which nothing proves is ssh, so each is asked.
	 */
	async approveSsh(request: SshRequest): Promise<ApprovedVia> {
		const key =
			request.agentId === undefined || request.remembers === undefined
				? undefined
				: approvalKey(
						`ssh signature ${request.remembers.key}`,
						request.remembers.hostKey,
					);
		if (
			key !== undefined &&
			this.#remembered.get(request.agentId)?.has(key) === true
		)
			return "remembered";
		const { index, via } = await this.#ask({
			agentId: request.agentId,
			agentName: request.agentName,
			workspaceId: request.workspaceId,
			about: ASKED_FOR.ssh,
			title: "SSH の鍵での署名",
			what: `use a signature of ${request.item} for ssh to ${request.host}`,
			body: `${request.agentName} の ssh が、${request.item} の鍵での署名を使おうとしています。\nホスト: ${request.host}\n鍵は DevHub かあなたの ssh-agent の中にあって署名だけをし、エージェントには鍵は渡りません。ssh はそのホストにログインし、エージェントはそこでコマンドを実行できます。`,
			rows: [
				{
					label: "今回だけ鍵での署名を使わせる",
					english: "Allow a Signature Once",
				},
				...(key !== undefined
					? [
							{
								label: `DevHub を終えるまで、${request.agentName} のこのホストへの接続にこの鍵を使わせる`,
								english:
									"Allow Until DevHub Quits, for This Agent, Key and Host",
							},
						]
					: []),
			],
			deny: DO_NOT_SIGN,
			choices: key !== undefined ? ["once", "remember"] : [request.item],
			place: request.host,
			touchReason: () =>
				`${request.agentName} の ssh が ${request.host} に ${request.item} の鍵での署名を使います`,
			denied: `マスターが承認しなかった (「${DO_NOT_SIGN.label}」を選んだ) ため、ssh に ${request.item} の鍵での署名を渡していません。`,
			nothing: "ssh に鍵での署名を渡していません",
			purpose: SSH_PURPOSE,
		});
		if (key !== undefined && index === 1) this.#remember(request.agentId, key);
		return via;
	}

	// ------------------------------------------------------------- questions

	/** The questions about a secret that wait for the person, oldest first. */
	questions(): readonly CredentialQuestion[] {
		return this.#ports.questions
			.standing()
			.filter((one): one is CredentialQuestion => one.card !== undefined);
	}

	/**
	 * The person's no to one question of an Agent's, given on the
	 * escalation that points at its card (`docs/orchestrator.md`, "A
	 * question about a secret"). `since` too, since questions are numbered
	 * afresh each run: false when that one does not stand.
	 */
	refuse(asked: CredentialQuestionRef): boolean {
		return this.questions().some(
			(one) =>
				isQuestion(one, asked) &&
				this.#ports.questions.answer(one.id, { word: "deny" }),
		);
	}

	/**
	 * A question of another part of DevHub about a secret, put as this
	 * one's are (`#ask`): ssh's, whose words are its own
	 * (`ssh/sshSecrets.ts`).
	 */
	ask(asking: CredentialAsking) {
		return this.#ask(asking);
	}

	/**
	 * The one approval: the question (`questions`), then Touch ID where
	 * there is one. The index of the row chosen and how, or a
	 * `CredentialRefused` that says why not.
	 */
	async #ask(asking: CredentialAsking): Promise<{
		readonly index: number;
		readonly via: ApprovedVia;
		/** What the person typed with the row, when it is the input's. */
		readonly typed?: {
			readonly value: SecretValue;
			readonly remember: boolean;
		};
	}> {
		const approver = this.#ports.approver;
		const touch = asking.plain !== true && approver.touchId();
		const answer = await this.#ports.questions.put((id) =>
			this.#question(id, asking, touch),
		).answer;
		const again = `${ASK_WHY_FIRST}必要ならエスカレーションで、${asking.purpose}を伝えてください。`;
		if (answer.kind === "unanswered")
			throw new CredentialRefused(
				`頼んだコマンドが終わったため、マスターへの頼みを取り下げました (マスターは答えていません)。${asking.nothing}。`,
			);
		if (answer.kind === "dismissed" || answer.word === "deny")
			throw new CredentialRefused(`${asking.denied}${again}`, true);
		if (answer.word === "instead" && asking.instead !== undefined)
			throw new CredentialRefused(await asking.instead.run());
		const index = asking.rows.findIndex((_, at) => rowOf(at) === answer.word);
		if (index === -1)
			throw new CredentialRefused(
				`マスターの答えがどの候補でもなかったため、${asking.nothing}。${ASK_AGAIN}`,
			);
		if (asking.input?.row === index) {
			if (answer.text === undefined || answer.text === "")
				throw new CredentialRefused(
					`マスターが何も入力しなかったため、${asking.nothing}。${ASK_AGAIN}`,
				);
			return {
				index,
				via: "dialog",
				typed: {
					value: new SecretValue(answer.text),
					remember: answer.remember === true,
				},
			};
		}
		if (touch) {
			const approved = await approver.promptTouchId(asking.touchReason(index));
			if (!approved)
				throw new CredentialRefused(
					`マスターが Touch ID で承認しなかったため${asking.nothing}。${again}`,
				);
		}
		return { index, via: touch ? "touch-id" : "dialog" };
	}

	#question(
		id: string,
		asking: CredentialAsking,
		touch: boolean,
	): PersonQuestion {
		// How a row that hands over something DevHub holds is approved; a
		// question with none such (`plain`) says nothing of it.
		const stored = asking.rows.some(
			(_row, index) => index !== asking.input?.row,
		);
		const how =
			asking.plain === true || !stored
				? ""
				: touch
					? "選ぶと Touch ID を求めます。"
					: "この環境には Touch ID がないため、このボタンが承認になります（Touch ID より弱い承認です）。";
		const several = asking.rows.length > 1;
		// What the person types, or reads and accepts (a host key), has no
		// Touch ID behind it: only DevHub's window answers it.
		// So does one that warns.
		const terminal =
			touch && asking.input === undefined && asking.warns !== true;
		const denying = { word: "deny", ...asking.deny, refuses: true as const };
		return {
			who: asking.agentName,
			act: undefined,
			...(asking.workspaceId === undefined
				? {}
				: { workspaceId: asking.workspaceId }),
			about: asking.about,
			what: asking.what,
			title: asking.title,
			question: `${asking.body}${how}${terminal ? `\nDevHub のターミナルからは devhub --tell secrets approve ${id}${several ? " --user <ID>" : ""} でも答えられます（そのあとも Touch ID を求めます）。` : ""}`,
			rows: [
				...(asking.warns === true ? [denying] : []),
				...asking.rows.map((row, index) => ({
					word: rowOf(index),
					name: asking.choices[index]!,
					...row,
				})),
				...(asking.instead === undefined
					? []
					: [
							{
								word: "instead",
								label: asking.instead.label,
								english: asking.instead.english,
							},
						]),
				...(asking.warns === true ? [] : [denying]),
			],
			cliRefusal: answeredInWindow(
				"シークレットについての質問",
				`のボタン${terminal ? `か、DevHub のターミナルの devhub --tell secrets approve ${id} (そのあと Touch ID を求めます) ` : ""}で`,
			),
			card: {
				agentId: asking.agentId,
				place: asking.place,
				touchId: terminal,
				...(asking.input === undefined
					? {}
					: {
							input: {
								row: rowOf(asking.input.row),
								label: asking.input.label,
								...(asking.input.remember === undefined
									? {}
									: { remember: asking.input.remember }),
							},
						}),
			},
			...(asking.gone === undefined ? {} : { gone: asking.gone }),
		};
	}

	/**
	 * `devhub --tell secrets approve <request> [--user <id>]`: the person's
	 * answer from a terminal, followed by Touch ID. Refused where there is
	 * no Touch ID: a terminal of this user could be an Agent's, approving
	 * itself.
	 */
	approveAtTerminal(id: string, user: string | undefined): string {
		const asked = this.questions().find((one) => one.id === id);
		if (asked === undefined)
			throw new Refusal(
				`待っている承認 ${id} はありません。待っているものは DevHub のウインドウに出ています (${WHY_NOT_WAITING})。`,
			);
		if (!this.#ports.approver.touchId())
			throw new Refusal(
				`${id} はターミナルからは承認できません: この環境には Touch ID がないため、ターミナルからの承認はエージェント自身のシェルからの承認と区別できないからです。DevHub のウインドウに出ている質問のボタンで答えてください。`,
			);
		if (!asked.card.touchId)
			throw new Refusal(
				`${id} はターミナルからは答えられません: DevHub のウインドウで読んで、入力するか選んで答える質問です。DevHub のウインドウに出ている質問に答えてください。`,
			);
		const choices = namesOf(asked);
		const index =
			user === undefined
				? choices.length === 1
					? 0
					: -1
				: choices.findIndex((one) => one === user);
		if (index < 0)
			throw new Refusal(
				user === undefined
					? `${id} には候補が ${String(choices.length)} 件あります: ${choices.join("、")}。--user <ID> で選んでください。`
					: `${id} の候補にユーザー ID ${JSON.stringify(user)} はありません。あるのは ${choices.join("、")} です。`,
			);
		this.#ports.questions.answer(id, { word: asked.rows[index]!.word });
		return `${id} を承認に回しました (${asked.who}、${asked.card.place}、${choices[index]!})。Touch ID で確かめてから進めます。`;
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
		return this.questions().map((one) => ({
			id: one.id,
			agent: one.who,
			where: one.card.place,
			what: one.what,
			choices: namesOf(one),
		}));
	}

	// ---------------------------------------------------------------- values

	/** The password (or secret) of an approved candidate, resolved now. */
	value(candidate: LoginCandidate, why: string): Promise<SecretValue> {
		return this.resolveRef(candidate.password, why, NOTHING_FILLED);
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
			const told = (why: string) => `${why} 何も${nothing}。`;
			throw new CredentialRefused(
				told(failureText(failure)),
				false,
				told(unreadReason(failure, ref.uri)),
			);
		}
	}

	/** After an approved login fill: its code is fillable for a while, unasked. */
	openOtp(opened: Omit<OtpWindow, "until">): void {
		if (opened.chosen.otp === undefined) return;
		this.#otp.push({ ...opened, until: this.#now() + LOGIN_CODE_MS });
	}

	/** The login whose code `fill-login --otp` fills now, or why none. */
	otpFor({
		agentId,
		tab,
		origin,
	}: Pick<OtpWindow, "agentId" | "tab" | "origin">): Pick<
		OtpWindow,
		"chosen" | "warned"
	> {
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
				`このタブ (${origin}) には、${timeLength(LOGIN_CODE_MS)}以内に承認されたワンタイムパスワードつきのログインがないため、コードを入力しませんでした。ワンタイムパスワードは、それを持つ項目 (1Password のログイン項目。DevHub の項目は ID・パスワード・ヒントだけで、コードを持たない) を fill-login したあと ${timeLength(LOGIN_CODE_MS)}以内に、同じタブとオリジンで入力できます。まず fill-login でログインしてください。`,
			);
		return open;
	}

	/** Every approval remembered (settings, store or an Agent's grant changed). */
	forget(agentId?: AgentId): void {
		if (agentId === undefined) {
			this.#remembered.clear();
			this.#otp.length = 0;
			this.#opLists = new Map();
			return;
		}
		this.#remembered.delete(agentId);
		for (let index = this.#otp.length - 1; index >= 0; index -= 1)
			if (this.#otp[index]!.agentId === agentId) this.#otp.splice(index, 1);
	}

	// ------------------------------------------------------------------- log

	record(entry: Omit<AuditedAct, "kept">): void {
		this.#ports.audit.record({ ...entry, kept: true });
	}

	/** The latest lines of the log, oldest first, every Agent's. */
	log(last?: number): AuditHistory {
		return this.#ports.audit.history(last);
	}
}
