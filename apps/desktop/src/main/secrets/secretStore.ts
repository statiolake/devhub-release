/**
 * DevHub's own store of secrets (`docs/secrets.md`), addressed by reference:
 * `devhub://<namespace>/<name>` (`model/secretRef.ts`). The person puts a
 * value in on the Settings page (`secretDesk.ts`) or with the `devhub`
 * command (`devhub --tell secrets set <reference>`, reading it from what is
 * piped in), an extension in the slot it was given (`secrets.set`), all
 * through `storeSecret`, and a setting of the type "secret reference" names
 * it.
 *
 * - **macOS**: the login Keychain, one generic password per secret, service
 *   the reference itself (`devhub://work/anthropic-api-key`), account
 *   `devhub`. It is written through `security -i`, the command on its stdin
 *   with the value hex-encoded (`-X`), so the value is never in an argv;
 *   read with `find-generic-password -g`, which says of what it prints
 *   whether it is the text or its bytes; probed with the same command
 *   without `-g` (the item's attributes only: no prompt and no value). Only
 *   its exit code for "no such item" is that; every other is refused, saying
 *   why (`keychainStatus.ts`).
 * - **Elsewhere** (Linux): `<state>/secrets/<namespace>/<name>`, each
 *   directory 0700 and each file written as every file of DevHub's own is:
 *   0600, at once, whole (`storage/jsonFile.ts`). A file whose mode lets
 *   anyone else read it is refused (`secretFile.ts`), and one that is refused
 *   is not written over either: the person repairs it or removes it.
 *
 * Every read is main's, for the resolver (`resolver.ts`), which hands the
 * value on as a `SecretValue`. No value is printed, logged or sent to a page.
 *
 * A store may still hold items that no reference names — Keychain items
 * `devhub.<name>`, files `<state>/secrets/<name>` — until `devhub --tell
 * secrets migrate` (`migrate.ts`) moves each to `devhub://local/<name>`. They
 * are the stores' own (`StoreToMove`): whoever reads a reference learns only
 * that nothing is there, and why (`whyAbsent`).
 */

import { PROMPT_WAIT_MS } from "./promptWait.js";
import { ranAsText } from "../runtime/runtime.js";
import { meansAbsent } from "../../model/meansAbsent.js";
import { byCodeUnit } from "../../model/nameOrder.js";
import { isTaken } from "../whereReally.js";
import { FILE_LEFT_ALONE } from "./secretRecords.js";
import { withoutStop } from "../../model/cutText.js";
import { programEnded } from "../../model/endedWords.js";
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { failureText } from "../../model/failure.js";
import { ProgramFailure, runToEnd } from "../terminal/programRun.js";

import { MIN_MASKED } from "../../model/redactions.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import {
	DEFAULT_NAMESPACE,
	devhubRef,
	isSecretName,
	MIGRATE_SECRETS,
	parseSecretRef,
	reservedRefProblem,
	SECRET_NAME_WORDS,
	SECRETS_PAGE,
	type DevhubRef,
} from "../../model/secretRef.js";
import {
	PRIVATE_FILE,
	PRIVATE_FOLDER,
	writeFileAtomic,
	PRIVATE_FOLDER_MODE,
} from "../../model/atomicFile.js";
import {
	isNotThere,
	valueIn,
	whyRefused,
	type SecurityEnd,
} from "./keychainStatus.js";
import { modeSaid, readSecretFile, SECRET_FILE_BYTES } from "./secretFile.js";
import type { LoginBook } from "./logins.js";
import type { SecretValue } from "./secretValue.js";
import { STATE_FOLDERS } from "../storage/recordFiles.js";

const VALUE_LEFT_ALONE = "今ある値には手を付けていません。";

/** The items no reference names, for `secrets migrate` to read and remove. */
export interface LegacySecrets {
	/** The old names held, sorted; never a value. */
	list(): Promise<readonly string[]>;
	/**
	 * Whether the old item `name` is still there, asked without its value (no
	 * prompt).
	 */
	has(name: string): Promise<boolean>;
	get(name: string): Promise<string | undefined>;
	delete(name: string): Promise<boolean>;
}

/**
 * Store a value given for `ref`: the one way one goes in (`secrets set`, the
 * Settings page, an extension's `secrets.set`). A reference that is nobody's
 * to fill is refused (`reservedRefProblem`), and so is a value too short to
 * be masked in what an Agent reads (`handedOut.ts`), which is a paste
 * cut off or one that would be read as it is. A login's password is taken as
 * it is: its length is its site's or host's. An empty value is the caller's
 * to refuse (each says where it read nothing from).
 */
export async function storeSecret(
	store: Pick<SecretStore, "set">,
	logins: Pick<LoginBook, "look"> | undefined,
	ref: DevhubRef,
	value: SecretValue,
): Promise<void> {
	const reserved = reservedRefProblem(ref);
	if (reserved !== undefined) throw new Refusal(reserved);
	// The resolver reads it trimmed.
	if (value.reveal("store").trim().length < MIN_MASKED) {
		const seen = logins?.look();
		if (seen?.records.some((one) => one.ref.uri === ref.uri) !== true)
			throw new Refusal(
				`値が ${String(MIN_MASKED)} 文字より短いので、保存していません。この短さでは、エージェントが見る出力に出たときに伏せ字にできません。値が途中で切れていないか確かめてください。${seen?.unread === undefined ? "" : `ログインのパスワードなら短くても保存できますが、そうなのかを今は確かめられません。${seen.unread}`}`,
			);
	}
	await putSecret(store, ref, value);
}

/**
 * `value` into the store at `ref`: where every value typed, piped in or
 * imported becomes the text a store writes. The store itself takes and gives
 * text, as the Keychain and a file have it.
 */
export async function putSecret(
	store: Pick<SecretStore, "set">,
	ref: DevhubRef,
	value: SecretValue,
): Promise<void> {
	await store.set(ref, value.reveal("store"));
}

/** Which store it is: the macOS Keychain, or files of DevHub's own. */
export type StoreLabel = "Keychain" | "file";

export interface SecretStore {
	/** Which one, as messages name it. */
	readonly label: StoreLabel;
	/** Put `value` there, in place of the one that is: refused over one that cannot be read. */
	set(ref: DevhubRef, value: string): Promise<void>;
	/**
	 * The value; none: nothing is there. Refused, saying what to do, for one
	 * that is there and cannot be read, or that may be: a locked Keychain is
	 * never "none".
	 */
	get(ref: DevhubRef): Promise<string | undefined>;
	/** Whether a value is there, asked with no prompt; refused as `get` is. */
	has(ref: DevhubRef): Promise<boolean>;
	/** Whether there was one to delete, one that cannot be read included. */
	delete(ref: DevhubRef): Promise<boolean>;
	/** The references held, of `namespace` or of all, sorted; never a value. */
	list(namespace?: string): Promise<readonly DevhubRef[]>;
	/**
	 * What the store knows of why nothing is at `ref`, whole, with what to do;
	 * none: nobody has registered a value. Asked with no prompt, and refused as
	 * `get` is.
	 */
	whyAbsent(ref: DevhubRef): Promise<Reason | undefined>;
}

/** A store with what `secrets migrate` moves in it. */
export interface StoreToMove extends SecretStore {
	readonly legacy: LegacySecrets;
}

/** What a person need not fear of the migration. */
const SAFE_TO_RUN = "値は表示されず、何度実行しても同じです";

/** What a secret's file that DevHub refuses to read has to be. */
const OWN_FILE = `このファイルを自分だけが読み書きできる（${modeSaid(PRIVATE_FILE)}）ふつうのファイル`;

/**
 * Why a `devhub://local/<name>` has no value while the store before
 * references still holds `<name>`: it has not been moved yet.
 */
function notMoved(ref: DevhubRef, label: StoreLabel): Reason {
	const why = `${ref.uri} はまだ DevHub の保存先 (${label}) に移されていないため、使えませんでした。参照より前の項目 ${LEGACY_PREFIX}${ref.name} が残っています。`;
	return {
		message: `${why}マスターに、DevHub のコマンドラインの「${MIGRATE_SECRETS}」を実行してもらってください (ターミナルからなら \`devhub --tell secrets migrate\`。${SAFE_TO_RUN})。実行したあと、もう一度試してください。`,
		shown: `${why}DevHub のコマンドラインの「${MIGRATE_SECRETS}」を実行したあと、もう一度試してください（${SAFE_TO_RUN}）。`,
	};
}

/** `whyAbsent` of a store: the old item of the reference's name is still there. */
async function whyAbsentFrom(
	store: StoreToMove,
	ref: DevhubRef,
): Promise<Reason | undefined> {
	return ref.namespace === DEFAULT_NAMESPACE &&
		(await store.legacy.has(ref.name))
		? notMoved(ref, store.label)
		: undefined;
}

/** A value no store keeps: over what DevHub reads a secret from (`SECRET_FILE_BYTES`). */
function checkValue(ref: DevhubRef, value: string): void {
	const bytes = Buffer.byteLength(value, "utf8");
	if (bytes > SECRET_FILE_BYTES)
		throw new Refusal(
			`${ref.uri} の値は ${String(bytes)} バイトで、DevHub がシークレットとして保存する上限 ${String(SECRET_FILE_BYTES)} バイトを超えているため、保存しませんでした。`,
		);
	if (value === "")
		throw new Refusal(
			`${ref.uri} の値が空のため、保存しませんでした。値は標準入力から渡してください。`,
		);
}

function checkLegacyName(name: string): void {
	if (!isSecretName(name))
		throw new Refusal(
			`${JSON.stringify(name)} は以前のシークレットの名前ではありません（${SECRET_NAME_WORDS}）`,
		);
}

function sorted(refs: Iterable<DevhubRef>): DevhubRef[] {
	return [...refs].sort((a, b) => byCodeUnit(a.uri, b.uri));
}

// ---------------------------------------------------------------------------
// The file store.

/** The value in the file at `path`; `repair`: what to do about one that is there and cannot be read. */
async function readText(
	path: string,
	repair: string,
): Promise<string | undefined> {
	const read = await readSecretFile(path);
	if (read.kind === "absent") return undefined;
	if (read.kind === "refused")
		throw new Refusal(
			`${read.reason}。${FILE_LEFT_ALONE}中の値は、直すまで使えません。${repair}`,
		);
	return read.text === "" ? undefined : read.text;
}

/** Whether there was a file at `path` to remove. */
function removeFile(path: string): boolean {
	try {
		unlinkSync(path);
		return true;
	} catch (error: unknown) {
		if (meansAbsent(error)) return false;
		throw new Refusal(
			`${path} を消せませんでした（${failureText(error)}）。値は残っています。そのフォルダに書き込めるかを確かめてから、もう一度試してください。`,
		);
	}
}

export class FileSecretStore implements StoreToMove {
	readonly label = "file";
	constructor(readonly directory: string) {}

	#path(ref: DevhubRef): string {
		return join(this.directory, ref.namespace, ref.name);
	}

	#ensureDirectory(path: string): void {
		try {
			mkdirSync(path, { recursive: true, mode: PRIVATE_FOLDER });
		} catch (error: unknown) {
			// Something else is there: said below.
			if (!isTaken(path)) throw error;
		}
		if (!lstatSync(path).isDirectory())
			throw new Refusal(
				`${path} がフォルダではないため、DevHub はそこにシークレットを保存できません。以前の形の項目なら \`devhub --tell secrets migrate\` で移してください。`,
			);
		chmodSync(path, PRIVATE_FOLDER);
	}

	async set(ref: DevhubRef, value: string): Promise<void> {
		checkValue(ref, value);
		this.#ensureDirectory(this.directory);
		this.#ensureDirectory(join(this.directory, ref.namespace));
		// A file that is there and is refused is not written over.
		await this.get(ref);
		writeFileAtomic(this.#path(ref), value);
	}

	get(ref: DevhubRef): Promise<string | undefined> {
		return readText(
			this.#path(ref),
			`使うには、${OWN_FILE}に直すか、${SECRETS_PAGE}で ${ref.uri} を削除してから登録し直してください。`,
		);
	}

	async has(ref: DevhubRef): Promise<boolean> {
		return (await this.get(ref)) !== undefined;
	}

	delete(ref: DevhubRef): Promise<boolean> {
		return Promise.resolve().then(() => removeFile(this.#path(ref)));
	}

	list(namespace?: string): Promise<readonly DevhubRef[]> {
		return Promise.resolve().then(() => this.#list(namespace));
	}

	#list(namespace: string | undefined): readonly DevhubRef[] {
		const namespaces =
			namespace === undefined
				? this.#entries(this.directory, "directory")
				: [namespace];
		const refs: DevhubRef[] = [];
		for (const each of namespaces) {
			if (!isSecretName(each)) continue;
			for (const name of this.#entries(join(this.directory, each), "file"))
				if (isSecretName(name)) refs.push(devhubRef(each, name));
		}
		return sorted(refs);
	}

	/**
	 * The names in `directory` of what is a `kind` there; none: it is not
	 * there. A symlink where a file would be is one: reading it says it is
	 * refused.
	 */
	#entries(directory: string, kind: "file" | "directory"): string[] {
		try {
			return readdirSync(directory, { withFileTypes: true })
				.filter((entry) =>
					kind === "file"
						? entry.isFile() || entry.isSymbolicLink()
						: entry.isDirectory(),
				)
				.map((entry) => entry.name);
		} catch (error: unknown) {
			if (meansAbsent(error)) return [];
			throw new Refusal(
				`DevHub がシークレットを保存しているフォルダ ${directory} を読めませんでした（${failureText(error)}）。中のものには手を付けていません。このフォルダを、自分だけが読み書きできる（${PRIVATE_FOLDER_MODE}）ように直してから、もう一度試してください。`,
			);
		}
	}

	whyAbsent(ref: DevhubRef): Promise<Reason | undefined> {
		return whyAbsentFrom(this, ref);
	}

	readonly legacy: LegacySecrets = {
		list: () =>
			Promise.resolve().then(() =>
				this.#entries(this.directory, "file").filter(isSecretName).sort(),
			),
		has: async (name) => {
			checkLegacyName(name);
			return Promise.resolve(this.#isLegacy(name));
		},
		get: async (name) => {
			checkLegacyName(name);
			return readText(
				join(this.directory, name),
				`移すには、${OWN_FILE}に直してから、もう一度実行してください。`,
			);
		},
		delete: async (name) => {
			checkLegacyName(name);
			return Promise.resolve(
				this.#isLegacy(name) && removeFile(join(this.directory, name)),
			);
		},
	};

	/** Whether `name` is an item of before references: a file where a namespace would be a directory. */
	#isLegacy(name: string): boolean {
		return this.#entries(this.directory, "file").includes(name);
	}
}

// ---------------------------------------------------------------------------
// The Keychain store.

/** What the Keychain store runs: `security`, with an optional stdin. */
export type SecurityRunner = (
	args: readonly string[],
	stdin?: string,
) => Promise<SecurityEnd & { readonly stdout: string }>;

export const SECURITY = "/usr/bin/security";
const ACCOUNT = "devhub";
/** The service of an item of the store before references. */
export const LEGACY_PREFIX = "devhub.";

/**
 * The longest line, its end not counted, that `security -i` reads as one
 * command (`MAX_LINE_LEN` in its `security.c`, and `readline.c`).
 */
const COMMAND_BYTES = 4094;

export const runSecurity: SecurityRunner = (args, stdin) =>
	runProgram(SECURITY, args, stdin);

/**
 * `program` run as `runSecurity` runs `security` (its tests run others). A
 * run that did not happen as asked (it could not start, was stopped, or
 * stopped reading its stdin) has a non-zero code and says why (`failure`),
 * never what was on its stdin.
 */
export async function runProgram(
	program: string,
	args: readonly string[],
	stdin?: string,
): ReturnType<SecurityRunner> {
	try {
		const { code, signal, stdout, stderr } = ranAsText(
			await runToEnd({
				file: program,
				args,
				...(stdin === undefined ? {} : { stdin }),
				timeoutMs: PROMPT_WAIT_MS,
			}),
		);
		return {
			code: code ?? 1,
			stdout,
			stderr,
			...(code === null
				? {
						failure: programEnded(program, { code, signal }),
					}
				: {}),
		};
	} catch (failure: unknown) {
		if (!(failure instanceof ProgramFailure)) throw failure;
		return {
			code: 1,
			stdout: "",
			stderr: "",
			failure: withoutStop(failure.shown),
		};
	}
}

/** What the person does about a Keychain that did not do it. */
const UNLOCK =
	"キーチェーンがロックされていないか確かめ、macOS が確認を出したら許可してから、もう一度試してください。";

export class KeychainSecretStore implements StoreToMove {
	readonly label = "Keychain";
	constructor(private readonly run: SecurityRunner = runSecurity) {}

	async #add(service: string, value: string): Promise<void> {
		const command = `add-generic-password -U -s ${service} -a ${ACCOUNT} -X `;
		const hex = Buffer.from(value, "utf8").toString("hex");
		// Of a longer line `security` takes the beginning as the command, and
		// stores a value cut off there.
		const most = Math.floor((COMMAND_BYTES - command.length) / 2);
		if (hex.length > most * 2)
			throw new Refusal(
				`${service} の値は ${String(hex.length / 2)} バイトで、DevHub がキーチェーンに渡せる上限 ${String(most)} バイトを超えているため、保存しませんでした。${VALUE_LEFT_ALONE}`,
			);
		// `security -i` reads its command from stdin: the value is in no argv.
		const end = await this.run(["-i"], `${command}${hex}\n`);
		if (end.code !== 0)
			throw new Refusal(
				`キーチェーンに ${service} を保存できませんでした（${whyRefused(end)}）。${UNLOCK}`,
			);
	}

	/**
	 * How `find-generic-password` ended for the item at `service`; none: there
	 * is no such item. With `-g` it printed its value too (`valueIn`); without,
	 * its attributes only, which macOS asks nothing for.
	 */
	async #find(
		service: string,
		...value: "-g"[]
	): Promise<SecurityEnd | undefined> {
		const end = await this.run([
			"find-generic-password",
			"-s",
			service,
			"-a",
			ACCOUNT,
			...value,
		]);
		if (end.code === 0) return end;
		if (isNotThere(end)) return undefined;
		throw new Refusal(
			`キーチェーンから ${service} を読めませんでした（${whyRefused(end)}）。登録されていないとは限りません。${UNLOCK}`,
		);
	}

	async #get(service: string): Promise<string | undefined> {
		const end = await this.#find(service, "-g");
		if (end === undefined) return undefined;
		const read = valueIn(end.stderr);
		if ("problem" in read)
			throw new Refusal(
				`キーチェーンにある ${service} の値を読めませんでした（${read.problem}）。${VALUE_LEFT_ALONE}macOS の「キーチェーンアクセス」で中身を確かめ、要らなければ ${SECRETS_PAGE}で削除してから登録し直してください。`,
			);
		return read.value === "" ? undefined : read.value;
	}

	async #has(service: string): Promise<boolean> {
		return (await this.#find(service)) !== undefined;
	}

	async #delete(service: string): Promise<boolean> {
		const end = await this.run([
			"delete-generic-password",
			"-s",
			service,
			"-a",
			ACCOUNT,
		]);
		if (end.code === 0) return true;
		if (isNotThere(end)) return false;
		throw new Refusal(
			`キーチェーンから ${service} を消せませんでした（${whyRefused(end)}）。${UNLOCK}`,
		);
	}

	/** The services of the Keychain's items, by `dump-keychain`'s attributes (without `-d`, never a value). */
	async #services(): Promise<string[]> {
		const end = await this.run(["dump-keychain"]);
		if (end.code !== 0)
			throw new Refusal(
				`キーチェーンに何があるかを読めませんでした（${whyRefused(end)}）。${UNLOCK}`,
			);
		return [...end.stdout.matchAll(/"svce"<blob>="([^"]+)"/gu)].map(
			(match) => match[1]!,
		);
	}

	async set(ref: DevhubRef, value: string): Promise<void> {
		checkValue(ref, value);
		await this.#add(ref.uri, value);
	}

	get(ref: DevhubRef): Promise<string | undefined> {
		return this.#get(ref.uri);
	}

	has(ref: DevhubRef): Promise<boolean> {
		return this.#has(ref.uri);
	}

	delete(ref: DevhubRef): Promise<boolean> {
		return this.#delete(ref.uri);
	}

	async list(namespace?: string): Promise<readonly DevhubRef[]> {
		const refs = new Map<string, DevhubRef>();
		for (const service of await this.#services()) {
			const parsed = parseSecretRef(service);
			if ("problem" in parsed || parsed.scheme !== "devhub") continue;
			if (namespace === undefined || parsed.namespace === namespace)
				refs.set(parsed.uri, parsed);
		}
		return sorted(refs.values());
	}

	whyAbsent(ref: DevhubRef): Promise<Reason | undefined> {
		return whyAbsentFrom(this, ref);
	}

	readonly legacy: LegacySecrets = {
		list: async () => {
			const names = new Set<string>();
			for (const service of await this.#services())
				if (service.startsWith(LEGACY_PREFIX)) {
					const name = service.slice(LEGACY_PREFIX.length);
					if (isSecretName(name)) names.add(name);
				}
			return [...names].sort();
		},
		has: async (name) => {
			checkLegacyName(name);
			return this.#has(`${LEGACY_PREFIX}${name}`);
		},
		get: async (name) => {
			checkLegacyName(name);
			return this.#get(`${LEGACY_PREFIX}${name}`);
		},
		delete: async (name) => {
			checkLegacyName(name);
			return this.#delete(`${LEGACY_PREFIX}${name}`);
		},
	};
}

/** This machine's store: the Keychain on macOS, 0600 files elsewhere. */
export function platformSecretStore(
	stateDirectory: string,
	platform: NodeJS.Platform = process.platform,
): StoreToMove {
	return platform === "darwin"
		? new KeychainSecretStore()
		: new FileSecretStore(join(stateDirectory, STATE_FOLDERS.secrets));
}
