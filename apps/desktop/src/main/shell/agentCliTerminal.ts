/**
 * An Agent's own CLI worked by hand, in a plain terminal: the person's login
 * shell in the Agent's folder on its machine, with the environment the Agent's
 * profile gives its CLI, and a line for that CLI typed at the prompt
 * (`docs/agent-gui.md`, "The CLI itself, in a terminal").
 *
 * Signing in is the one such line DevHub runs itself: the press asked for
 * exactly that, and a shell under it leaves what the CLI said on screen, and
 * the prompt to try again at.
 */

import type { OpenAgent } from "../../model/appModel.js";
import type { NewTerminalTab } from "./pagesShown.js";
import type { SessionId, WorkspaceId } from "../../model/ids.js";
import { isFollowedKind } from "../../model/agentProfile.js";
import { signInArguments } from "../../model/providerWords.js";
import { resumeArgs, withSession } from "../agent/conversation/sessionArgs.js";
import { readableCommand } from "../../model/shellQuote.js";
import type { Runtime } from "../runtime/runtime.js";
import { profileEnvironment } from "../secrets/secretLaunch.js";
import { agentShellEnvironment } from "./agentEnvironment.js";
import { Refusal } from "../../model/refusal.js";
import type { Wording } from "../../model/notice.js";

export interface AgentCliPlace extends OpenAgent {
	readonly runtime: Pick<Runtime, "claudeShell">;
	/** What the account the Agent is on now adds (`ClaudeAccounts.currentEnv`). */
	readonly account?: Readonly<Record<string, string>>;
	readonly onApiKey: boolean;
}

export interface CliTerminals {
	/** A tab of its own with a login shell, shown with the keyboard: its pane's id. */
	open(
		workspaceId: WorkspaceId,
		terminal: Required<NewTerminalTab> & { readonly command: readonly [] },
	): Promise<string>;
	/** One `term` command (`main/pane/paneService.ts`), as the person. */
	term(workspaceId: WorkspaceId, words: readonly string[]): Promise<void>;
}

const noCommandTo = (what: string): string =>
	`${what}コマンドを DevHub は知らないため、ターミナルを開きませんでした。`;

export async function openSignInTerminal(
	place: AgentCliPlace,
	terminals: CliTerminals,
): Promise<void> {
	const { profile } = place.agent;
	const args = signInArguments(profile.kind);
	if (args === undefined)
		throw new Refusal(
			`${noCommandTo(`${profile.displayName} の CLI にサインインする`)}その CLI のドキュメントにある手順でサインインしてから、再試行してください。`,
		);
	const pane = await typedInTerminal(place, terminals, {
		title: `${profile.displayName} のサインイン`,
		args,
	});
	await terminals.term(place.workspace.id, ["keys", pane, "<CR>"]);
}

/**
 * `session` undefined: none is known, and the command is the CLI alone. Answers
 * with what to know before running it, for the caller to say.
 */
export async function openCliTerminal(
	place: AgentCliPlace,
	sessionId: SessionId | undefined,
	terminals: CliTerminals,
): Promise<Wording> {
	const { profile } = place.agent;
	const { kind } = profile;
	if (!isFollowedKind(kind))
		throw new Refusal(
			`${noCommandTo(`${profile.displayName} の CLI (${kind}) で会話を続ける`)}ターミナルを自分で開いて、その CLI のドキュメントにある手順で続けてください。`,
		);
	await typedInTerminal(place, terminals, {
		title: `${profile.displayName} の CLI`,
		args:
			sessionId === undefined
				? profile.args
				: withSession(
						{ kind, args: profile.args },
						resumeArgs(kind, sessionId),
					),
	});
	const secrets = [...profile.secretEnv.keys()];
	return {
		summary: `${profile.displayName} の CLI のコマンドをターミナルに入力しました。Return を押すと始まります。`,
		detail: [
			"エージェントの CLI が動いている間に始めると、同じ会話に 2 つの CLI が書き込みます。先にエージェントを閉じてください。",
			...(sessionId === undefined
				? [
						"この会話のセッションがまだ分からないため、コマンドは CLI だけです。続きの会話は CLI の一覧（/resume など）から選んでください。",
					]
				: []),
			...(secrets.length === 0
				? []
				: [
						`プロファイルのシークレット（${secrets.join(", ")}）はターミナルの環境に入れていません。CLI に必要なら自分で設定してください。`,
					]),
			...(place.onApiKey
				? [
						"エージェントは API キーで動いていますが、ターミナルの CLI はサブスクリプションで動きます。リセットまでは上限に達したままです。",
					]
				: []),
		].join("\n"),
	};
}

async function typedInTerminal(
	place: AgentCliPlace,
	terminals: CliTerminals,
	line: { readonly title: string; readonly args: readonly string[] },
): Promise<string> {
	const { profile } = place.agent;
	const { id: workspaceId, root } = place.workspace;
	const pane = await terminals.open(workspaceId, {
		title: line.title,
		command: [],
		cwd: root,
		env: {
			...(await agentShellEnvironment(profile.kind, () => place.runtime)),
			...profileEnvironment(profile),
			...place.account,
		},
	});
	// Typed at the shell's prompt, once its start has gone quiet. A shell
	// that never does (a prompt that redraws itself) is typed into all the
	// same: a terminal keeps what comes before its program reads.
	await terminals
		.term(workspaceId, ["wait", pane, "--idle", "1", "--timeout", "5"])
		.catch(() => undefined);
	await terminals.term(workspaceId, [
		"type",
		pane,
		"--",
		readableCommand([profile.command, ...line.args]),
	]);
	return pane;
}
