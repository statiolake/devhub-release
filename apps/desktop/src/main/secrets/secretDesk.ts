/**
 * Where the person registers, replaces and removes what DevHub remembers
 * (`docs/secrets.md`, "The Settings page"): the Settings window's シークレット
 * page, and the one way to it from everything that finds a secret missing.
 *
 * No list, notice, failure or log line of this has a value, nor how long one
 * is.
 */

import { machineOfHost } from "../../model/machineId.js";
import { machineLabel } from "../../model/machineName.js";
import { sshLoginHost } from "../../model/sshLogin.js";
import { Listeners } from "../../model/listeners.js";
import { drawnLine } from "../../model/notice.js";
import type {
	SecretRowWire,
	SecretSaveWire,
	SecretsWire,
} from "../../ipc/secrets.js";
import { Refusal } from "../../model/refusal.js";
import { abbreviateHome } from "../../model/location.js";
import {
	DEFAULT_API_KEY,
	REGISTER_SECRET,
	parseDevhubRef,
	secretRef,
	type SecretRef,
	namedStoredRef,
	reservedRefProblem,
	secretRefName,
	sourceOf,
	type DevhubRef,
	vaultOf,
	devhubRef,
	isPassphrase,
} from "../../model/secretRef.js";
import {
	purposeWords,
	wordsOfUse,
	withoutWords,
	type SecretUse,
} from "../../model/secretUse.js";
import { CONSOLE_KEYS_URL } from "../agent/apiKeySource.js";
import type { NoticeBoard } from "../shell/noticeBoard.js";
import {
	keepTypedLogin,
	parseLoginOrigin,
	removeLogin,
	typedLoginName,
	type LoginBook,
	type LoginRecord,
	isLoginOf,
} from "./logins.js";
import type { RecordsSeen } from "./secretRecords.js";
import {
	storeSecret,
	type SecretStore,
	type StoreLabel,
} from "./secretStore.js";
import type { SecretUsed } from "./secretUsed.js";
import { SecretValue } from "./secretValue.js";
import {
	openKeyFile,
	passphraseRef,
	type PassphraseBook,
	type RememberedPassphrase,
} from "./ssh/passphrases.js";
import { SshKeyRefused, type HeldKey } from "./ssh/sshKeys.js";
import {
	expandHome,
	ABSOLUTE_OR_BELOW_HOME_WORDS,
} from "../../model/homePath.js";
import type { SecretsWiringPorts } from "../shell/secretsWiring.js";
import type { Credentials } from "./credentials.js";
import { isAbsolutePath } from "../../model/pathNames.js";

const CHANGED_IN_1PASSWORD = "入れ替えも削除も 1Password で行う。";

const SAVED_NOTHING = "何も保存していません。";

/** What a new value refused beside one that is there says of it. */
const TO_REPLACE =
	"何も変えていません。入れ替えるなら、一覧でそれを選んで入力してください。";

export interface NamedSecret {
	readonly ref: SecretRef;
	readonly use: SecretUse;
}

export interface SecretDeskPorts {
	readonly store: Pick<
		SecretStore,
		"label" | "list" | "has" | "set" | "delete"
	>;
	readonly logins: LoginBook;
	readonly passphrases: PassphraseBook;
	readonly used: Pick<SecretUsed, "last" | "forget" | "refused">;
	/** Every place that names a secret now: the settings', the open Agents'. */
	uses(): readonly NamedSecret[];
	readonly sources: Credentials["sources"];
	loginNamespace(): string;
	claudeKeys(): readonly string[];
	/** Write `[claude] api_keys` where it names none; refused while the settings cannot be written. */
	setClaudeKeys(refs: readonly string[]): Promise<void>;
	/** Throws, saying why, while the settings file cannot be written. */
	checkSettingsWritable(): void;
	readonly home: string;
	readonly notices: Pick<NoticeBoard, "report" | "again" | "resolve">;
	readonly page: {
		isOpen(): boolean;
		/** In front, at the シークレット page. */
		open(): void;
		close(): void;
		readonly openUrl: SecretsWiringPorts["openLink"];
	};
	/** The store changed: every holder of a value looks again (`SecretsWiring.changed`). */
	changed(): void;
}

interface Asked {
	/** Absent: a new secret. */
	readonly ref?: DevhubRef;
	readonly then?: (() => unknown) | undefined;
	/** The window was opened for this, and closes with it. */
	readonly opened?: boolean;
}

const noticeKey = (uri: string): string => `secret-missing:${uri}`;

export class SecretDesk {
	readonly #ports: SecretDeskPorts;
	#asked: Asked | undefined;
	/** Which sending to the page `#asked` is (`SecretsWire.asked`). */
	#serial = 0;
	readonly #missing = new Map<string, DevhubRef>();
	/**
	 * What the person last asked for and could not have for want of each, by its
	 * reference.
	 */
	readonly #waiting = new Map<string, () => unknown>();
	readonly #listeners = new Listeners<() => void>();

	constructor(ports: SecretDeskPorts) {
		this.#ports = ports;
	}

	/**
	 * A remembered passphrase is not said here: ssh's own question is how one is
	 * asked for (`ssh/sshSecrets.ts`).
	 */
	missing(ref: string): void {
		const parsed = parseDevhubRef(ref);
		if (parsed.kind === "refused" || isPassphrase(parsed.value)) return;
		this.#missing.set(ref, parsed.value);
		const { title, without } = this.#words(ref);
		this.#ports.notices.report({
			key: noticeKey(ref),
			kind: "secret-missing",
			summary: `シークレットが登録されていません: ${title}`,
			detail: `登録するまで、${without.length === 0 ? "これを使うところは動きません" : without.join("。")}。`,
			actions: [
				{
					label: REGISTER_SECRET,
					run: () => {
						this.register(ref);
					},
				},
			],
			putAway: () => {
				this.#waiting.delete(ref);
			},
		});
	}

	/**
	 * What the person asked for was refused for want of `ref`: `run` goes on once
	 * it is registered.
	 */
	then(ref: string, run: () => unknown): void {
		if (!this.#missing.has(ref)) this.missing(ref);
		this.#waiting.set(ref, run);
		this.#ports.notices.again(noticeKey(ref));
	}

	register(ref: string, then?: () => unknown): void {
		this.#ask({
			ref: namedStoredRef(ref),
			then: then ?? this.#waiting.get(ref),
			opened: !this.#ports.page.isOpen(),
		});
	}

	registerNew(): void {
		this.#ask({});
	}

	#ask(asked: Asked): void {
		this.#asked = asked;
		this.#serial += 1;
		this.#ports.page.open();
		this.#tell();
	}

	dismiss(): void {
		if (this.#asked === undefined) return;
		this.#asked = undefined;
		this.#tell();
	}

	/**
	 * The store changed, by whatever did it: what is registered now is not
	 * missing, and neither is one that cannot be read, which may be there. A
	 * use of that says why.
	 */
	async storeChanged(): Promise<void> {
		this.#tell();
		for (const ref of [...this.#missing.values()])
			if (await this.#ports.store.has(ref).catch(() => true))
				this.#registered(ref.uri);
	}

	#registered(ref: string): void {
		this.#missing.delete(ref);
		this.#waiting.delete(ref);
		this.#ports.notices.resolve(noticeKey(ref));
	}

	onChanged(listener: () => void): () => void {
		return this.#listeners.add(listener);
	}

	#tell(): void {
		this.#listeners.tell();
	}

	async list(): Promise<SecretsWire> {
		const stored = byUri(await this.#ports.store.list());
		const logins = this.#ports.logins.look();
		const passphrases = this.#ports.passphrases.look();
		const uses = this.#ports.uses();
		const asked = this.#asked;
		const keys = byUri<SecretRef>([
			...(this.#namesNoClaudeKey() ? [secretRef(DEFAULT_API_KEY)] : []),
			...uses.map((one) => one.ref),
			...(asked?.ref === undefined ? [] : [asked.ref]),
			...stored.values(),
		]);
		const loginRefs = byUri(logins.records.map((one) => one.ref));
		const rows: SecretRowWire[] = [];
		for (const [uri, ref] of keys) {
			if (loginRefs.has(uri)) continue;
			if (ref.kind === "op") rows.push(this.#onePassword(uri, uses));
			else if (!isPassphrase(ref))
				rows.push(this.#key(uri, stored.has(uri), logins.unread));
		}
		for (const record of logins.records)
			rows.push(this.#login(record, stored.has(record.ref.uri)));
		rows.push(
			...this.#passphrases(
				passphrases,
				[...stored.values()].filter(isPassphrase),
			),
		);
		for (const source of this.#ports.sources()) {
			const vault = vaultOf(source);
			if (vault !== undefined) rows.push(this.#vault(source, vault));
		}
		const used = this.#ports.used.refused;
		const problems = [
			logins.unread,
			passphrases.unread,
			used === undefined ? undefined : drawnLine(used),
		].filter((one) => one !== undefined);
		return {
			store: storeWords(this.#ports.store.label),
			rows,
			...(asked === undefined
				? {}
				: {
						asked: {
							serial: this.#serial,
							...(asked.ref === undefined ? {} : { ref: asked.ref.uri }),
						},
					}),
			...(problems.length === 0 ? {} : { problem: problems.join("") }),
		};
	}

	async save(request: SecretSaveWire): Promise<string> {
		if (request.value.trim() === "")
			throw new Refusal(`値が空です。${SAVED_NOTHING}`);
		const ref = await this.#keep(request, new SecretValue(request.value));
		const asked = this.#asked;
		const answered =
			asked !== undefined && (asked.ref === undefined || asked.ref.uri === ref);
		if (answered) this.#asked = undefined;
		this.#registered(ref);
		this.#ports.changed();
		if (answered && asked.opened === true) this.#ports.page.close();
		if (answered) asked.then?.();
		return ref;
	}

	async remove(text: string): Promise<void> {
		const ref = this.#devhub(text);
		let gone: boolean;
		if (isPassphrase(ref)) gone = await this.#ports.passphrases.remove(ref);
		else {
			const { unread } = this.#ports.logins.look();
			if (unread !== undefined)
				throw new Refusal(
					`${ref.uri} を削除していません。ログインのパスワードなのかを、今は確かめられないためです。${unread}`,
				);
			({ gone } = await removeLogin(
				this.#ports.logins,
				this.#ports.store,
				ref,
			));
		}
		if (!gone)
			throw new Refusal(
				"もうありませんでした。ほかの画面かターミナルから消したのかもしれません。",
			);
		this.#ports.used.forget(ref.uri);
		this.#ports.changed();
	}

	async openMakeAt(ref: string): Promise<void> {
		const at = this.#makeAt(ref);
		if (at === undefined)
			throw new Refusal("このシークレットを作るページはありません。");
		await this.#ports.page.openUrl(at.url);
	}

	/** The reference it is kept at. */
	async #keep(request: SecretSaveWire, value: SecretValue): Promise<string> {
		switch (request.kind) {
			case "login":
				return this.#keepLogin(request, value);
			case "passphrase":
				return this.#keepPassphrase(
					expandHome(request.file.trim(), this.#ports.home),
					value,
				);
			case "key": {
				const ref = this.#devhub(request.ref.trim());
				const reserved = reservedRefProblem(ref);
				if (reserved !== undefined)
					throw new Refusal(`${reserved}${SAVED_NOTHING}`);
				if (await this.#ports.store.has(ref))
					throw new Refusal(
						`${ref.uri} にはもう値が登録されています。${TO_REPLACE}`,
					);
				return this.#keepValue(ref, value);
			}
			case "row": {
				const ref = this.#devhub(request.ref);
				if (!isPassphrase(ref)) return this.#keepValue(ref, value);
				const record = this.#ports.passphrases
					.list()
					.find((one) => one.ref.uri === ref.uri);
				if (record === undefined)
					throw new Refusal(
						`${NO_KEY_RECORD}ので、入れ替えられません。何も変えていません。${REGISTER_AGAIN}してください。`,
					);
				return this.#keepPassphrase(record.file, value);
			}
		}
	}

	async #keepValue(ref: DevhubRef, value: SecretValue): Promise<string> {
		// The settings file is asked first, so that no key is kept that then is not
		// used.
		const claude = ref.uri === DEFAULT_API_KEY && this.#namesNoClaudeKey();
		if (claude) this.#ports.checkSettingsWritable();
		await storeSecret(this.#ports.store, this.#ports.logins, ref, value);
		if (claude) await this.#ports.setClaudeKeys([ref.uri]);
		return ref.uri;
	}

	async #keepLogin(
		request: Extract<SecretSaveWire, { kind: "login" }>,
		value: SecretValue,
	): Promise<string> {
		const parsed = parseLoginOrigin(request.site.trim());
		if (parsed.kind === "refused")
			throw new Refusal(
				parsed.refusal,
				`サイトは https://console.example.com のように、SSH のホストは build.example.com のようにホスト名だけで書いてください。${SAVED_NOTHING}`,
			);
		const user = request.user.trim();
		if (user === "")
			throw new Refusal(`ユーザー ID が空です。${SAVED_NOTHING}`);
		const twin = this.#ports.logins
			.list()
			.find((one) => isLoginOf(one, { user, origin: parsed.value }));
		const namespace = this.#ports.loginNamespace();
		if (
			twin !== undefined &&
			twin.ref.uri !==
				devhubRef(namespace, typedLoginName(parsed.value, user)).uri
		)
			throw new Refusal(
				`${parsed.value} に ${user} でログインする情報はもうあります。${TO_REPLACE}`,
			);
		const ref = await keepTypedLogin(
			this.#ports.logins,
			this.#ports.store,
			namespace,
			parsed.value,
			user,
			value,
		);
		if (request.hints.length > 0)
			this.#ports.logins.edit(ref, { hints: request.hints });
		return ref;
	}

	async #keepPassphrase(
		file: string,
		passphrase: SecretValue,
	): Promise<string> {
		if (!isAbsolutePath(file))
			throw new Refusal(
				`鍵のファイルは${ABSOLUTE_OR_BELOW_HOME_WORDS}で書いてください。${SAVED_NOTHING}`,
			);
		let key: HeldKey;
		try {
			if (isOpen(file))
				throw new Refusal(
					"この鍵にはパスフレーズがかかっていません。登録しなくても、ssh はそのまま使えます。",
				);
			key = openKeyFile(file, passphrase);
		} catch (failure: unknown) {
			if (failure instanceof SshKeyRefused)
				throw new Refusal(
					`入力したパスフレーズでは、この鍵を開けませんでした。${SAVED_NOTHING}理由: ${failure.message}`,
				);
			if (failure instanceof Refusal) throw failure;
			throw new Refusal(
				`鍵のファイルを読めませんでした。${SAVED_NOTHING}パスと、そのファイルを読めるかを確かめてください。`,
			);
		}
		await this.#ports.passphrases.keep(file, key, passphrase);
		return passphraseRef(key.blob).uri;
	}

	#namesNoClaudeKey(): boolean {
		return this.#ports.claudeKeys().length === 0;
	}

	#uses(ref: string): readonly SecretUse[] {
		const uses = this.#ports
			.uses()
			.filter((one) => one.ref.uri === ref)
			.map((one) => one.use);
		return uses.length === 0 &&
			ref === DEFAULT_API_KEY &&
			this.#namesNoClaudeKey()
			? [{ kind: "claude-key", index: 0 }]
			: uses;
	}

	#words(ref: string): Pick<SecretRowWire, "title" | "without"> {
		// While the logins cannot be read it is said by its reference: that they
		// cannot is a notice of its own.
		const login = this.#ports.logins
			.look()
			.records.find((one) => one.ref.uri === ref);
		if (login !== undefined)
			return {
				title: `${login.user}（${siteWords(login)}）のパスワード`,
				without: loginWithout(login),
			};
		const uses = this.#uses(ref);
		return {
			title: uses[0] === undefined ? ref : purposeWords(uses[0]),
			without: withoutWords(uses),
		};
	}

	/**
	 * `loginsUnread`: the record of the logins cannot be read, so what is
	 * stored and named by nothing may be one's password.
	 */
	#key(
		ref: string,
		stored: boolean,
		loginsUnread: string | undefined,
	): SecretRowWire {
		const said = this.#uses(ref);
		const makeAt = this.#makeAt(ref);
		// There, and named by nothing yet: Claude's own, stored from a
		// terminal before `[claude] api_keys` names it.
		const uses =
			stored && !this.#ports.uses().some((one) => one.ref.uri === ref)
				? []
				: said;
		return {
			ref,
			kind: "key",
			...namedWords(ref, said),
			...(uses.length === 0
				? {
						...(loginsUnread === undefined
							? {
									note: "使われていない",
									unused:
										"設定のどこにも書かれていないので、使われない。要らなければ削除してよい。",
								}
							: {
									note: "用途が分からない",
									unused:
										"設定のどこにも書かれていない。ログインのパスワードかもしれないが、ログイン情報の記録を読めないので、今は分からない。",
								}),
					}
				: {}),
			uses: placesOf(uses),
			without: withoutWords(uses),
			stored,
			...this.#lastUsed(ref),
			...(makeAt === undefined ? {} : { makeAt }),
			removable: stored && loginsUnread === undefined,
		};
	}

	#login(record: LoginRecord, stored: boolean): SecretRowWire {
		const { uri } = record.ref;
		const source = sourceOf(record.ref);
		const searched = this.#ports.sources().includes(source);
		return {
			ref: uri,
			kind: "login",
			title: siteWords(record),
			note: record.user,
			uses: [],
			...(searched
				? {}
				: {
						unused: `今は使われない。設定ファイルの \`[credentials] sources\`（ログイン情報を探す場所）に \`${source}\` が書かれていないため。`,
					}),
			without: searched ? loginWithout(record) : [],
			stored,
			...this.#lastUsed(uri),
			login: {
				origins: record.origins,
				user: record.user,
				hints: record.hints,
			},
			removable: true,
		};
	}

	#passphrases(
		{ records: kept, unread }: RecordsSeen<RememberedPassphrase>,
		stored: readonly DevhubRef[],
	): SecretRowWire[] {
		const records = kept.map((one) => ({
			...one,
			file: abbreviateHome(one.file, this.#ports.home),
		}));
		const refs = byUri([...records.map((one) => one.ref), ...stored]);
		return [...refs.keys()].map((ref) => {
			const files = records.filter((one) => one.ref.uri === ref);
			return {
				ref,
				kind: "passphrase",
				title: files[0]?.file ?? "鍵が分からないもの",
				uses: [],
				without: files.map(
					(one) =>
						`ssh が鍵 ${one.file} を使うときに、DevHub がパスフレーズをまた尋ねます`,
				),
				stored: stored.some((one) => one.uri === ref),
				...this.#lastUsed(ref),
				keyFiles: files.map(({ file, fingerprint }) => ({
					file,
					fingerprint,
				})),
				...(files.length > 0
					? {}
					: { fixed: unread === undefined ? ORPHAN : UNREAD_RECORD }),
				removable: unread === undefined,
			};
		});
	}

	#onePassword(ref: string, uses: readonly NamedSecret[]): SecretRowWire {
		const here = uses
			.filter((one) => one.ref.uri === ref)
			.map((one) => one.use);
		return {
			ref,
			kind: "onepassword",
			...namedWords(ref, here),
			uses: placesOf(here),
			without: withoutWords(here),
			stored: true,
			...this.#lastUsed(ref),
			fixed: `1Password にある項目。${CHANGED_IN_1PASSWORD}どの項目を使うかは、設定ファイルに書いた名前で決まる。`,
			removable: false,
		};
	}

	#vault(source: string, vault: string): SecretRowWire {
		return {
			ref: source,
			kind: "onepassword",
			title: `保管庫 ${vault}`,
			note: "ログイン情報を探す場所",
			uses: ["ブラウザと SSH のログイン"],
			without: [],
			stored: true,
			fixed: `この保管庫のログイン情報は、要るときに 1Password から探す。中身を並べるには 1Password のロックを解除する必要があるので、ここには並べない。${CHANGED_IN_1PASSWORD}`,
			removable: false,
		};
	}

	#lastUsed(ref: string): { lastUsed?: number } {
		const at = this.#ports.used.last(ref);
		return at === undefined ? {} : { lastUsed: at };
	}

	#makeAt(ref: string): SecretRowWire["makeAt"] {
		return this.#uses(ref).some((one) => one.kind === "claude-key")
			? { label: "Claude Console を開く", url: CONSOLE_KEYS_URL }
			: undefined;
	}

	#devhub(text: string): DevhubRef {
		const ref = parseDevhubRef(text);
		if (ref.kind === "refused")
			throw new Refusal(`${ref.refusal}何も変えていません。`);
		return ref.value;
	}
}

const NO_KEY_RECORD = "どの鍵のパスフレーズかの記録がない";
const REGISTER_AGAIN = "削除して、鍵のファイルを指定して再登録";

const ORPHAN = `${NO_KEY_RECORD}ので使われない。${REGISTER_AGAIN}する。`;

const UNREAD_RECORD =
	"どの鍵のパスフレーズかの記録を読めないので、今は使われない。記録を読めるようにすれば、また使われる。";

function byUri<R extends SecretRef>(
	refs: readonly R[],
): ReadonlyMap<string, R> {
	return new Map(refs.map((ref) => [ref.uri, ref]));
}

/** Whether the key at `file` has no passphrase. */
function isOpen(file: string): boolean {
	try {
		openKeyFile(file, undefined);
		return true;
	} catch (failure: unknown) {
		if (failure instanceof SshKeyRefused && failure.needsPassphrase)
			return false;
		throw failure;
	}
}

function storeWords(label: StoreLabel): string {
	return label === "Keychain"
		? "macOS のキーチェーン"
		: "DevHub のデータのフォルダの、暗号化していないファイル（読めるのはあなたのユーザーだけ）";
}

function namedWords(
	ref: string,
	uses: readonly SecretUse[],
): Required<Pick<SecretRowWire, "title" | "note">> {
	if (uses[0] === undefined) return { title: secretRefName(ref), note: ref };
	const { name, of } = wordsOfUse(uses[0]);
	return { title: name, note: of ?? ref };
}

function placesOf(uses: readonly SecretUse[]): readonly string[] {
	return [...new Set(uses.map((use) => wordsOfUse(use).place))];
}

/** `https://console.example.com` as `console.example.com`; an ssh host as `SSH: build.example.com`. */
function siteWords(record: LoginRecord): string {
	const [first] = record.origins;
	if (first === undefined) return record.ref.uri;
	const host = sshLoginHost(first);
	return host !== undefined
		? machineLabel(machineOfHost(host))
		: first.replace(/^https?:\/\//u, "");
}

function loginWithout(record: LoginRecord): readonly string[] {
	return record.origins.map((origin) => {
		const host = sshLoginHost(origin);
		return host !== undefined
			? `${host} へ SSH で接続するたびに、DevHub が ${record.user} のパスワードを尋ねます`
			: `エージェントは ${origin} のログイン画面への ${record.user} のパスワードの入力を頼めません`;
	});
}
