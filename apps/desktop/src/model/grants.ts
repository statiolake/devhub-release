import { isOneOf } from "./oneOf.js";
import { ASIDES_NAME } from "./aside.js";
import { joined } from "./japaneseSpacing.js";
import type { VerbCaller } from "./verbCards.js";

/** Two grants another one's words name. */
const TYPE_LABEL = "文字を打つ";
const RUN_LABEL = "確かめずに実行する";
/** Of whose secrets an approval is remembered: what the person wrote in their settings, and nothing else. */
const REMEMBERED_OF =
  "マスターが設定の [secrets] remember_until_quit に書いた出どころのもの";
/** Whose word each login or secret typed into a page is, whatever was granted (`Credentials.approve`). */
export const EACH_FILL = `入力のたびにマスターが承認する。例外は${REMEMBERED_OF}だけで、同じエージェントが同じ項目を同じオリジンに入れる承認を、長くても DevHub を終えるまで覚える`;
/** Whose word each secret handed to a command is, whatever was granted (`Credentials.approveProgram`). */
export const EACH_HANDED = `渡すたびにマスターが承認する。例外は渡す参照がすべて、${REMEMBERED_OF}のときだけで、同じエージェントが同じ参照を同じマシンとフォルダの同じコマンド（引数まで）に渡す承認を、長くても DevHub を終えるまで覚える`;
/** Whose word each use of ssh is, whatever was granted (`Credentials.approveSsh`). */
export const EACH_SSH =
  "使うたびにマスターが承認するか入力する。例外は鍵での署名で、マスターがその質問で「DevHub を終えるまで」を選んだときだけ、同じエージェントが同じ鍵で同じホストに接続する承認を、長くても DevHub を終えるまで覚える";

/** What an Agent refused for want of a grant does (`grantRefusal`), as it is told beforehand. */
export const ASK_AS_REFUSED =
  "断りの言葉のとおりマスターに一度、メンバーならエスカレーションで頼み、繰り返さず";

/** What a terminal takes that is typed: none of it without `type`. */
export const ALL_TYPING = "文字もキーもコマンドも";

/** Whose screens are read without `read`. */
export const OWN_SCREENS_READ = "自分で開いたペーンと任されたペーンは読める";

export const LEADER_ASKS =
  "リーダーが自分のメンバーに聞くのに、この許可はいらない";

/** What a question on the side costs, wherever it is allowed. */
export const ASK_COST =
  "答えるたびに相手の会話全体を読み直し、相手のプランか API キーを使う";

/**
 * The grants: what a holder is allowed, as independent checks, each on or
 * off for that holder alone. One list, with its words, its order, its list
 * operations and its refusals; who holds what is `GrantStore`
 * (`model/grantStore.ts`). An Agent holds the browser's grants and the ones
 * beside them; a terminal holds what it lets Agents do with it.
 *
 * What one Agent may do with its Workspace's built-in browser
 * (`docs/browser.md`, "What an Agent may do") — the one list the status
 * bar's popup, the phone's sheet, the commands, `[browser] agent_access`,
 * `devhub --tell agent-access`, `browser status` and the Agents' refusals
 * say them from.
 *
 * - `full_session`: the full-session container (DevHub's kept profile, the
 *   person's sign-ins) — its tabs and its cookies.
 * - `private`: the Agent's own secret containers (`<agent>:<name>`, each an
 *   in-memory profile of its own).
 * - `send_files`: a file the Agent names for a page is sent without the
 *   person confirming it, from inside the Workspace's folder only. Without
 *   it the person confirms each one.
 * - `receive_files`: its counterpart for downloads. A download the Agent's
 *   page starts is saved in the Workspace's `.devhub/downloads` without the
 *   person being asked whether its site may download (still told to the
 *   Agent, logged, and said to the person). Without it the person is asked
 *   in the pane, as for their own. A site the person refused for
 *   good stays refused.
 * - `fill_logins`: the Agent may ask DevHub to fill a login (or a secret
 *   of `[secrets] for_agents`) into its page (`browser fill-login`,
 *   `fill-secret`; `docs/secrets.md`, "Logins in the browser"). Each fill
 *   is still approved by the person; the grant is only whether the Agent
 *   may ask at all. Without it the verbs are there and say so
 *   (`fillLoginsRefusal`).
 *
 * Beside them, the Agent's grants that are not the browser's (`PROGRAM_GRANTS`;
 * `docs/decisions/secrets.md`, record 2): one list with them, in the same
 * status bar item, command family, `devhub --tell agent-access` and
 * refusals, the browser ones a group of it (`GRANT_GROUPS`). Only the
 * browser's are in `BROWSER_GRANTS`, `[browser] agent_access` and the
 * phone's sheet; the others are each their own table's `agent_access`
 * (`docs/decisions/secrets.md`, record 8). An Agent holds all of them
 * together as the settings are now (`defaultGrants`), but for what the person
 * gave or took on it (record 24).
 *
 * - `secrets_for_programs`: the Agent may ask DevHub to hand a secret of
 *   `[secrets] for_agents` to a program it runs (`devhub --tell secrets
 *   exec`, its environment or stdin). Each use is
 *   still approved by the person; the grant is only whether it may ask.
 *   Every Agent starts at `[secrets] agent_access` (none by default), as
 *   the browser's start at `[browser] agent_access`; the person's checks
 *   are kept nowhere. Without it the verb is there and says so
 *   (`secretsForProgramsRefusal`).
 * - `ssh`: the Agent's ssh may ask DevHub for what it needs to log in
 *   (`SSH_GRANTS`; `docs/decisions/secrets.md`, record 14): a signature
 *   with a key DevHub holds or one the person's own ssh-agent holds, a
 *   password or passphrase (remembered, or typed by the person), a new
 *   host's key accepted. Each use is still the person's to approve or
 *   answer; the grant is only whether it may ask. Every Agent starts at
 *   `[ssh] agent_access` (none by default). Without it every such request
 *   is refused and says so (`sshRefusal`, and each listed key's comment,
 *   `SSH_GRANT_OFF_COMMENT`).
 *
 * - `ask_agents`: the Agent may ask another Agent on the side (`devhub
 *   --tell agent ask`; `ASK_GRANTS`): the answer reads that Agent's whole
 *   conversation again, on that Agent's plan or key. The leader asks its own
 *   members without it (`docs/orchestrator.md`, "The person's permission").
 *   Every Agent starts at `[agents] agent_access` (none by default). Without
 *   it the verb is there and says so (`askAgentsRefusal`).
 *
 * The browser is the Agent's to use at all with `full_session` or
 * `private` (`usesBrowser`); a folder's local-files container is in reach
 * with either, since it holds nobody's sign-in. With neither, every verb
 * but `status` and `log` is refused, a CDP connection is closed, a script
 * stops. It is about Agents only: the person opens any container whatever
 * an Agent holds.
 *
 * The same list holds what a **terminal** lets Agents do with it
 * (`TERMINAL_GRANTS`, the group ターミナル; `docs/terminal-permission.md`,
 * `docs/decisions/layout.md`, "A terminal's grants"): the same words,
 * list operations, store (`GrantStore`), status item and Settings group,
 * with a terminal as the holder instead of an Agent, since what is guarded
 * there is the terminal, from anyone but the person (an Agent, a `devhub`
 * run outside DevHub, which is no Agent to hold a grant). They start at
 * `[terminal] agent_access`. What each lets through is
 * `model/terminalAccess.ts`.
 *
 * - `read`: what the terminal shows may be read (`term capture`, `term
 *   wait`).
 * - `type`: text and keys that only edit or move may be written to it;
 *   what runs something asks the person first. Without it nothing is
 *   written at all.
 * - `run`: what runs something (Return, a control key, a command) is
 *   written without the person being asked. It does nothing without
 *   `type`.
 */

import { AGENT_DOWNLOADS } from "./browserFiles.js";
import type { grantToggleName } from "./commands.js";

/** The name of the browser session that keeps the person's sign-ins. */
export const FULL_SESSION_LABEL = "Full Session";

/** Where the files an Agent sends unasked come from (`send_files`). */
export const SENT_FROM = "ワークスペースのフォルダの中からだけ";
/** The sites `receive_files` does not reach. */
export const NOT_RECEIVED_FROM = "マスターがいつも拒否すると決めたサイトは除く";

/** What never reaches the one who asked for a secret to be used; `whom` is that one. */
export const valueUnseen = (whom: string): string => `値は${whom}に渡らない`;

/** The browsers an Agent brings of its own, none of which it uses for DevHub's. */
export const OWN_BROWSERS = "Playwright・puppeteer・ヘッドレスブラウザ";

/** What an Agent does not do for want of a browser: it has DevHub's. */
export const NO_OWN_BROWSER = `${OWN_BROWSERS}を入れたり使ったり、自前のブラウザを起動するスクリプトを書いたりしない`;

/** The grants that each give a kind of container (`inReach`). */
const CONTAINER_GRANTS = ["full_session", "private"] as const;

/** The grants, in the order the popup offers them. */
export const BROWSER_GRANTS = [
  ...CONTAINER_GRANTS,
  "send_files",
  "receive_files",
  "fill_logins",
] as const;
export type BrowserGrant = (typeof BROWSER_GRANTS)[number];

/** The Agent's grants that are not the browser's, in the order the popup offers them. */
export const PROGRAM_GRANTS = ["secrets_for_programs"] as const;
export type ProgramGrant = (typeof PROGRAM_GRANTS)[number];

/** The Agent's grant for its ssh, which starts at `[ssh] agent_access`. */
export const SSH_GRANTS = ["ssh"] as const;
export type SshGrant = (typeof SSH_GRANTS)[number];

/** The Agent's grant to ask other Agents, which starts at `[agents] agent_access`. */
export const ASK_GRANTS = ["ask_agents"] as const;
export type AskGrant = (typeof ASK_GRANTS)[number];

/** Every grant of an Agent: the browser's, then the others. */
export const AGENT_GRANTS = [
  ...BROWSER_GRANTS,
  ...PROGRAM_GRANTS,
  ...SSH_GRANTS,
  ...ASK_GRANTS,
] as const;
export type AgentGrant = BrowserGrant | ProgramGrant | SshGrant | AskGrant;

/** A grant turned on or off. */
export interface AgentGrantSetting {
  readonly grant: AgentGrant;
  readonly on: boolean;
}

/** What a terminal lets Agents do with it, in the order its card offers them. */
export const TERMINAL_GRANTS = ["read", "type", "run"] as const;
export type TerminalGrant = (typeof TERMINAL_GRANTS)[number];

/**
 * What a terminal starts with unless `[terminal] agent_access` says: read
 * and typed into, and the person asked before anything runs.
 */
export const DEFAULT_TERMINAL_GRANTS: readonly TerminalGrant[] = [
  "read",
  "type",
];

/** Every grant of the one list: an Agent's, then a terminal's. */
export const GRANTS = [...AGENT_GRANTS, ...TERMINAL_GRANTS] as const;
export type Grant = AgentGrant | TerminalGrant;

/**
 * The groups of the one list, in the cards' order, with their heading. An
 * terminal holds the last, ターミナル; an Agent, the others.
 */
export const GRANT_GROUPS = [
  { group: "browser", label: "ブラウザ" },
  { group: "programs", label: "コマンドと SSH" },
  { group: "agents", label: "ほかのエージェント" },
  { group: "terminal", label: "ターミナル" },
] as const;
export type GrantGroup = (typeof GRANT_GROUPS)[number]["group"];

/**
 * The grants the phone's sheet sets (`setAgentAccess`): the containers, as
 * the phone could before grants were per Agent. Sending files without the
 * person confirming, receiving them without being asked, and asking for
 * logins to be filled are set on the desktop only: the phone gives no Agent
 * more than it could before.
 */
export const PHONE_BROWSER_GRANTS: readonly BrowserGrant[] = [
  "full_session",
  "private",
];

interface GrantWords {
  readonly group: GrantGroup;
  readonly label: string;
  /** Its word in a line of grants (`grantsWord`). */
  readonly short: string;
  /** What it lets the Agent do, as the person reads it. */
  readonly hint: string;
  /** The same, as the Agent reads it (`browser status`). */
  readonly reach: string;
}

interface AgentGrantWords {
  /** Its label in the English name of the command that toggles it (`grantCommand`). */
  readonly english: string;
}

/** What each grant says, to the person (`hint`) and to an Agent (`reach`). */
const WORDS: Readonly<
  Record<AgentGrant, GrantWords & AgentGrantWords> &
    Record<TerminalGrant, GrantWords>
> = {
  full_session: {
    group: "browser",
    label: FULL_SESSION_LABEL,
    english: FULL_SESSION_LABEL,
    short: "Full",
    hint: `${FULL_SESSION_LABEL}（あなたのサインインを保つプロファイル）のタブとクッキーを使える。`,
    reach: `${FULL_SESSION_LABEL}（マスターのサインインを保つプロファイル）のタブとクッキー`,
  },
  private: {
    group: "browser",
    label: "プライベート",
    english: "Private",
    short: "プライベート",
    hint: "自分のプライベートコンテナ（それぞれ保存されない別のプロファイル）のタブを使える。",
    reach: "自分のプライベートコンテナ（<自分>:<名前>）のタブ",
  },
  send_files: {
    group: "browser",
    label: "ファイルを確かめずに送る",
    english: "Send Files Without Confirming",
    short: "送信",
    hint: "ページに送るファイルを、あなたが確かめずに送る。送れるのはワークスペースのフォルダの中のファイルだけ。外すと毎回あなたが確かめる。",
    reach: `ページに送るファイルはマスターが確かめずに送られる（${SENT_FROM}）`,
  },
  receive_files: {
    group: "browser",
    label: "ファイルを確かめずに受け取る",
    english: "Receive Files Without Confirming",
    short: "受信",
    hint: `ページからのダウンロードを、あなたに聞かずにワークスペースの ${AGENT_DOWNLOADS} に保存する。保存したことは通知とログに残る。外すと、あなたが許可するまで保存しない（いつも許可するか拒否すると決めたサイトは聞かない）。`,
    reach: `ページからのダウンロードはマスターに聞かずにワークスペースの ${AGENT_DOWNLOADS} に保存される（${NOT_RECEIVED_FROM}）`,
  },
  fill_logins: {
    group: "browser",
    label: "ログイン情報を入力する",
    english: "Fill Logins",
    short: "ログイン",
    hint: `ページのログインフォームに、DevHub が登録済みのログイン情報（ID とパスワード）を入力するよう頼める。入力のたびにあなたが承認する（Touch ID か、ダイアログのボタン）。設定の [secrets] remember_until_quit に書いた出どころのものだけは、同じエージェント・項目・オリジンへの承認を、長くても DevHub を終えるまで覚える。${valueUnseen("エージェント")}。`,
    reach: `ページのログインフォームへのログイン情報の入力を頼める（browser logins、fill-login、fill-secret。${EACH_FILL}。${valueUnseen("エージェント")}）`,
  },
  secrets_for_programs: {
    group: "programs",
    label: "コマンドにシークレットを渡す",
    english: "Pass Secrets to Commands",
    short: "シークレット",
    hint: "エージェントが実行するコマンドに、エージェントに使わせると決めたシークレットを環境変数か標準入力で渡すよう頼める。渡すたびにあなたが承認する（Touch ID か、会話のカードのボタン）。渡す参照がすべて設定の [secrets] remember_until_quit に書いた出どころのものなら、同じエージェント・参照・コマンド（引数まで）・マシン・フォルダの承認を、長くても DevHub を終えるまで覚える。コマンドの出力はマスクしてエージェントに返す。",
    reach: `実行するコマンドに [secrets] for_agents のシークレットを環境変数か標準入力で渡すよう頼める（secrets exec。${EACH_HANDED}。出力はマスクされて返る）`,
  },
  ssh: {
    group: "programs",
    label: "SSH を使う",
    english: "Use SSH",
    short: "SSH",
    hint: "エージェントの ssh（ssh 経由の git も）が、DevHub の鍵（[[ssh.keys]]）やあなたの ssh-agent（1Password など）の鍵での署名、パスワードやパスフレーズ、新しいホストの鍵の確認を DevHub に頼める。使うたびに、エージェントの会話のカードであなたが承認するか入力する。鍵での署名だけは、そのカードで「DevHub を終えるまで」を選べば、同じエージェント・鍵・ホストの承認を、長くても DevHub を終えるまで覚える。外すと、エージェントの ssh には何も渡さない。",
    reach: `ssh（ssh 経由の git も）が、DevHub の鍵やマスターの ssh-agent の鍵での署名、パスワード、パスフレーズ、新しいホスト鍵の確認を DevHub に頼める（${EACH_SSH}）`,
  },
  ask_agents: {
    group: "agents",
    label: "ほかのエージェントに横で聞く",
    english: "Ask Other Agents on the Side",
    short: ASIDES_NAME,
    hint: `ほかのエージェントの会話について、その番を止めずに横で質問できる（/btw と同じ）。${ASK_COST}。${LEADER_ASKS}。`,
    reach: `ほかのエージェントの会話について横で聞ける（agent ask。${LEADER_ASKS}）`,
  },
  read: {
    group: "terminal",
    label: "画面を読む",
    short: "読む",
    hint: "ターミナルの画面をエージェントが読める。外すと、エージェントが読めるのは自分で開いたターミナルと、あなたが任せたターミナルだけ。",
    reach: "画面を読める（term capture、term wait）",
  },
  type: {
    group: "terminal",
    label: TYPE_LABEL,
    short: "入力",
    hint: `ターミナルにエージェントが文字を打てる。実行するもの（Enter、制御キー、コマンド）は、エージェントが自分で開いたペーンと、あなたが任せたペーンのほかでは毎回あなたに確かめる。外すと何も書き込めない（${ALL_TYPING}。「${RUN_LABEL}」が付いていても）。`,
    reach:
      "文字を打てる。実行するもの（Return、制御キー、コマンド）はまずマスターに確かめる（マスターが任せたペーンでは確かめない）",
  },
  run: {
    group: "terminal",
    label: RUN_LABEL,
    short: "実行",
    hint: `エージェントが、あなたに確かめずに実行できる（Enter、制御キー、コマンド）。「${TYPE_LABEL}」がなければ効かない。`,
    reach:
      "実行するもの（Return、制御キー、コマンド）もマスターに確かめずに打てる",
  },
};

/**
 * The status bar's item with a holder's checks, as the person is told it: an
 * Agent's, whose mark is the browser's, and a terminal's.
 */
export const AGENT_GRANTS_ITEM = "許可の項目";
export const TERMINAL_GRANTS_ITEM = "ターミナルの項目";

/** One grant with its words. */
export interface GrantEntry<G extends Grant = Grant> extends GrantWords {
  readonly grant: G;
}

/** Every grant with its words, in the cards' order: an Agent's, then a terminal's. */
export const GRANT_LIST: readonly GrantEntry[] = GRANTS.map((grant) => ({
  grant,
  ...WORDS[grant],
}));

/** Every grant of an Agent with its words, in the popup's order. */
export const AGENT_GRANT_LIST: readonly (GrantEntry<AgentGrant> &
  AgentGrantWords)[] = AGENT_GRANTS.map((grant) => ({
  grant,
  ...WORDS[grant],
}));

/** Every grant of a terminal with its words, in its card's order. */
export const TERMINAL_GRANT_LIST: readonly GrantEntry<TerminalGrant>[] =
  TERMINAL_GRANTS.map((grant) => ({ grant, ...WORDS[grant] }));

/** A grant's label: `プライベート`. */
export function grantLabel(grant: Grant): string {
  return WORDS[grant].label;
}

/** What a grant lets through, as an Agent reads it. */
export function grantReach(grant: Grant): string {
  return WORDS[grant].reach;
}

export function isBrowserGrant(value: unknown): value is BrowserGrant {
  return typeof value === "string" && isOneOf(BROWSER_GRANTS, value);
}

/** What a holder of grants holds, and which of them are the person's word on it. */
export interface HeldGrants<G extends Grant = Grant> {
  /** The grants it holds. */
  readonly on: readonly G[];
  /**
   * The grants the person gave or took on this holder itself; every other is
   * as the settings say.
   */
  readonly here: readonly G[];
}

/** Whose word `grant` is, beside it in the card; undefined for one the settings do not give. */
export function grantOrigin(
  grant: Grant,
  held: HeldGrants,
): string | undefined {
  const on = held.on.includes(grant);
  if (held.here.includes(grant)) return on ? "ここで許可" : "ここで外した";
  return on ? "設定から" : undefined;
}

/** Whose word the grants are, in one sentence without its 。. */
export function grantsOrigin(held: HeldGrants): string {
  if (held.here.length === 0) return "どれも設定のとおり";
  const said = held.here.map(
    (grant) =>
      `「${WORDS[grant].label}」を${held.on.includes(grant) ? "許可" : "外した"}`,
  );
  return `ここで変えたもの: ${said.join("、")}。ほかは設定のとおり`;
}

/**
 * What the settings let every Agent do: the `agent_access` of `[browser]`,
 * `[secrets]`, `[ssh]` and `[agents]`, as one list. What the person gave or
 * took on an Agent itself is over it (`GrantStore`).
 */
export function defaultGrants(
  browser: readonly BrowserGrant[],
  programs: readonly ProgramGrant[],
  ssh: readonly SshGrant[],
  asks: readonly AskGrant[],
): readonly AgentGrant[] {
  return grantsOf<AgentGrant>([...browser, ...programs, ...ssh, ...asks]);
}

export function isTerminalGrant(grant: Grant): grant is TerminalGrant {
  return isOneOf(TERMINAL_GRANTS, grant);
}

export function isAgentGrant(value: unknown): value is AgentGrant {
  return typeof value === "string" && isOneOf(AGENT_GRANTS, value);
}

/** Grants as one list: in `GRANTS`' order, each once. */
export function grantsOf<G extends Grant>(list: Iterable<G>): readonly G[] {
  const given = new Set<Grant>(list);
  return GRANTS.filter((grant) => given.has(grant)) as unknown as readonly G[];
}

/** `grants` with `grant` checked (`on`) or not. */
export function withGrant<G extends Grant>(
  grants: readonly G[],
  grant: G,
  on: boolean,
): readonly G[] {
  return grantsOf(
    on ? [...grants, grant] : grants.filter((one) => one !== grant),
  );
}

/** Whether the Agent may act in the browser at all: a container of some kind is its. */
export function usesBrowser(grants: readonly AgentGrant[]): boolean {
  return CONTAINER_GRANTS.some((grant) => grants.includes(grant));
}

/**
 * Whether going from `before` to `after` takes something away that a
 * connection made before may hold (a tab of a container now out of reach):
 * its CDP connections close.
 */
export function narrowed(
  before: readonly AgentGrant[],
  after: readonly AgentGrant[],
): boolean {
  return CONTAINER_GRANTS.some(
    (grant) => before.includes(grant) && !after.includes(grant),
  );
}

/**
 * The grants in the status bar's item: `許可` with how many are on, or
 * `許可なし`. It is as short with every grant on as with one, so the item
 * never takes the bar's room and never leaves it for want of room; which
 * ones are on is the item's tooltip (`grantsLine`) and its card.
 */
export function grantsSummary(grants: readonly Grant[]): {
  readonly text: string;
  readonly count?: number;
} {
  return grants.length === 0
    ? { text: "許可なし" }
    : { text: "許可", count: grants.length };
}

/** What `pane list` puts before a terminal's grants (`grantsWord`). */
export const ACCESS_COLUMN = "許可";

/**
 * The grants in a line of a listing an Agent reads (`pane list`), each by
 * its short word: `Full・プライベート`, `読む・入力`, `オフ`.
 */
export function grantsWord(grants: readonly Grant[]): string {
  return grants.length === 0
    ? "オフ"
    : grants.map((grant) => WORDS[grant].short).join("・");
}

/**
 * The command that checks or unchecks a grant for the selected Agent:
 * `browser_access_<grant>` for the browser's, `agent_access_<grant>` for
 * the others.
 */
export function grantCommand(grant: AgentGrant): string {
  return `${WORDS[grant].group === "browser" ? "browser" : "agent"}_access_${grant}`;
}

/** What the Agent reaches in the browser, as `browser status` says it. */
export function browserReach(grants: readonly AgentGrant[]): string {
  if (!usesBrowser(grants))
    return "何もない（status と log 以外の動詞はすべて断られる）";
  return grants
    .filter((grant) => WORDS[grant].group === "browser")
    .map((grant) => WORDS[grant].reach)
    .join("。");
}

/** What the Agent may do beyond the browser, as `agent-access` says it. */
export function programReach(grants: readonly AgentGrant[]): string {
  const given = grants.filter((grant) => WORDS[grant].group !== "browser");
  return given.length === 0
    ? "なし"
    : given.map((grant) => WORDS[grant].reach).join("。");
}

/** What the grants are, as the person reads them in one line: `プライベート`, `なし`. */
export function grantsLine(grants: readonly Grant[]): string {
  return grants.length === 0
    ? "なし"
    : grants.map((grant) => WORDS[grant].label).join("・");
}

/** A `without`: what it can go on with as `how` says, and what to report. */
export const goesOn = (how: string): string =>
  `${how}進められることを進め、できなかったこと`;

/** What a refusal for want of a grant says of its own (`grantRefusal`). */
export interface MissingGrant {
  /** Which grant is lacking and what was not done for it: one sentence, without its 。. */
  readonly lacking: string;
  /** What a grant is set for, each on its own: `許可はターミナルごとで、`; empty, a default of the settings. */
  readonly scope: string;
  /** The other way round it is not to take: `別の方法で…届こうとせず、`; empty when there is none. */
  readonly noOther: string;
  /** The words to pass on to the person as they are: what to allow, and where they check it. */
  readonly words: string;
  /** What to do when it cannot ask: what to go on with, and what to report. */
  readonly without: string;
  /** What holds besides: once it is granted, or without it. */
  readonly besides?: string;
}

/**
 * Every refusal for want of a grant, whosever the grant is (an Agent's, a
 * terminal's, the default a new terminal starts with), in one order: which
 * grant is lacking and what was not done, that the person alone gives it,
 * that it is asked for once and not retried or got around, the words to
 * pass on, and what to do when it cannot ask. The words are the person's
 * to read: they name DevHub's own UI, never a CLI form.
 */
export function grantRefusal(of: MissingGrant): string {
  return `${of.lacking}。${of.scope}決めるのはマスターだけです。繰り返さず、${of.noOther}マスターに一度こう頼み、許可されてから続けてください: 「${of.words}」頼めないとき（タスクのメンバーはエスカレーションで頼む）は、${of.without}を報告に書いてください。${of.besides ?? ""}`;
}

/** The item told apart from the bar's others: its mark is the browser's. */
const ITEM_BY_ITS_MARK = `${AGENT_GRANTS_ITEM}（ブラウザの印の項目）`;

/** Where the person gives the Agent called `whose` a grant: 「あなた」, 「そのエージェント」. */
export const whereGranted = (whose: string): string =>
  `${whose}のペーンのステータスバーの${ITEM_BY_ITS_MARK}`;

/**
 * The words that ask the person to check one of `grants` for Agent
 * `agent`: `allow` is what it is let do.
 */
function agentGrantWords(
  agent: string,
  grants: readonly [AgentGrant, ...AgentGrant[]],
  toggle: typeof grantToggleName,
  allow = `${WORDS[grants[0]].label}こと`,
): string {
  const labels = labelsOf(grants);
  return `${joined(`${agent} に`, allow)}を許可してください: ${agent} のペーンを選び、ステータスバー右の${ITEM_BY_ITS_MARK}で${labels}にチェックを付けます（コマンドラインの「${toggle(grants[0])}」でも）。`;
}

/** What an Agent's grants are set for. */
export const PER_AGENT = "許可はエージェントごとで、";

/** What a grant of asking for a secret leaves the person: `each` (`EACH_FILL`, `EACH_HANDED`, `EACH_SSH`). */
const stillApproved = (each: string): string => `許可されても、${each}。`;

/** Which grant an Agent's refusal is for want of, up to what was not done. */
function lacks(agent: string, grant: AgentGrant): string {
  return `このエージェント（${agent}）には「${WORDS[grant].label}」の許可がないため、`;
}

/**
 * The refusal of `browser logins`, `fill-login` and `fill-secret` for want
 * of `fill_logins` (`docs/decisions/secrets.md`, record 1, "The grant").
 */
export function fillLoginsRefusal(
  agent: string,
  toggle: typeof grantToggleName,
): string {
  return grantRefusal({
    lacking: `${lacks(agent, "fill_logins")}ログイン情報を入力しませんでした`,
    scope: PER_AGENT,
    noOther: "ほかのブラウザで代わりにログインしようとせず、",
    words: agentGrantWords(agent, ["fill_logins"], toggle),
    without: goesOn("ログインせずに"),
    besides: stillApproved(EACH_FILL),
  });
}

/** What became of a command whose secret was not handed over: said by every refusal of it. */
export const SECRET_NOT_HANDED = "渡しませんでした（何も実行していません）";

/**
 * The refusal of `secrets exec` for want of `secrets_for_programs`
 * (`docs/decisions/secrets.md`, record 2, "Refusals"). `what` is what was
 * not handed over: the references, as the Agent named them.
 */
export function secretsForProgramsRefusal(
  agent: string,
  what: string,
  toggle: typeof grantToggleName,
): string {
  return grantRefusal({
    lacking: `${lacks(agent, "secrets_for_programs")}${what} を${SECRET_NOT_HANDED}`,
    scope: PER_AGENT,
    noOther: "値を別の方法で手に入れようとせず、",
    words: agentGrantWords(agent, ["secrets_for_programs"], toggle),
    without: goesOn("シークレットを使わずに"),
    besides: stillApproved(EACH_HANDED),
  });
}

/**
 * The refusal of an Agent's ssh request for want of `ssh`
 * (`docs/decisions/secrets.md`, record 14). `what` is what ssh asked for,
 * as a noun: `ssh://host のユーザー alice のパスワード`.
 */
export function sshRefusal(
  agent: string,
  what: string,
  toggle: typeof grantToggleName,
): string {
  return grantRefusal({
    lacking: `${lacks(agent, "ssh")}${what}には応じませんでした（ssh には何も渡していません）`,
    scope: PER_AGENT,
    noOther: "別の鍵やエージェントのソケットを探して代わりに使おうとせず、",
    words: agentGrantWords(agent, ["ssh"], toggle),
    without: goesOn("SSH を使わずに"),
    besides: stillApproved(EACH_SSH),
  });
}

/**
 * Whether `who` may ask another Agent on the side: the person always, the
 * leader of an Agent it leads (`led`), which it reads and writes to as it is,
 * and any other with `ask_agents` among its `grants`.
 */
export function mayAskAside(
  who: VerbCaller,
  led: boolean,
  grants: readonly AgentGrant[],
): boolean {
  return (
    who === "person" ||
    (who === "leader" && led) ||
    grants.includes("ask_agents")
  );
}

/** The refusal of `agent ask` of `other` for want of `ask_agents`. */
export function askAgentsRefusal(
  agent: string,
  other: string,
  toggle: typeof grantToggleName,
): string {
  return grantRefusal({
    lacking: `${lacks(agent, "ask_agents")}${other} には何も聞いていません（許可なしで聞けるのは、リーダーが自分のメンバーに聞くときだけです）`,
    scope: PER_AGENT,
    noOther: "",
    words: agentGrantWords(agent, ["ask_agents"], toggle),
    without: "聞かずに進められることを進め、確かめられなかったこと",
    besides:
      "許可がなくても、会話は agent read で読め、本人には agent send で聞けます。",
  });
}

/** How `SSH_GRANT_OFF_COMMENT` begins, which the skill quotes to the Agent. */
export const SSH_GRANT_OFF_SAYS = `DevHub: this Agent has no "${WORDS.ssh.short}" grant`;

/**
 * What a key is listed as to an Agent without `ssh`: ssh prints a key's
 * comment when its signature is refused (`signing failed for … "<comment>"
 * from agent: agent refused operation`), the one place the agent protocol
 * lets a refusal be read. ASCII: ssh escapes anything else it prints
 * outside a UTF-8 locale.
 */
export const SSH_GRANT_OFF_COMMENT = `${SSH_GRANT_OFF_SAYS}, so DevHub signs nothing for it. Ask the person once to check "${WORDS.ssh.label}" in this Agent's permissions (status bar), then run it again. Do not retry or look for another key or agent socket`;

/**
 * The refusal an Agent gets for want of `needed` in the browser (or of any
 * container grant, when it names none), never to be got around with a
 * browser of its own. `toggle` is how the person checks a grant: the
 * command's label as the command line shows it.
 */
export function browserRefusal(
  agent: string,
  needed: BrowserGrant | undefined,
  toggle: typeof grantToggleName,
): string {
  const asked: readonly [BrowserGrant, ...BrowserGrant[]] =
    needed === undefined ? ["private", "full_session"] : [needed];
  const labels = labelsOf(asked);
  return grantRefusal({
    lacking: `このエージェント（${agent}）には DevHub のブラウザ${needed === undefined ? "" : `の${labels}`}が許可されていません`,
    scope: PER_AGENT,
    noOther: `自前のブラウザ（${OWN_BROWSERS}）に切り替えず、`,
    words: agentGrantWords(
      agent,
      asked,
      toggle,
      `DevHub のブラウザの${labels}`,
    ),
    without:
      "ブラウザなしで進められることを進め、ブラウザでできなかったこと（スクリーンショットなど）",
  });
}

/** The switches of any of `grants`, by the words on them. */
function labelsOf(grants: readonly AgentGrant[]): string {
  return grants.map((grant) => `「${WORDS[grant].label}」`).join("か");
}
