/**
 * DevHub's secrets, put together (`docs/secrets.md`): the store and the one
 * place a reference is read, the logins an Agent's browser fills, the SSH
 * keys and the askpass, the page the person registers them on, the move of
 * the old forms, and the one call for a change of any of them, `changed`.
 * What each does is its own (`main/secrets/`); here is what they are given of
 * the rest of DevHub, and who is told.
 *
 * Where a question about a secret is drawn is the controller's, which has
 * the Agents' conversations and the notices (`questions`).
 */

import { type MachineId } from "../../model/machineId.js";
import { machineOfHost } from "../../model/machineId.js";
import { Listeners } from "../../model/listeners.js";
import { cliBinaryPath } from "./appRoot.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { AppendedFile } from "../storage/appendedFile.js";
import { electron } from "../electron.js";
import { agentId as parseAgentId, type AgentId } from "../../model/ids.js";
import type { AppModel } from "../../model/appModel.js";
import { secretReferencesOf, secretUsesOf } from "../../model/configSecrets.js";
import type { Config } from "../../model/config.js";
import { LOGINS_NAMESPACE } from "../../model/configTables/credentials.js";
import type { AgentGrant } from "../../model/grants.js";
import type { SnapshotKeysKept } from "../../model/snapshotKeys.js";
import { errorWireAt, withDetail, failureText } from "../../model/failure.js";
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
import { migrateSecrets, type MigrationReport } from "../secrets/migrate.js";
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
import type { PtyInfo } from "../pty/ptyServer.js";
import { AuditLog } from "../browser/audit.js";
import { sweepSnapshotSecrets, type SnapshotKeySink } from "./snapshotKeys.js";
import type { RunningSettings } from "./runningSettings.js";
import { grantToggleName } from "../../model/commands.js";
import { openSettingsWindow, settingsWindow } from "./settingsWindow.js";
import { noticeOf, openSettingsAction, type Notices } from "./notices.js";
import type { ChordEffects } from "./keyboard.js";
import { migrationWords } from "../secrets/migrate.js";
import { because } from "../../model/notice.js";
import { STATE_FILES } from "../storage/recordFiles.js";

export interface SecretsWiringPorts {
	/** Where DevHub's state is: `state.json`'s folder. */
	readonly stateFolder: string;
	/** This profile's user-data directory. */
	readonly userDataPath: string;
	readonly config: () => Config;
	/** The settings' file: the keys of `[claude]` are written there, and `secrets migrate` rewrites it. */
	readonly settings: RunningSettings;
	/** Which keys the Agents' snapshots name now. */
	readonly snapshotKeys: () => SnapshotKeysKept;
	/** This run began from the last state saved (`LoadMetadata.setAside`). */
	readonly stateWhole: boolean;
	/** The environment programs start with, the login shell's. */
	readonly launchEnvironment: () => Readonly<Record<string, string>>;
	/** The model as it is when asked: the open Agents, by profile and by id. */
	readonly model: () => AppModel;
	readonly notices: Notices;
	/** The one register of what the person is asked. */
	readonly questions: Questions;
	/** It changed: those about a secret may have (`SecretsWiring.questions`). */
	readonly questionsChanged: () => void;
	/** What Agent `agentId` may do now; nothing before the browsers are there. */
	readonly grants: (agentId: string) => readonly AgentGrant[];
	/** The PTYs of this machine now. */
	readonly localPtys: () => Promise<readonly PtyInfo[]>;
	/** The person's press: `machine` is connected to again. */
	readonly reachForPerson: (machine: MachineId) => void;
	readonly openLink: (url: string) => Promise<void>;
}

/** Each part is made at its first use, and once. */
export class SecretsWiring {
	readonly #ports: SecretsWiringPorts;
	#store: StoreToMove | undefined;
	#resolver: SecretResolver | undefined;
	#used: SecretUsed | undefined;
	#passphrases: PassphraseBook | undefined;
	#desk: SecretDesk | undefined;
	#credentials: Credentials | undefined;
	#ssh: SshSecrets | undefined;
	/** Who else is told of a changed secret, in the order they asked. */
	readonly #listeners = new Listeners<() => void>();
	/** The keys nothing reads that a standing notice says now. */
	#unreadKeys: ReadonlySet<string> = new Set();

	constructor(ports: SecretsWiringPorts) {
		this.#ports = ports;
	}

	/** The commands carried out here (`chords.ts`): rows of the keys' table. */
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

	/** DevHub's secret store (`secrets/secretStore.ts`): the Keychain on macOS, 0600 files beside the state elsewhere. */
	get store(): SecretStore {
		return this.#stored();
	}

	#stored(): StoreToMove {
		this.#store ??= platformSecretStore(this.#ports.stateFolder);
		return this.#store;
	}

	/**
	 * The one place a secret reference is read (`secrets/resolver.ts`): every
	 * program's `secret_env`, the API key, an extension's slot.
	 */
	get resolver(): SecretResolver {
		this.#resolver ??= new SecretResolver({
			store: this.store,
			rememberUntilQuit: () => this.#ports.config().secrets.remember_until_quit,
			// The person's `op`, looked up as their git is: `[runtimes] op` on
			// the login PATH, at each use (a setting changed is used at once).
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

	/** When each secret was last read for use (`secrets/secretUsed.ts`). */
	private get used(): SecretUsed {
		if (this.#used === undefined) {
			this.#used = new SecretUsed(
				join(this.#ports.stateFolder, STATE_FILES.secretUses),
			);
			this.#ports.notices.fileSaid(this.#used.refused);
		}
		return this.#used;
	}

	/** The SSH key passphrases the person had DevHub remember (`secrets/ssh/passphrases.ts`). */
	private get passphrases(): PassphraseBook {
		this.#passphrases ??= new PassphraseBook(
			join(this.#ports.stateFolder, STATE_FILES.sshPassphrases),
			this.store,
			(why) => {
				this.#ports.notices.fileSaid(why);
			},
		);
		return this.#passphrases;
	}

	/**
	 * Where the person registers, replaces and removes what DevHub remembers,
	 * and where everything that finds a secret missing leads
	 * (`secrets/secretDesk.ts`).
	 */
	get desk(): SecretDesk {
		this.#desk ??= new SecretDesk({
			store: this.store,
			logins: this.credentials.book,
			passphrases: this.passphrases,
			used: this.used,
			uses: () => {
				// A setting and a profile take nothing but a reference.
				const named = secretUsesOf(this.#ports.config()).map(
					({ ref, use }) => ({ ref: secretRef(ref), use }),
				);
				const refs = new Set(named.map((one) => one.ref.uri));
				// An Agent keeps the profile it was opened with, whose secrets the
				// settings may not name any more.
				const agents = this.#ports
					.model()
					.workspaces.flatMap((workspace) => workspace.agents)
					.flatMap((agent) =>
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
			sources: () => this.#ports.config().credentials.sources,
			loginNamespace: () =>
				keptLoginNamespace(this.#ports.config().credentials.sources) ??
				LOGINS_NAMESPACE,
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

	/**
	 * Logins an Agent's browser fills (`secrets/credentials.ts`): DevHub's
	 * own entries in `logins.json`, their passwords in the store, each fill
	 * approved by the person in the window (then Touch ID where there is
	 * one), logged in `credentials-audit.jsonl`.
	 */
	get credentials(): Credentials {
		const state = this.#ports.stateFolder;
		if (this.#credentials !== undefined) return this.#credentials;
		this.#credentials = new Credentials({
			book: new LoginBook(join(state, STATE_FILES.logins), (why) => {
				this.#ports.notices.fileSaid(why);
			}),
			resolver: this.resolver,
			sources: () => this.#ports.config().credentials.sources,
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

	/**
	 * DevHub's SSH secrets (`secrets/ssh/sshSecrets.ts`): `[[ssh.keys]]` in
	 * its own ssh-agent, a socket per Agent and one for its own ssh, passed
	 * through to the person's agent (`SSH_AUTH_SOCK` as the login gave it;
	 * for its own ssh, the host's `IdentityAgent` in ssh_config);
	 * and the askpass every question of ssh's comes to (docs/secrets.md,
	 * "SSH"): a password, a server's own question and a new host's key are
	 * answered with a remembered login or what the person says, a key's
	 * passphrase opens the key in DevHub's agent and is never the answer,
	 * and anything else is refused.
	 * Made when first asked for.
	 */
	get ssh(): SshSecrets {
		if (this.#ssh === undefined) {
			const home = homedir();
			const place = chooseAgentDirectory(this.#ports.userDataPath, home);
			this.#ssh = new SshSecrets({
				credentials: this.credentials,
				keys: () => this.#ports.config().ssh.keys,
				sources: () => this.#ports.config().credentials.sources,
				grants: (agentId) => this.#ports.grants(agentId),
				toggle: grantToggleName,
				agent: (agentId) => {
					let id: AgentId;
					try {
						id = parseAgentId(agentId);
					} catch {
						return undefined;
					}
					const agent = this.#ports.model().agent(id);
					const workspace = this.#ports.model().workspaceForAgent(id);
					return agent === undefined || workspace === undefined
						? undefined
						: {
								name: agent.name,
								workspaceId: workspace.id,
							};
				},
				upstream: () => {
					const socket = this.#ports.launchEnvironment()["SSH_AUTH_SOCK"];
					return socket === undefined || socket === "" ? undefined : socket;
				},
				launchVariable: (name) => this.#ports.launchEnvironment()[name],
				// Who may use a socket (record 11): DevHub's own ssh processes to
				// that host (record 26); what started in an Agent's PTY.
				root: async (owner) => {
					if (owner.kind === "devhub") {
						const pids = OWN_SSH.now()
							.filter(({ host }) => host === owner.host)
							.map(({ pid }) => pid);
						return pids.length > 0
							? { kind: "pids", pids }
							: {
									kind: "none",
									reason: "DevHub が始めた、そのホストへの ssh が動いていない",
								};
					}
					// One that cannot be read is `unknown`, in `readPeer`.
					const pty = (await this.#ports.localPtys()).find(
						(one) => one.id === owner.agentId,
					);
					if (pty === undefined)
						return {
							kind: "none",
							reason: "そのエージェントの PTY が動いていない",
						};
					return pty.pid > 0 && pty.exited === undefined
						? { kind: "pids", pids: [pty.pid] }
						: {
								kind: "none",
								reason: "そのエージェントの PTY のプログラムが終わっている",
							};
				},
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
			// A question of DevHub's own ssh the person refused is not asked
			// again by itself: said, with the button that asks again.
			const secrets = this.#ssh;
			secrets.onDeclined(() => {
				this.#ports.notices.board.conditions(
					"ssh-question-declined",
					secrets.declined().map((host) => ({
						key: `ssh-question-declined:${host}`,
						level: "info" as const,
						summary: `${host} への接続の問いを断りました`,
						detail: `DevHub は ${host} への接続について、もう一度尋ねるまで何も尋ねません（接続は開けないままです）。「もう一度尋ねる」を押すと、DevHub が接続し直し、そのときにまた尋ねます。`,
						actions: [
							{
								label: "もう一度尋ねる",
								run: () => {
									secrets.askAgain(host);
									this.#ports.reachForPerson(machineOfHost(host));
								},
							},
						],
					})),
				);
			});
		}
		return this.#ssh;
	}

	/** Every reference the settings make, with where. */
	references(): ReturnType<typeof secretReferencesOf> {
		return secretReferencesOf(this.#ports.config());
	}

	/**
	 * `secrets migrate` (`secrets/migrate.ts`): the store's and the settings
	 * file's old forms moved to references, the settings read again after.
	 */
	async migrate(): Promise<MigrationReport> {
		let from = "";
		// Checked before anything is moved, and again at the read the rewrite
		// is made from.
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

	/** A secret changed, and nothing here uses what it was any more: look again. */
	onChanged(listener: () => void): () => void {
		return this.#listeners.add(listener);
	}

	/**
	 * A secret was registered, replaced or removed (the Settings page, a
	 * remembered answer, `secrets set|delete`). What is kept of it is
	 * forgotten first, so whoever is told (`onChanged`) reads what is there
	 * now; then the page and the notices of a missing one follow. The parts
	 * here are told by name and do not subscribe: each is made at its first
	 * use, which would be its place in the order.
	 */
	changed(): void {
		this.#forget();
		this.#listeners.tell();
		void this.desk
			.storeChanged()
			.catch(this.#ports.notices.sayFailure("登録されたシークレットの確認"));
		void this.sweepSnapshots();
	}

	/** Where a start's words on snapshot keys go (`snapshotKeys.ts`). */
	readonly snapshotKeySink: SnapshotKeySink = {
		migrated: (text) =>
			this.#ports.notices.report(
				noticeOf(withDetail(errorWireAt("state_migrated"), text)),
			),
		condition: (source, text) => {
			// A key held back or one nothing reads: the module's words name
			// commands and ids, so they are the technical detail.
			this.#ports.notices.stands(source, text, {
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
	 * Remove the secret store's names for snapshot keys nothing names any
	 * more, and say the ones kept that nothing reads (`sweepSnapshotSecrets`):
	 * at the start, after a `secrets set|delete`, and when the settings
	 * change. A store that cannot be listed is said in the log. Not while the
	 * settings DevHub runs on are not the file's: one it refuses, in whole or
	 * in part, or one that waits for the person, may name a key they do not.
	 * Nor in a run whose state is not the last one saved, for the same reason.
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

	/** The questions about a secret that stand now: none before anything could ask one. */
	questions(): readonly CredentialQuestion[] {
		return this.#credentials?.questions() ?? [];
	}

	/** Nothing kept of a secret, or of a use of one, is used again. */
	#forget(): void {
		this.#resolver?.forget();
		this.#credentials?.forget();
		this.#ssh?.forget();
	}

	/** The settings changed. */
	settingsChanged(): void {
		// `[secrets] remember_until_quit` may have: nothing kept is used again.
		this.#forget();
		void this.sweepSnapshots();
	}

	/**
	 * DevHub quits: the Agents' ssh-agent sockets go. Each listens again at
	 * the next start (`SshSecrets.resume`).
	 */
	close(): void {
		this.#ssh?.close();
	}
}
