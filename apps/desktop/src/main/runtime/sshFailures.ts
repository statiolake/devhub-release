/**
 * What an ssh that failed means, in the words the person and whoever asked
 * are told (`clientFailure` reads which it is), and the failures DevHub
 * itself makes of a host it could not open.
 *
 * The rule under all of it: what ssh said is never rounded to "cannot reach".
 * A refused key, a config DevHub's ssh does not take, a new host's key and a
 * changed one each have something else for the person to do.
 */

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

/**
 * The sentence a host DevHub cannot log into gets, composed once.
 *
 * One sentence in one place: git, terminals, Agents and the Editor all meet
 * it, and a reader who meets it in two wordings takes them for two problems.
 */
export function unauthenticatedFailure(
	host: string,
	platform: NodeJS.Platform = process.platform,
): NamedFailure {
	// DevHub's ssh has no pane to prompt in: what it is asked goes to
	// DevHub's askpass, which asks the person only while they wait on the
	// opening (`docs/secrets.md`, "SSH"). So what changes this is a key, a
	// password or passphrase given to DevHub, or the Workspace opened again
	// and the question answered, each a thing a person does.
	//
	// On a Mac, first the other reason, which is DevHub's own: its ssh is
	// upstream OpenSSH, which cannot read a key's passphrase from the macOS
	// Keychain as Apple's `UseKeychain` does. A key that is on the host and
	// in the Keychain but not in the agent — the usual state after a login,
	// before a Terminal ssh has added it — is refused, and `ssh-copy-id`
	// would be the wrong advice for it. Said on every Mac, since nothing
	// DevHub reads tells which host's key that is.
	const keychain =
		platform === "darwin"
			? `${host} 用の鍵がすでに登録済みで、パスフレーズを macOS のキーチェーンに保存している場合、` +
				"DevHub の ssh はキーチェーンから読めません。" +
				"/usr/bin/ssh-add --apple-use-keychain ~/.ssh/<鍵>（またはログインのたびに " +
				"/usr/bin/ssh-add --apple-load-keychain）で鍵をエージェントに読み込み、" +
				"ワークスペースを開き直してください。そうでなければ、"
			: "";
	return failureSaying(
		"workspace_unavailable",
		`パスワードなしでは ${host} でコマンドを実行できません。${keychain}` +
			`${host} 用の鍵を登録し（ssh-copy-id ${host}）、ワークスペースを開き直してください。` +
			"パスワードや鍵のパスフレーズで入るホストなら、DevHub に預けることもできます: " +
			`${SECRETS_PAGE}で、パスワードはサイト ssh://<HostName> のログインとして、鍵のパスフレーズはその鍵のファイルのものとして登録します。` +
			"鍵そのものを預けるなら設定の [[ssh.keys]]、1Password など SSH_AUTH_SOCK と別の ssh-agent にある鍵は ~/.ssh/config のそのホストの IdentityAgent にそのソケットのパスです（docs/secrets.md の「SSH」）。預けたものが使われなかった理由（IdentityAgent のエージェントに届かなかったなど）は devhub --tell secrets log に出ます。",
	);
}

/**
 * What ssh says when the person's config does not parse for it
 * (`readconf.c`), each line `<file>[:] line N: …`: an unknown keyword (Apple's
 * `UseKeychain` above all), a key type, cipher, MAC or KEX it does not know.
 * Any of them is fatal: ssh ends with `terminating, N bad configuration
 * options` and exit 255.
 */
const CONFIG_REJECTED =
	/^(.+?):? line (\d+): (Bad configuration option: (\S+)|Bad key types '.*'\.?|Bad SSH2 .*)$/u;

const CONFIG_TERMINATING = /terminating, \d+ bad configuration options?/u;

/**
 * The person's ssh config, refused by DevHub's ssh: never "cannot reach".
 *
 * Read across all of stderr, not the line `programWhy` picks: through a `ProxyJump` the
 * jump's refusal is followed by `Connection closed by UNKNOWN port 65535`.
 * `UseKeychain` is told its exact fix (`IgnoreUnknown UseKeychain` as the
 * first line of `~/.ssh/config`: the option applies only to what comes after
 * it); anything else is quoted as ssh said it.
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
				"（Apple の ssh もこれを受け付けます）。それでも DevHub の ssh はキーチェーンから" +
				"パスフレーズを読めないので、鍵はエージェントに入れておいてください" +
				"（/usr/bin/ssh-add --apple-use-keychain ~/.ssh/<鍵>）。" +
				(rejected.length > 1
					? `ほかにも拒否されました: ${rejected.filter((line) => line !== keychain).join("; ")}。`
					: "")
			: `DevHub の ssh があなたの ssh の設定を受け付けなかったため、` +
				`${host} に接続しませんでした: ${rejected.length > 0 ? rejected.join("; ") : programWhy(stderr)}。` +
				"SSH のワークスペースは PATH の ssh ではなく、DevHub 自身の OpenSSH で動きます。";
	return failureSaying("workspace_unavailable", said);
}

/**
 * A host whose key is in no known_hosts, and was not accepted: the person
 * declined DevHub's question, or nobody was waiting to be asked.
 */
export function hostKeyFailure(host: string): NamedFailure {
	return failureSaying(
		"workspace_unavailable",
		`${host} のホスト鍵はまだ受け入れられていないため、接続しませんでした。` +
			"ワークスペースを開き直すと、DevHub が鍵の指紋を見せて受け入れるか尋ねます" +
			`（ターミナルで ssh ${host} を実行して受け入れることもできます）。`,
	);
}

/** What a changed host key may mean, wherever the person is told of one. */
export const HOST_KEY_CHANGED_MEANS =
	"初めてのホストではありません: 前に接続したときとは別の鍵を、同じ名前のマシンが出しています。" +
	"ホストを作り直した、OS を入れ直した、管理者が鍵を替えたときに起きますが、" +
	"別のマシンが間に入って成りすましているとき（中間者攻撃）にも同じことが起きます。";

/** How the person finds out, and takes the new key of `host`. */
export const hostKeyChangedSteps = (host: string): string =>
	"ホストの管理者に鍵を替えたか確かめ、替えたと分かったら、" +
	`ターミナルで ssh-keygen -R ${host} を実行して古い鍵を消し、ssh ${host} を実行して、` +
	"出てきた指紋が管理者の言うものと同じなら受け入れてください。" +
	"確かめられないうちは接続せず、パスワードも入力しないでください。";

/**
 * A host whose key is not the one known_hosts has: never a new host, and
 * never accepted by a button. What it may mean, and what to do.
 */
export function hostKeyChangedFailure(host: string): NamedFailure {
	return failureSaying(
		"workspace_unavailable",
		`${host} が出したホスト鍵が、known_hosts に記録されている鍵と違うため、接続しませんでした。` +
			`${HOST_KEY_CHANGED_MEANS}DevHub はこれを受け入れません。${hostKeyChangedSteps(host)}`,
	);
}

/** A connection given up: its Tailscale sign-in did not finish. */
export const signInUnfinished = (host: string): string =>
	`${host} への接続を中止しました: Tailscale のサインインが完了しませんでした。`;

/**
 * A Tailscale sign-in that did not finish, and what DevHub does next: nothing,
 * until the person says to — asking again is another prompt, every round.
 */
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

/**
 * An opening ssh had something to ask in (a password, a key's passphrase, a
 * new host's key) and nobody to ask: it was DevHub's own, or the person had
 * refused the question. Nothing is opened until they say to.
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
			"マスターが問いを断ったか、マスターが待っている接続ではないので尋ねていないか、鍵を読めませんでした (理由は devhub --tell secrets log にあります)。" +
			`「${CONNECT_LABEL}」(コマンドは retry_workspace) を押すのはマスターです。それまで${RETRY_CHANGES_NOTHING}。`,
	});
}

/** A host ssh could not reach: the network's, not a sign-in's. */
class UnreachableFailure extends NamedFailure {}

/**
 * Whether a failure is the way to the host — refused, timed out, unable to
 * answer — and not the sign-in's. An opening let go of is neither: nobody
 * is waiting on what it would say (`isCancelled`).
 */
export function isTransportFailure(failure: unknown): boolean {
	return (
		failure instanceof UnreachableFailure ||
		(failure instanceof PortFailure && !isCancellation(failure))
	);
}

export function unreachableFailure(host: string, stderr: string): NamedFailure {
	// Any link cut to its host: a connection of its own (the mux fallback's)
	// can meet a check, and a sign-in link is a one-time credential.
	const said = withoutLinks(programWhy(stderr));
	// The machine's own failure, by its code: what reads one as the machine
	// out of reach for now (an Agent's link, `machineFailed`) reads this.
	return new UnreachableFailure(
		withSummary(
			errorWireAt("machine_unavailable"),
			`${host} に到達できません${said.length === 0 ? "" : `: ${said}`}。`,
		),
	);
}

/**
 * ssh's own end, where a command's is not told from it: its exit code for a
 * failure of its own, with nothing answered.
 */
export function endedAsSshDoes(result: ExecResult): boolean {
	return result.code === SSH_FAILED && result.stdout.byteLength === 0;
}

/** Whether ssh says that a host's key is not the one `known_hosts` has for it. */
export function saysHostKeyChanged(said: string): boolean {
	return /remote host identification has changed|host key .* has changed/iu.test(
		said,
	);
}

/**
 * What ssh itself said went wrong, as opposed to what the command said.
 *
 * ssh exits 255 for its own failures, and a remote command may also exit 255,
 * so the code alone is not the test: the client's failures are the ones that
 * produced no output at all and wrote something recognisable to stderr. Getting
 * this wrong in the safe direction means a strange remote exit status is
 * reported as a strange remote exit status, which is true.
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
