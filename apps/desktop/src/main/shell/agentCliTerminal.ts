/**
 * An Agent's own CLI worked by hand, in a plain terminal: the person's
 * login shell in the Agent's folder on its machine, with the environment
 * the Agent's profile gives its CLI (which account, which configuration),
 * and a line for that CLI typed at the prompt. It is a terminal like any
 * other: no Agent, and nothing DevHub follows.
 *
 * Signing in is the one such line DevHub runs itself: the press asked for
 * exactly that, and a shell under it leaves what the CLI said on screen,
 * and the prompt to try again at. Going on with the Agent's conversation is
 * the person's to run: the Agent's own CLI is on it too.
 *
 * The profile's secrets are not in the shell's environment, where every
 * other program run in it would have them.
 */

import type { Agent } from "../../model/agent.js";
import type { Workspace } from "../../model/workspace.js";
import type { SessionId } from "../../model/ids.js";
import { isFollowedKind } from "../../model/agentProfile.js";
import { signInArguments } from "../../model/providerWords.js";
import { resumeArgs, withSession } from "../agent/conversation/sessionArgs.js";
import { readableShellWord } from "../../model/shellQuote.js";
import type { Runtime } from "../runtime/runtime.js";
import { profileEnvironment } from "../secrets/secretLaunch.js";
import { agentShellEnvironment } from "./agentEnvironment.js";
import { Refusal } from "../../model/refusal.js";
import type { Wording } from "../../model/notice.js";

/** An Agent, where it runs, and what it runs on there. */
export interface AgentCliPlace {
	readonly agent: Agent;
	readonly workspace: Workspace;
	readonly runtime: Pick<Runtime, "claudeShell">;
	/** What the account the Agent is on now adds (`ClaudeAccounts.currentEnv`). */
	readonly account?: Readonly<Record<string, string>>;
	/** It runs on the API key, its subscription's limit reached (`ClaudeBilling.onApi`). */
	readonly onApiKey: boolean;
}

/** The terminals, as this needs them. */
export interface CliTerminals {
	/** A tab of its own with a login shell, shown with the keyboard: its pane's id. */
	open(
		workspaceId: string,
		terminal: {
			readonly name: string;
			readonly argv: readonly [];
			readonly cwd: string;
			readonly env: Readonly<Record<string, string>>;
		},
	): Promise<string>;
	/** One `term` command (`main/pane/paneService.ts`), as the person. */
	term(workspaceId: string, words: readonly string[]): Promise<void>;
}

/** A terminal that runs the sign-in of `place`'s CLI. */
export async function openSignInTerminal(
	place: AgentCliPlace,
	terminals: CliTerminals,
): Promise<void> {
	const { profile } = place.agent;
	const args = signInArguments(profile.kind);
	if (args === undefined)
		throw new Refusal(
			`${profile.displayName} の CLI にサインインするコマンドを DevHub は知らないため、ターミナルを開きませんでした。その CLI のドキュメントにある手順でサインインしてから、再試行してください。`,
		);
	const pane = await typedInTerminal(place, terminals, {
		name: `${profile.displayName} のサインイン`,
		args,
	});
	await terminals.term(place.workspace.id, ["keys", pane, "<CR>"]);
}

/**
 * A terminal with the CLI's own command for going on with `session` typed
 * and not run, for the day a version of the CLI breaks its conversation view:
 * what to know before running it, for the caller to say. `session` undefined:
 * none is known, and the command is the CLI alone.
 */
export async function openCliTerminal(
	place: AgentCliPlace,
	session: SessionId | undefined,
	terminals: CliTerminals,
): Promise<Wording> {
	const { profile } = place.agent;
	const { kind } = profile;
	if (!isFollowedKind(kind))
		throw new Refusal(
			`${profile.displayName} の CLI (${kind}) で会話を続けるコマンドを DevHub は知らないため、ターミナルを開きませんでした。ターミナルを自分で開いて、その CLI のドキュメントにある手順で続けてください。`,
		);
	await typedInTerminal(place, terminals, {
		name: `${profile.displayName} の CLI`,
		args:
			session === undefined
				? profile.args
				: withSession(kind, profile.args, resumeArgs(kind, session)),
	});
	const secrets = [...profile.secretEnv.keys()];
	return {
		summary: `${profile.displayName} の CLI のコマンドをターミナルに入力しました。Return を押すと始まります。`,
		detail: [
			"エージェントの CLI が動いている間に始めると、同じ会話に 2 つの CLI が書き込みます。先にエージェントを閉じてください。",
			...(session === undefined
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

/** A terminal at `place` with the CLI's line for `args` typed: its pane's id. */
async function typedInTerminal(
	place: AgentCliPlace,
	terminals: CliTerminals,
	line: { readonly name: string; readonly args: readonly string[] },
): Promise<string> {
	const { profile } = place.agent;
	const { id: workspaceId, root } = place.workspace;
	const pane = await terminals.open(workspaceId, {
		name: line.name,
		argv: [],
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
		[profile.command, ...line.args].map(readableShellWord).join(" "),
	]);
	return pane;
}
