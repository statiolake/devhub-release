/**
 * `secrets …`: DevHub's secret store, its logins, what an Agent asks to have
 * filled, and the programs run with a secret (`docs/secrets.md`).
 */

import { recordedTime } from "../../../../model/clockTime.js";
import { storeSecret } from "../../../secrets/secretStore.js";
import { SecretValue } from "../../../secrets/secretValue.js";
import type { AuditEntry } from "../../../browser/audit.js";
import { migrationWords } from "../../../secrets/migrate.js";
import {
	reservedRefProblem,
	secretRef,
	SECRETS_PAGE,
	sourceOf,
	type DevhubRef,
} from "../../../../model/secretRef.js";
import {
	addLogin,
	editLogin,
	matchLogins,
	removeLogin,
	type LoginRecord,
	unlistedSourceWords,
} from "../../../secrets/logins.js";
import { grantToggleName } from "../../../../model/commands.js";
import { execAnswer, execWithSecrets } from "../../../secrets/exec.js";
import type { TellCommand } from "../command.js";
import type { TellCall, VerbTable } from "../call.js";
import { NO_AGENT, noAgentName } from "../caller.js";
import type { TellAnswer, TellPorts } from "../ports.js";
import { Refusal } from "../../../../model/refusal.js";
import { THIS_MACHINE } from "../../../../model/machineId.js";

type Ports = Pick<TellPorts, "secrets" | "browser" | "machine">;

export function secretsVerbs(
	ports: Ports,
): VerbTable<
	| "secrets-set"
	| "secrets-list"
	| "secrets-delete"
	| "secrets-refs"
	| "secrets-migrate"
	| "secrets-logins-add"
	| "secrets-logins-edit"
	| "secrets-logins-remove"
	| "secrets-logins-list"
	| "secrets-approve"
	| "secrets-approve-waiting"
	| "secrets-log"
	| "secrets-exec"
	| "secrets-askpass"
> {
	return {
		"secrets-set": (command) => set(ports, command),
		"secrets-list": (command) => list(ports, command),
		"secrets-delete": (command) => remove(ports, command),
		"secrets-refs": () => references(ports),
		"secrets-migrate": () => migrate(ports),
		"secrets-logins-add": (command) => loginsAdd(ports, command),
		"secrets-logins-edit": (command) => loginsEdit(ports, command),
		"secrets-logins-remove": (command) => loginsRemove(ports, command),
		"secrets-logins-list": (command) => loginsList(ports, command),
		"secrets-approve-waiting": () => approvalsWaiting(ports),
		"secrets-approve": (command) => approve(ports, command),
		"secrets-log": () => log(ports),
		"secrets-exec": (command, call) => secretsExec(ports, call, command),
		"secrets-askpass": (command, call) => secretsAskpass(ports, call, command),
	};
}

/** A reference the command line checked (`command.ts`), as DevHub's store takes it. */
function stored(text: string): DevhubRef {
	const ref = secretRef(text);
	if (ref.scheme !== "devhub")
		throw new Refusal(`${text} は DevHub の保存先の参照ではありません。`);
	return ref;
}

/** What was piped in as a secret, a `SecretValue` from here on; none: nothing was. */
function piped(value: string | undefined): SecretValue | undefined {
	return value === undefined || value === ""
		? undefined
		: new SecretValue(value);
}

/*
 * The store: the person's, from a terminal. An Agent is refused before these
 * (`VerbCard.by`). No answer, message or datum carries a value.
 */

/** `secrets set`: the value piped in, kept at the reference. */
async function set(
	ports: Ports,
	command: Extract<TellCommand, { verb: "secrets-set" }>,
): Promise<TellAnswer> {
	const { store } = ports.secrets;
	const value = piped(command.value);
	if (value === undefined)
		throw new Refusal(
			`何もパイプで渡されていません: devhub --tell secrets set ${command.ref} < file のように渡してください`,
		);
	await storeSecret(
		store,
		ports.secrets.credentials.book,
		stored(command.ref),
		value,
	);
	ports.secrets.changed();
	return {
		message: `${command.ref} を ${store.label} に保存しました。`,
		data: { ref: command.ref, store: store.label },
	};
}

/** `secrets list`: the references that have a value. */
async function list(
	ports: Ports,
	command: Extract<TellCommand, { verb: "secrets-list" }>,
): Promise<TellAnswer> {
	const { store } = ports.secrets;
	const refs = (await store.list(command.namespace)).map((ref) => ref.uri);
	return {
		message:
			refs.length === 0
				? `${store.label} に${command.namespace === undefined ? "" : `名前空間 ${command.namespace} の`}シークレットはありません。`
				: refs.join("\n"),
		data: { store: store.label, refs },
	};
}

/** `secrets delete`. */
async function remove(
	ports: Ports,
	command: Extract<TellCommand, { verb: "secrets-delete" }>,
): Promise<TellAnswer> {
	const { store } = ports.secrets;
	const ref = stored(command.ref);
	if (reservedRefProblem(ref) !== undefined)
		throw new Refusal(
			`${ref.uri} は DevHub が覚えた SSH の鍵のパスフレーズです。何も消していません。${SECRETS_PAGE}で消してください (どの鍵のものかの記録も一緒に消えます)。`,
		);
	const deleted = await store.delete(ref);
	if (deleted) ports.secrets.changed();
	return {
		message: deleted
			? `${command.ref} を ${store.label} から消しました。`
			: `${store.label} に ${command.ref} はありません。`,
		data: { ref: command.ref, deleted },
	};
}

/** `secrets refs`: every reference the settings make, with where. */
function references(ports: Ports): TellAnswer {
	const refs = ports.secrets.references();
	return {
		message:
			refs.length === 0
				? "設定はシークレットの参照を 1 つも名指していません。"
				: refs
						.map(({ ref, paths }) => `${ref}  ${paths.join(", ")}`)
						.join("\n"),
		data: { refs },
	};
}

/** `secrets migrate`: the old forms moved to references. */
async function migrate(ports: Ports): Promise<TellAnswer> {
	const report = await ports.secrets.migrate();
	return { message: migrationWords(report), data: report };
}

/*
 * DevHub's own login entries: the record in `logins.json`, the password in the
 * store at its reference. The person's too, and no answer holds a password.
 */

/** A login as it is listed: everything of it but its password. */
function loginLine(record: LoginRecord): string {
	return [
		record.ref.uri,
		record.user,
		record.origins.join(", "),
		...record.hints.map((hint) => `「${hint}」`),
	].join("  ");
}

/** The same as data: its reference as it is written. */
function loginData(record: LoginRecord) {
	return { ...record, ref: record.ref.uri };
}

/** `secrets logins add`: the password piped in. */
async function loginsAdd(
	ports: Ports,
	command: Extract<TellCommand, { verb: "secrets-logins-add" }>,
): Promise<TellAnswer> {
	const { store } = ports.secrets;
	const { book } = ports.secrets.credentials;
	const value = piped(command.value);
	if (value === undefined)
		throw new Refusal(
			`パスワードがパイプで渡されていません: devhub --tell secrets logins add ${command.ref} --origin <オリジン> --user <ID> < password.txt のように渡してください。何も登録していません。`,
		);
	const ref = stored(command.ref);
	// An entry's password goes in over nothing: one that is there with no
	// record is another secret of the person's, or an entry's whose record is
	// gone, and which of them only the person knows.
	if (book.find(ref.uri) === undefined && (await store.has(ref)))
		throw new Refusal(
			`${ref.uri} には、ログイン情報としての記録がない値がもうあります。何も変えていません。別の名前で登録してください。その値が要らないなら、\`devhub --tell secrets delete ${ref.uri}\` で消してから、もう一度登録してください。`,
		);
	const added = await addLogin(
		book,
		store,
		{
			ref: command.ref,
			origins: command.origins,
			user: command.user,
			hints: command.hints,
		},
		value,
	);
	ports.secrets.changed();
	return {
		message: `${loginLine(added)} を登録しました (パスワードは ${store.label} に)。${loginSourceWords(ports, command.ref)}`,
		data: { login: loginData(added), store: store.label },
	};
}

/** Said after `logins add` when `[credentials] sources` does not read its namespace. */
function loginSourceWords(ports: Ports, text: string): string {
	const words = unlistedSourceWords(
		sourceOf(stored(text)),
		ports.secrets.credentials.sources(),
	);
	return words === "" ? "" : ` ${words}`;
}

/** `secrets logins edit`: what is given of it; its password with `--password`, piped in. */
async function loginsEdit(
	ports: Ports,
	command: Extract<TellCommand, { verb: "secrets-logins-edit" }>,
): Promise<TellAnswer> {
	const { store, credentials } = ports.secrets;
	const { book } = credentials;
	const password = command.password ? piped(command.value) : undefined;
	if (command.password && password === undefined)
		throw new Refusal(
			`新しいパスワードがパイプで渡されていません: devhub --tell secrets logins edit ${command.ref} --password < password.txt のように渡してください。何も変えていません。`,
		);
	const edited = await editLogin(
		book,
		store,
		stored(command.ref),
		{
			...(command.origins === undefined ? {} : { origins: command.origins }),
			...(command.user === undefined ? {} : { user: command.user }),
			...(command.hints === undefined ? {} : { hints: command.hints }),
		},
		password,
	);
	if (command.password) ports.secrets.changed();
	// An approval remembered for what it was is not one for what it is.
	credentials.forget();
	return {
		message: `${loginLine(edited)} に変えました${command.password ? ` (パスワードも)` : ""}。`,
		data: { login: loginData(edited), password: command.password },
	};
}

/** `secrets logins remove`: the record and its password. */
async function loginsRemove(
	ports: Ports,
	command: Extract<TellCommand, { verb: "secrets-logins-remove" }>,
): Promise<TellAnswer> {
	const { store, credentials } = ports.secrets;
	const { book } = credentials;
	const ref = stored(command.ref);
	const { removed, deleted } = await removeLogin(book, store, ref);
	credentials.forget();
	if (deleted) ports.secrets.changed();
	return {
		message:
			removed || deleted
				? `${command.ref} のログイン情報を消しました${deleted ? ` (パスワードも ${store.label} から)` : ""}。`
				: `${command.ref} のログイン情報はありません。`,
		data: { ref: command.ref, removed, deleted },
	};
}

/** `secrets logins list`: all, or those that match a page's origin. */
function loginsList(
	ports: Ports,
	command: Extract<TellCommand, { verb: "secrets-logins-list" }>,
): TellAnswer {
	const { book } = ports.secrets.credentials;
	const all = book.list();
	const shown =
		command.origin === undefined
			? all
			: matchLogins(all, command.origin).matches.map((match) => match.item);
	return {
		message:
			shown.length === 0
				? command.origin === undefined
					? "DevHub に登録したログイン情報はありません。"
					: `${command.origin} に合うログイン情報は DevHub にありません。`
				: shown.map(loginLine).join("\n"),
		data: { logins: shown.map(loginData) },
	};
}

/** `secrets approve`: what waits for the person's word. */
function approvalsWaiting(ports: Ports): TellAnswer {
	const waiting = ports.secrets.credentials.pending();
	return {
		message:
			waiting.length === 0
				? "承認を待っているものはありません。"
				: waiting
						.map(
							(one) =>
								`${one.id}  ${one.agent}  ${one.where}  ${one.what}  ${one.choices.join("、")}`,
						)
						.join("\n"),
		data: { pending: waiting },
	};
}

/** `secrets approve Q`: one of them approved. */
function approve(
	ports: Ports,
	command: Extract<TellCommand, { verb: "secrets-approve" }>,
): TellAnswer {
	const message = ports.secrets.credentials.approveAtTerminal(
		command.request,
		command.user,
	);
	return { message, data: { request: command.request } };
}

/** Who a line of the log is of. */
function callerWords(by: AuditEntry["by"]): string {
	switch (by.kind) {
		case "agent":
		case "said":
			return by.agentId;
		case "terminal":
			return `（${NO_AGENT}）`;
		case "devhub":
			return "（DevHub の SSH ワークスペース）";
	}
}

/** `secrets log`: the fills and the runs with a secret, so far. */
function log(ports: Ports): TellAnswer {
	const { entries, unread } = ports.secrets.credentials.log();
	const said =
		entries.length === 0
			? "ログイン情報の入力も、シークレットを渡したコマンドの実行も、まだ 1 度もありません。"
			: entries
					.map((entry) =>
						[
							recordedTime(entry.at),
							callerWords(entry.by),
							entry.action,
							entry.url,
							entry.target,
							entry.outcome,
							entry.detail,
						]
							.filter((part) => part !== undefined && part !== "")
							.join("  "),
					)
					.join("\n");
	return {
		message: unread === undefined ? said : `${said}\n${unread}`,
		data: { entries, ...(unread === undefined ? {} : { unread }) },
	};
}

/**
 * `secrets exec`: a program run with secrets of `[secrets] for_agents`
 * (`main/secrets/exec.ts`), on the caller's machine, in its directory.
 * An Agent's needs `secrets_for_programs`; every run, whoever asks, is
 * approved by the person. A program that ends other than with 0 is an
 * error carrying the same output, so the `devhub` that asked fails too.
 */
async function secretsExec(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "secrets-exec" }>,
): Promise<TellAnswer> {
	const caller = call.caller;
	const agent =
		caller?.agentId === undefined
			? undefined
			: call.callerAgent(["secrets", "exec"]);
	const workspaceId =
		agent === undefined ? caller?.workspaceId : call.workspaceOf(agent).id;
	const outcome = await execWithSecrets(
		{
			credentials: ports.secrets.credentials,
			grants: (agentId) => ports.browser.grants(agentId),
			toggle: grantToggleName,
			runtime: ports.machine(caller?.machine ?? THIS_MACHINE),
		},
		{
			agentId: agent?.id,
			agentName: agent?.name ?? noAgentName(caller),
			workspaceId,
			env: command.env,
			...(command.stdin === undefined ? {} : { stdin: command.stdin }),
			argv: command.argv,
			cwd: command.cwd ?? "/",
			...(caller?.gone === undefined ? {} : { gone: caller.gone }),
		},
	);
	const answer = execAnswer(outcome);
	if (outcome.code !== 0) throw new Refusal(answer.message);
	return answer;
}

/**
 * `secrets askpass`: ssh's question answered (`main/secrets/ssh/`), the
 * value alone as the answer's message, for the askpass program to print
 * to ssh. DevHub's own ssh is known by its process, and an Agent by its
 * process or its origin (`whoConnected.ts`); anything else is a terminal that is not an Agent,
 * approved every time.
 */
async function secretsAskpass(
	ports: Ports,
	call: TellCall,
	command: Extract<TellCommand, { verb: "secrets-askpass" }>,
): Promise<TellAnswer> {
	const caller = call.caller;
	const agent =
		caller?.agentId === undefined
			? undefined
			: call.callerAgent(["secrets", "askpass"]);
	const value = await ports.secrets.ssh.askpass(
		command.prompt,
		caller?.ownSsh !== undefined
			? { kind: "devhub", host: caller.ownSsh }
			: agent !== undefined
				? {
						kind: "agent",
						agentId: agent.id,
						agentName: agent.name,
						workspaceId: call.workspaceOf(agent).id,
					}
				: {
						kind: "terminal",
						name: noAgentName(caller),
						workspaceId: caller?.workspaceId,
					},
		caller?.gone,
	);
	return { message: value, data: {} };
}
