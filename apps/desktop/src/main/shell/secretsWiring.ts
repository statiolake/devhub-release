/**
 * DevHub's secrets, put together (`docs/secrets.md`): what each part of
 * `main/secrets/` is given of the rest of DevHub, and who is told of a change
 * (`changed`).
 */

import { Listeners } from "../../model/listeners.js";
import { cliBinaryPath } from "./appRoot.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { AppendedFile } from "../storage/appendedFile.js";
import { electron } from "../electron.js";
import type { AppModel } from "../../model/appModel.js";
import { secretReferencesOf, secretUsesOf } from "../../model/configSecrets.js";
import type { Config } from "../../model/config.js";
import { LOGINS_NAMESPACE } from "../../model/configTables/credentials.js";
import type { SnapshotKeysKept } from "../../model/snapshotKeys.js";
import { failureText } from "../../model/failure.js";
import type { Questions } from "../questions/questions.js";
import { controlSocketPath } from "../cli/protocol.js";
import {
	platformSecretStore,
	type SecretStore,
	type StoreToMove,
} from "../secrets/secretStore.js";
import { SecretResolver } from "../secrets/resolver.js";
import { OpSource } from "../secrets/sources/op.js";
import { resolveExecutable } from "./runtimes.js";
import {
	migrateSecrets,
	type MigrationReport,
	migrationWords,
} from "../secrets/migrate.js";
import {
	Credentials,
	type CredentialQuestion,
} from "../secrets/credentials.js";
import {
	keepTypedLogin,
	keptLoginNamespace,
	LoginBook,
} from "../secrets/logins.js";
import { secretRef } from "../../model/secretRef.js";
import { SecretDesk } from "../secrets/secretDesk.js";
import { SecretUsed } from "../secrets/secretUsed.js";
import { PassphraseBook } from "../secrets/ssh/passphrases.js";
import { chooseAgentDirectory, SshSecrets } from "../secrets/ssh/sshSecrets.js";
import { OWN_SSH } from "../terminal/ownSsh.js";
import { readPeer } from "../secrets/ssh/sshPeer.js";
import { socketRoots } from "../secrets/ssh/socketRoots.js";
import { AuditLog } from "../browser/audit.js";
import { sweepSnapshotSecrets, type SnapshotKeySink } from "./snapshotKeys.js";
import type { RunningSettings } from "./runningSettings.js";
import { grantToggleName } from "../../model/commands.js";
import { openSettingsWindow, settingsWindow } from "./settingsWindow.js";
import { openSettingsAction, type Notices, noticeAbout } from "./notices.js";
import type { ChordEffects } from "./keyboard.js";
import { because } from "../../model/notice.js";
import { STATE_FILES } from "../storage/recordFiles.js";
import type { childEnvironment } from "./loginEnvironment.js";
import type { BrowserAgents } from "../browser/browserAgents.js";
import type { TerminalWiring } from "./terminalWiring.js";

export interface SecretsWiringPorts {
	readonly stateFolder: string;
	readonly userDataPath: string;
	readonly config: () => Config;
	readonly settings: RunningSettings;
	readonly snapshotKeys: () => SnapshotKeysKept;
	readonly stateWhole: boolean;
	readonly launchEnvironment: typeof childEnvironment;
	readonly model: () => AppModel;
	readonly notices: Notices;
	readonly questions: Questions;
	readonly questionsChanged: () => void;
	/** None before the browsers are there. */
	readonly grants: BrowserAgents["grants"];
	readonly localPtys: TerminalWiring["localPtys"];
	readonly openLink: (url: string) => Promise<void>;
}

/** Each part is made at its first use, once. */
export class SecretsWiring {
	readonly #ports: SecretsWiringPorts;
	#store: StoreToMove | undefined;
	#resolver: SecretResolver | undefined;
	#used: SecretUsed | undefined;
	#passphrases: PassphraseBook | undefined;
	#desk: SecretDesk | undefined;
	#credentials: Credentials | undefined;
	#ssh: SshSecrets | undefined;
	readonly #listeners = new Listeners<() => void>();
	/** What a standing notice says now. */
	#unreadKeys: ReadonlySet<string> = new Set();

	readonly #sources = () => this.#ports.config().credentials.sources;
	readonly #fileSaid = (why: Parameters<Notices["fileSaid"]>[0]): void => {
		this.#ports.notices.fileSaid(why);
	};

	constructor(ports: SecretsWiringPorts) {
		this.#ports = ports;
	}

	readonly commandActs = {
		register_secret: () => {
			this.desk.registerNew();
		},
		migrate_secrets: () => {
			return this.migrate().then((done) => {
				const words = migrationWords(done);
				const changed = done.moved.length + done.rewritten.length > 0;
				const left = done.left.length > 0;
				this.#ports.notices.answer({
					level: left ? "error" : "info",
					summary: changed
						? `シークレットを参照に移しました${left ? "。移せなかったものがあります" : ""}。`
						: left
							? "シークレットを参照に移せなかったものがあります。"
							: words,
					...(changed || left ? { detail: words } : {}),
				});
			});
		},
	} satisfies Partial<ChordEffects>;

	get store(): SecretStore {
		return this.#stored();
	}

	#stored(): StoreToMove {
		this.#store ??= platformSecretStore(this.#ports.stateFolder);
		return this.#store;
	}

	/** The one place a secret reference is read. */
	get resolver(): SecretResolver {
		this.#resolver ??= new SecretResolver({
			store: this.store,
			rememberUntilQuit: () => this.#ports.config().secrets.remember_until_quit,
			// At each use, so a setting changed is used at once.
			op: new OpSource({
				program: () =>
					resolveExecutable(
						this.#ports.config().runtimes.op,
						this.#ports.launchEnvironment()["PATH"] ?? "",
					),
			}),
			used: (ref) => {
				this.used.used(ref.uri);
			},
			missing: (ref) => {
				this.desk.missing(ref);
			},
		});
		return this.#resolver;
	}

	private get used(): SecretUsed {
		if (this.#used === undefined) {
			this.#used = new SecretUsed(
				join(this.#ports.stateFolder, STATE_FILES.secretUses),
			);
			this.#ports.notices.fileSaid(this.#used.refused);
		}
		return this.#used;
	}

	private get passphrases(): PassphraseBook {
		this.#passphrases ??= new PassphraseBook(
			join(this.#ports.stateFolder, STATE_FILES.sshPassphrases),
			this.store,
			this.#fileSaid,
		);
		return this.#passphrases;
	}

	get desk(): SecretDesk {
		this.#desk ??= new SecretDesk({
			store: this.store,
			logins: this.credentials.book,
			passphrases: this.passphrases,
			used: this.used,
			uses: () => {
				const named = secretUsesOf(this.#ports.config()).map(
					({ ref, use }) => ({ ref: secretRef(ref), use }),
				);
				const refs = new Set(named.map((one) => one.ref.uri));
				// An Agent keeps the profile it was opened with, whose secrets the
				// settings may not name any more.
				const agents = this.#ports.model().agents.flatMap((agent) =>
					[...agent.profile.secretEnv]
						.filter(([, ref]) => !refs.has(ref))
						.map(([variable, ref]) => ({
							ref: secretRef(ref),
							use: {
								kind: "agent",
								name: agent.name,
								variable,
							} as const,
						})),
				);
				return [...named, ...agents];
			},
			sources: this.#sources,
			loginNamespace: () =>
				keptLoginNamespace(this.#sources()) ?? LOGINS_NAMESPACE,
			claudeKeys: () => this.#ports.config().claude.api_keys,
			setClaudeKeys: async (api_keys) => {
				await this.#ports.settings.change((config) =>
					// One named while the key was being kept stays the one used.
					config.claude.api_keys.length > 0
						? config
						: { ...config, claude: { ...config.claude, api_keys } },
				);
			},
			checkSettingsWritable: () => {
				this.#ports.settings.checkWritable();
			},
			home: homedir(),
			notices: this.#ports.notices.board,
			page: {
				isOpen: () => settingsWindow.contents() !== undefined,
				open: () => {
					openSettingsWindow("Secrets");
				},
				close: () => {
					settingsWindow.close();
				},
				openUrl: (url) => this.#ports.openLink(url),
			},
			changed: () => {
				this.changed();
			},
		});
		return this.#desk;
	}

	get credentials(): Credentials {
		const state = this.#ports.stateFolder;
		if (this.#credentials !== undefined) return this.#credentials;
		this.#credentials = new Credentials({
			book: new LoginBook(join(state, STATE_FILES.logins), this.#fileSaid),
			resolver: this.resolver,
			sources: this.#sources,
			forAgents: () => this.#ports.config().secrets.for_agents,
			questions: this.#ports.questions,
			approver: {
				touchId: () =>
					process.platform === "darwin" &&
					electron.systemPreferences.canPromptTouchID(),
				promptTouchId: (reason) =>
					electron.systemPreferences.promptTouchID(reason).then(
						() => true,
						() => false,
					),
			},
			audit: new AuditLog(
				new AppendedFile(
					join(state, STATE_FILES.credentialsAudit),
					"エージェントがシークレットとログイン情報を使ったことの記録",
				),
			),
		});
		this.#ports.questions.onChanged(() => {
			this.#ports.questionsChanged();
		});
		return this.#credentials;
	}

	get ssh(): SshSecrets {
		if (this.#ssh === undefined) {
			const home = homedir();
			const place = chooseAgentDirectory(this.#ports.userDataPath, home);
			this.#ssh = new SshSecrets({
				credentials: this.credentials,
				keys: () => this.#ports.config().ssh.keys,
				sources: this.#sources,
				grants: (agentId) => this.#ports.grants(agentId),
				toggle: grantToggleName,
				agent: (agentId) => {
					if (agentId === undefined) return undefined;
					const place = this.#ports.model().agentPlace(agentId);
					return (
						place && {
							agentId,
							agentName: place.agent.name,
							workspaceId: place.workspace.id,
						}
					);
				},
				upstream: () => {
					const socket = this.#ports.launchEnvironment()["SSH_AUTH_SOCK"];
					return socket === undefined || socket === "" ? undefined : socket;
				},
				launchVariable: (name) => this.#ports.launchEnvironment()[name],
				// PTYs that cannot be read are `unknown` (`readPeer`).
				root: async (owner) =>
					socketRoots(
						owner,
						owner.kind === "devhub"
							? { ssh: OWN_SSH.now() }
							: { ptys: await this.#ports.localPtys() },
					),
				peer: (socket, root) => readPeer(cliBinaryPath(), socket, root),
				directory: place.directory,
				noSockets: place.refusal,
				// It holds until DevHub is started from a shorter folder.
				withheld: (why) => {
					this.#ports.notices.board.conditions("ssh-agent-sockets", [
						{
							key: "ssh-agent-sockets",
							level: "error",
							...because("エージェントの ssh に鍵を渡せません", why),
							detail: `${why.shown}それまで、このマシンのエージェントの ssh は、DevHub の鍵（[[ssh.keys]]）もあなたの ssh-agent の鍵も使えません。パスワードの問いには、いままでどおり答えられます。`,
						},
					]);
				},
				devhub: cliBinaryPath(),
				controlSocket: controlSocketPath(this.#ports.userDataPath),
				home,
				keepLogin: async (namespace, origin, user, password) => {
					const ref = await keepTypedLogin(
						this.credentials.book,
						this.store,
						namespace,
						origin,
						user,
						password,
					);
					this.changed();
					return ref;
				},
				passphrases: {
					look: () => this.passphrases.look(),
					keep: async (file, key, passphrase) => {
						const kept = await this.passphrases.keep(file, key, passphrase);
						this.changed();
						return kept;
					},
				},
			});
		}
		return this.#ssh;
	}

	references(): ReturnType<typeof secretReferencesOf> {
		return secretReferencesOf(this.#ports.config());
	}

	async migrate(): Promise<MigrationReport> {
		let from = "";
		// Checked before anything is moved, and again at the read the rewrite is made
		// from.
		const read = async (): Promise<string | undefined> => {
			const text = await this.#ports.settings.textToRewrite();
			from = text ?? "";
			return text;
		};
		await read();
		const report = await migrateSecrets(this.#stored(), {
			read,
			write: (text) => this.#ports.settings.rewrite(from, text),
		});
		if (report.moved.length > 0) this.changed();
		return report;
	}

	/** Told once nothing here uses what the secret was any more. */
	onChanged(listener: () => void): () => void {
		return this.#listeners.add(listener);
	}

	/**
	 * A secret was registered, replaced or removed. What is kept of it is
	 * forgotten first, so whoever is told reads what is there now; then the page
	 * and the notices of a missing one follow. The parts here are told by name and
	 * do not subscribe: each is made at its first use, which would be its place in
	 * the order.
	 */
	changed(): void {
		this.#forget();
		this.#listeners.tell();
		void this.desk
			.storeChanged()
			.catch(this.#ports.notices.sayFailure("登録されたシークレットの確認"));
		void this.sweepSnapshots();
	}

	readonly snapshotKeySink: SnapshotKeySink = {
		migrated: (text) =>
			this.#ports.notices.report(noticeAbout("state_migrated", text)),
		condition: (source, text) => {
			// The words name commands and ids: they are the technical detail.
			this.#ports.notices.stands(source, text, {
				kind: "snapshot-key",
				summary:
					"DevHub のシークレットストアに、今の設定では使われない API キーがあります。",
				detail:
					"使う場合は、設定でプロファイルのシークレットに指定してください。",
				actions: [openSettingsAction],
			});
		},
		log: (level, text) =>
			level === "error"
				? console.error(`[devhub] ${text}`)
				: console.info(`[devhub] ${text}`),
	};

	/**
	 * `sweepSnapshotSecrets`, at the start, after a change of a secret and of the
	 * settings. Not while the settings in use are not the file's: one DevHub
	 * refuses, in whole or in part, or one that waits for the person, may name a
	 * key they do not. Nor in a run whose state is not the last one saved, for the
	 * same reason.
	 */
	async sweepSnapshots(): Promise<void> {
		if (!this.#ports.stateWhole) {
			console.info(
				"[devhub] the secret store's snapshot keys are not swept: this run did not begin from the last state saved",
			);
			return;
		}
		const { refusal, pending } = this.#ports.settings;
		if (refusal !== undefined || pending !== undefined) {
			console.info(
				"[devhub] the secret store's snapshot keys are not swept: the settings in use are not those of the file",
			);
			return;
		}
		try {
			this.#unreadKeys = await sweepSnapshotSecrets(
				this.store,
				this.#ports.snapshotKeys(),
				this.references().map(({ ref }) => ref),
				this.snapshotKeySink,
				this.#unreadKeys,
			);
		} catch (error: unknown) {
			console.error(
				`[devhub] could not sweep the secret store's snapshot keys: ${failureText(error)}`,
			);
		}
	}

	/** None before anything could ask one. */
	questions(): readonly CredentialQuestion[] {
		return this.#credentials?.questions() ?? [];
	}

	/** Nothing kept of a secret, or of a use of one, is used again. */
	#forget(): void {
		this.#resolver?.forget();
		this.#credentials?.forget();
		this.#ssh?.forget();
	}

	settingsChanged(): void {
		// `[secrets] remember_until_quit` may have changed.
		this.#forget();
		void this.sweepSnapshots();
	}

	/**
	 * Each socket of the Agents' ssh-agent listens again at the next start
	 * (`SshSecrets.resume`).
	 */
	close(): void {
		this.#ssh?.close();
	}
}
