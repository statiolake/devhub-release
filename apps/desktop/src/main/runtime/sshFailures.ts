/**
 * What an ssh that failed means, in the words the person and whoever asked are
 * told.
 *
 * What ssh said is never rounded to "cannot reach": a refused key, a config
 * DevHub's ssh does not take, a new host's key and a changed one each have
 * something else for the person to do.
 */

import { HOSTS_AGENT } from "../../model/sshWords.js";
import { RETRY_CHANGES_NOTHING } from "../../model/refusal.js";
import { failureSaying, isCancellation } from "../../model/failure.js";
import { CONNECT_LABEL, SIGN_IN_AGAIN_LABEL } from "../../model/noticeWords.js";
import { errorWireAt, NamedFailure, withSummary } from "../../model/failure.js";
import { SECRETS_PAGE } from "../../model/secretRef.js";
import { programSaid, programWhy } from "../../model/programSaid.js";
import { PortFailure } from "../terminal/ports.js";
import { withoutLinks } from "../../model/withoutLinks.js";
import type { ExecResult } from "./runtime.js";

/** The exit code ssh ends with for a failure of its own. */
export const SSH_FAILED = 255;

const NOT_FROM_KEYCHAIN = "DevHub の ssh はキーチェーンから";
const ADDED_FROM_KEYCHAIN = "/usr/bin/ssh-add --apple-use-keychain ~/.ssh/<鍵>";

export function unauthenticatedFailure(
	host: string,
	platform: NodeJS.Platform = process.platform,
): NamedFailure {
	// DevHub's ssh has no pane to prompt in: what changes this is a key, a
	// password or passphrase given to DevHub, or the Workspace opened again and
	// the question answered.
	//
	// On a Mac, first the Keychain (`docs/remote-ssh.md`, "Keychain passphrases"),
	// for which `ssh-copy-id` would be the wrong advice. Said on every Mac, since
	// nothing DevHub reads tells which host's key that is.
	const keychain =
		platform === "darwin"
			? `${host} 用の鍵がすでに登録済みで、パスフレーズを macOS のキーチェーンに保存している場合、` +
				`${NOT_FROM_KEYCHAIN}読めません。` +
				`${ADDED_FROM_KEYCHAIN}（またはログインのたびに ` +
				"/usr/bin/ssh-add --apple-load-keychain）で鍵をエージェントに読み込み、" +
				"ワークスペースを開き直してください。そうでなければ、"
			: "";
	return failureSaying(
		"workspace_unavailable",
		`パスワードなしでは ${host} でコマンドを実行できません。${keychain}` +
			`${host} 用の鍵を登録し（ssh-copy-id ${host}）、ワークスペースを開き直してください。` +
			"パスワードや鍵のパスフレーズで入るホストなら、DevHub に預けることもできます: " +
			`${SECRETS_PAGE}で、パスワードはサイト ssh://<HostName> のログインとして、鍵のパスフレーズはその鍵のファイルのものとして登録します。` +
			`鍵そのものを預けるなら設定の [[ssh.keys]]、1Password など SSH_AUTH_SOCK と別の ssh-agent にある鍵は ${HOSTS_AGENT} にそのソケットのパスです（docs/secrets.md の「SSH」）。預けたものが使われなかった理由（IdentityAgent のエージェントに届かなかったなど）は devhub --tell secrets log に出ます。`,
	);
}

/**
 * What ssh says when the person's config does not parse for it (`readconf.c`),
 * each line `<file>[:] line N: …`. Any of them is fatal.
 */
const CONFIG_REJECTED =
	/^(.+?):? line (\d+): (Bad configuration option: (\S+)|Bad key types '.*'\.?|Bad SSH2 .*)$/u;

const CONFIG_TERMINATING = /terminating, \d+ bad configuration options?/u;

/**
 * Read across all of stderr, not the line `programWhy` picks: through a
 * `ProxyJump` the jump's refusal is followed by `Connection closed by UNKNOWN
 * port 65535`.
 */
export function configRejectedFailure(
	host: string,
	code: number | null,
	stderr: string,
): NamedFailure | undefined {
	if (code !== SSH_FAILED) return undefined;
	const lines = stderr.split("\n").map((line) => programSaid(line));
	const rejected = lines.filter((line) => CONFIG_REJECTED.test(line));
	if (
		rejected.length === 0 &&
		!lines.some((line) => CONFIG_TERMINATING.test(line))
	) {
		return undefined;
	}
	const keychain = rejected.find(
		(line) => CONFIG_REJECTED.exec(line)?.[4]?.toLowerCase() === "usekeychain",
	);
	const said =
		keychain !== undefined
			? `DevHub の ssh は Apple 独自の ssh オプション UseKeychain を知らないため` +
				`（${keychain}）、${host} に接続しませんでした。` +
				"~/.ssh/config の最初の行に `IgnoreUnknown UseKeychain` を足してください" +
				`（Apple の ssh もこれを受け付けます）。それでも ${NOT_FROM_KEYCHAIN}` +
				"パスフレーズを読めないので、鍵はエージェントに入れておいてください" +
				`（${ADDED_FROM_KEYCHAIN}）。` +
				(rejected.length > 1
					? `ほかにも拒否されました: ${rejected.filter((line) => line !== keychain).join("; ")}。`
					: "")
			: `DevHub の ssh があなたの ssh の設定を受け付けなかったため、` +
				`${host} に接続しませんでした: ${rejected.length > 0 ? rejected.join("; ") : programWhy(stderr)}。` +
				"SSH のワークスペースは PATH の ssh ではなく、DevHub 自身の OpenSSH で動きます。";
	return failureSaying("workspace_unavailable", said);
}

export const CONNECTS_AGAIN = `ワークスペースを開き直すか、接続が切れたあとならそのワークスペースの「${CONNECT_LABEL}」を押す`;

/** The person declined DevHub's question, or nobody was waiting to be asked. */
export function hostKeyFailure(host: string): NamedFailure {
	return failureSaying(
		"workspace_unavailable",
		`${host} のホスト鍵はまだ受け入れられていないため、接続しませんでした。` +
			`${CONNECTS_AGAIN}と、DevHub が鍵の指紋を見せて受け入れるか尋ねます` +
			`（ターミナルで ssh ${host} を実行して受け入れることもできます）。`,
	);
}

const HOST_KEY_CHANGED_MEANS =
	"初めてのホストではありません: 前に接続したときとは別の鍵を、同じ名前のマシンが出しています。" +
	"ホストを作り直した、OS を入れ直した、管理者が鍵を替えたときに起きますが、" +
	"別のマシンが間に入って成りすましているとき（中間者攻撃）にも同じことが起きます。";

export const hostKeyChanged = (host: string): string =>
	`${host} が出したホスト鍵が、known_hosts に記録されている鍵と違います。${HOST_KEY_CHANGED_MEANS}`;

export const hostKeyChangedSteps = (host: string): string =>
	"ホストの管理者に鍵を替えたか確かめ、替えたと分かったら、" +
	`ターミナルで ssh-keygen -R ${host} を実行して古い鍵を消し、ssh ${host} を実行して、` +
	"出てきた指紋が管理者の言うものと同じなら受け入れてください。" +
	"確かめられないうちは接続せず、パスワードも入力しないでください。";

/** Never said as a new host, and never accepted by a button. */
export function hostKeyChangedFailure(host: string): NamedFailure {
	return failureSaying(
		"workspace_unavailable",
		`${hostKeyChanged(host)}接続しませんでした。DevHub はこれを受け入れません。${hostKeyChangedSteps(host)}`,
	);
}

export const signInUnfinished = (host: string): string =>
	`${host} への接続を中止しました: Tailscale のサインインが完了しませんでした。`;

export function signInFailure(host: string, reason: string): NamedFailure {
	return new NamedFailure({
		...withSummary(
			errorWireAt("machine_sign_in_failed"),
			signInUnfinished(host) +
				`お知らせから${SIGN_IN_AGAIN_LABEL}してください。`,
		),
		technical: reason,
	});
}

export const NOT_WAITED_FOR = "マスターが待っている接続ではない";

/**
 * An opening ssh had something to ask, and it was DevHub's own or the person
 * had refused the question.
 */
export function needsPersonFailure(host: string): NamedFailure {
	return new NamedFailure({
		...withSummary(
			errorWireAt("machine_sign_in_failed"),
			`${host} への接続には、パスワード、鍵のパスフレーズ、初めてのホスト鍵の確認、` +
				"設定の鍵の読み取り（1Password や Keychain）のどれかへの答えが必要です。" +
				`このホストのワークスペースに出ている「${CONNECT_LABEL}」を押すと、もう一度尋ねて接続します。`,
		),
		technical:
			`マスターが問いを断ったか、${NOT_WAITED_FOR}ので尋ねていないか、鍵を読めませんでした (理由は devhub --tell secrets log にあります)。` +
			`「${CONNECT_LABEL}」(コマンドは retry_workspace) を押すのはマスターです。それまで${RETRY_CHANGES_NOTHING}。`,
	});
}

/** A host ssh could not reach: the network's, not a sign-in's. */
class UnreachableFailure extends NamedFailure {}

/**
 * Whether a failure is the way to the host — refused, timed out, unable to
 * answer — and not the sign-in's. An opening let go of is neither.
 */
export function isTransportFailure(failure: unknown): boolean {
	return (
		failure instanceof UnreachableFailure ||
		(failure instanceof PortFailure && !isCancellation(failure))
	);
}

export function unreachableFailure(host: string, stderr: string): NamedFailure {
	// A connection of its own (the mux fallback's) can meet a check, whose link is
	// a credential.
	const said = withoutLinks(programWhy(stderr));
	// What reads the machine as out of reach for now (an Agent's link,
	// `machineFailed`) goes by this code.
	return new UnreachableFailure(
		withSummary(
			errorWireAt("machine_unavailable"),
			`${host} に到達できません${said.length === 0 ? "" : `: ${said}`}。`,
		),
	);
}

/**
 * A command that wrote nothing and exited with ssh's own code is not told from
 * it.
 */
export function endedAsSshDoes(result: ExecResult): boolean {
	return result.code === SSH_FAILED && result.stdout.byteLength === 0;
}

export function saysHostKeyChanged(said: string): boolean {
	return /remote host identification has changed|host key .* has changed/iu.test(
		said,
	);
}

/**
 * A remote command may exit as ssh does, so what is recognised on stderr
 * decides as well. Erring that way reports a strange remote exit status as one,
 * which is true.
 */
export function clientFailure(
	host: string,
	result: ExecResult,
): NamedFailure | undefined {
	if (!endedAsSshDoes(result)) return undefined;
	const stderr = result.stderr.toString("utf8");
	if (stderr.trim().length === 0) return undefined;
	const refused = configRejectedFailure(host, result.code, stderr);
	if (refused !== undefined) return refused;
	const text = stderr.toLowerCase();
	if (
		text.includes("permission denied") ||
		text.includes("no supported authentication") ||
		text.includes("too many authentication failures")
	) {
		return unauthenticatedFailure(host);
	}
	// The changed key first: ssh ends both with "Host key verification
	// failed", and a changed key must never read as a new host.
	if (saysHostKeyChanged(stderr)) {
		return hostKeyChangedFailure(host);
	}
	if (text.includes("host key verification failed")) {
		return hostKeyFailure(host);
	}
	return unreachableFailure(host, stderr);
}
