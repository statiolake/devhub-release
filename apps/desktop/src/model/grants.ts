import { NOTHING_WITHOUT_GRANT } from "./sshWords.js";
import { isOneOf } from "./oneOf.js";
import { ASIDES_NAME } from "./aside.js";
import { joined } from "./japaneseSpacing.js";
import type { VerbCaller } from "./verbCards.js";

/** Two grants another one's words name. */
const TYPE_LABEL = "文字を打つ";
const RUN_LABEL = "確かめずに実行する";
/** Of whose secrets an approval is remembered: what the person wrote in their settings, and nothing else. */
const REMEMBERED_SOURCES =
  "設定の [secrets] remember_until_quit に書いた出どころのもの";
/** How long what is kept nowhere holds, and what the choice that keeps it begins with. */
export const UNTIL_QUIT = "DevHub を終えるまで";
export const GRANT_CHANGE_LASTS = UNTIL_QUIT;
export const ITS_OWN_WINS =
  "だけは、そのエージェントでの値がこの起動の間優先する";
const APPROVAL_KEPT = `承認を、長くても ${UNTIL_QUIT}覚える`;
/** Where a use of a secret is approved; `whose` conversation it is, with its の. */
export const approvedOn = (whose: string): string =>
  `${whose}会話に出る DevHub のカードのボタン、Mac なら続けて Touch ID`;
/** `approvedOn`'s place, as the person is told of it. */
export const ON_ITS_CARD = "エージェントの会話のカード";
/** The verb's ending is the sentence's. */
export const NO_OTHER_WAY = "値を別の方法で手に入れよう";
/** Whose word each login or secret typed into a page is, whatever was granted (`Credentials.approve`). */
const eachFill = (person: string, how = ""): string =>
  `入力のたびに${person}が承認する${how}。例外は${person}が${REMEMBERED_SOURCES}だけで、同じエージェントが同じ項目を同じオリジンに入れる${APPROVAL_KEPT}`;
export const EACH_FILL = eachFill("マスター");
/** Whose word each secret handed to a command is, whatever was granted (`Credentials.approveProgram`). */
const eachHanded = (person: string, how = ""): string =>
  `渡すたびに${person}が承認する${how}。例外は渡す参照がすべて、${person}が${REMEMBERED_SOURCES}のときだけで、同じエージェントが同じ参照を同じマシンとフォルダの同じコマンド（引数まで）に渡す${APPROVAL_KEPT}`;
export const EACH_HANDED = eachHanded("マスター");
/** Whose word each use of ssh is, whatever was granted (`Credentials.approveSsh`). */
const eachSsh = (person: string, where = ""): string =>
  `使うたびに${where}${person}が承認するか入力する。例外は鍵での署名で、${person}がその質問で「${UNTIL_QUIT}」を選んだときだけ、同じエージェントが同じ鍵で同じホストに接続する${APPROVAL_KEPT}`;
export const EACH_SSH = eachSsh("マスター");

/** What an Agent refused for want of a grant does (`grantRefusal`), as it is told beforehand. */
export const ASK_AS_REFUSED =
  "断りの言葉のとおりマスターに一度、メンバーならエスカレーションで頼み、繰り返さず";

export const ALL_TYPING = "文字もキーもコマンドも";

const RUNS_SOMETHING = "（Return、制御キー、コマンド）";
const WHAT_RUNS = `実行するもの${RUNS_SOMETHING}`;

export const OWN_SCREENS_READ = "自分で開いたペーンと任されたペーンは読める";

const LEADERS_OWN = "リーダーが自分のメンバーに聞く";
export const LEADER_ASKS = `${LEADERS_OWN}のに、この許可はいらない`;

export const ASK_COST =
  "答えるたびに相手の会話全体を読み直し、相手のプランか API キーを使う";

/**
 * The grants: what a holder is allowed, as independent checks, each on or off
 * for that holder alone. One list, with its words, its order, its list
 * operations and its refusals; who holds what is `GrantStore`.
 *
 * An Agent holds the browser's (`docs/browser.md`, "What an Agent may do"),
 * `secrets_for_programs` and `ssh` (`docs/secrets.md`) and `ask_agents`
 * (`docs/agent-gui.md`); a terminal, what it lets Agents and any other `devhub`
 * run do with it (`docs/terminal-permission.md`).
 *
 * `fill_logins`, `secrets_for_programs` and `ssh` say only whether the Agent
 * may ask at all: each use is still the person's to approve.
 */

import { AGENT_DOWNLOADS } from "./browserFiles.js";
import type { grantToggleName } from "./commands.js";

export const FULL_SESSION_LABEL = "Full Session";

const savedUnasked = (person: string): string =>
  `${person}に聞かずにワークスペースの ${AGENT_DOWNLOADS} に保存される`;
export const SAVED_UNASKED = savedUnasked("マスター");

/** `whom`: the one who asked for a secret to be used. */
export const valueUnseen = (whom: string): string => `値は${whom}に渡らない`;

export const OWN_BROWSERS = "Playwright・puppeteer・ヘッドレスブラウザ";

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

export const PROGRAM_GRANTS = ["secrets_for_programs"] as const;
export type ProgramGrant = (typeof PROGRAM_GRANTS)[number];

export const SSH_GRANTS = ["ssh"] as const;
export type SshGrant = (typeof SSH_GRANTS)[number];

export const ASK_GRANTS = ["ask_agents"] as const;
export type AskGrant = (typeof ASK_GRANTS)[number];

export const LISTED_FOR_AGENTS = "マスターが [secrets] for_agents に書いた";
export const FILES_OF_THE_FOLDER = "ワークスペースのフォルダの中のファイルだけ";

export const AGENT_GRANTS = [
  ...BROWSER_GRANTS,
  ...PROGRAM_GRANTS,
  ...SSH_GRANTS,
  ...ASK_GRANTS,
] as const;
export type AgentGrant = BrowserGrant | ProgramGrant | SshGrant | AskGrant;

export interface AgentGrantSetting {
  readonly grant: AgentGrant;
  readonly on: boolean;
}

export const TERMINAL_GRANTS = ["read", "type", "run"] as const;
export type TerminalGrant = (typeof TERMINAL_GRANTS)[number];

export const DEFAULT_TERMINAL_GRANTS: readonly TerminalGrant[] = [
  "read",
  "type",
];

export const GRANTS = [...AGENT_GRANTS, ...TERMINAL_GRANTS] as const;
export type Grant = AgentGrant | TerminalGrant;

/** In the cards' order. A terminal holds the last; an Agent, the others. */
export const GRANT_GROUPS = [
  { group: "browser", label: "ブラウザ" },
  { group: "programs", label: "コマンドと SSH" },
  { group: "agents", label: "ほかのエージェント" },
  { group: "terminal", label: "ターミナル" },
] as const;
export type GrantGroup = (typeof GRANT_GROUPS)[number]["group"];

/**
 * The grants the phone's sheet sets (`setAgentAccess`): it gives no Agent more
 * than its containers.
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

// What a grant's `hint` and `reach` both say; `person` is what each calls the person.
const fullSessionOf = (person: string): string =>
  `${FULL_SESSION_LABEL}（${person}のサインインを保つプロファイル）のタブとクッキー`;
const sshAsks = (person: string): string =>
  `ssh（ssh 経由の git も）が、DevHub の鍵（[[ssh.keys]]）や${person}の ssh-agent（1Password など）の鍵での署名、パスワードやパスフレーズ、新しいホストの鍵の確認を DevHub に頼める`;
const ASIDE_OF_ANOTHER =
  "ほかのエージェントの会話について、その番を止めずに横で聞ける";
/** `terminalVerdict` without `run`: a pane the Agent opened itself is asked about too. */
const runsAsked = (person: string): string =>
  `${WHAT_RUNS}は毎回まず${person}に確かめる（${person}が任せたペーンでは確かめない）`;

const WORDS: Readonly<
  Record<AgentGrant, GrantWords & AgentGrantWords> &
    Record<TerminalGrant, GrantWords>
> = {
  full_session: {
    group: "browser",
    label: FULL_SESSION_LABEL,
    english: FULL_SESSION_LABEL,
    short: "Full",
    hint: `${fullSessionOf("あなた")}を使える。`,
    reach: fullSessionOf("マスター"),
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
    hint: `ページに送るファイルを、あなたが確かめずに送る。送れるのは${FILES_OF_THE_FOLDER}。外すと毎回あなたが確かめる。`,
    reach: `ページに送るファイルはマスターが確かめずに送られる（${FILES_OF_THE_FOLDER}）`,
  },
  receive_files: {
    group: "browser",
    label: "ファイルを確かめずに受け取る",
    english: "Receive Files Without Confirming",
    short: "受信",
    hint: `ページからのダウンロードは${savedUnasked("あなた")}。保存したことは通知とログに残る。外すと、あなたが許可するまで保存しない（いつも許可するか拒否すると決めたサイトは聞かない）。`,
    reach: `ページからのダウンロードは${SAVED_UNASKED}（マスターがいつも拒否すると決めたサイトは除く）`,
  },
  fill_logins: {
    group: "browser",
    label: "ログイン情報を入力する",
    english: "Fill Logins",
    short: "ログイン",
    hint: `ページのログインフォームに、DevHub が登録済みのログイン情報（ID とパスワード）を入力するよう頼める。${eachFill("あなた", `（${approvedOn("エージェントの")}）`)}。${valueUnseen("エージェント")}。`,
    reach: `ページのログインフォームへのログイン情報の入力を頼める（browser logins、fill-login、fill-secret。${EACH_FILL}。${valueUnseen("エージェント")}）`,
  },
  secrets_for_programs: {
    group: "programs",
    label: "コマンドにシークレットを渡す",
    english: "Pass Secrets to Commands",
    short: "シークレット",
    hint: `エージェントが実行するコマンドに、エージェントに使わせると決めたシークレットを環境変数か標準入力で渡すよう頼める。${eachHanded("あなた", `（${approvedOn("エージェントの")}）`)}。コマンドの出力はマスクしてエージェントに返す。`,
    reach: `実行するコマンドに [secrets] for_agents のシークレットを環境変数か標準入力で渡すよう頼める（secrets exec。${EACH_HANDED}。出力はマスクされて返る）`,
  },
  ssh: {
    group: "programs",
    label: "SSH を使う",
    english: "Use SSH",
    short: "SSH",
    hint: `エージェントの ${sshAsks("あなた")}。${eachSsh("あなた", `、${ON_ITS_CARD}で`)}。${NOTHING_WITHOUT_GRANT}。`,
    reach: `${sshAsks("マスター")}（${EACH_SSH}）`,
  },
  ask_agents: {
    group: "agents",
    label: "ほかのエージェントに横で聞く",
    english: "Ask Other Agents on the Side",
    short: ASIDES_NAME,
    hint: `${ASIDE_OF_ANOTHER}（/btw と同じ）。${ASK_COST}。${LEADER_ASKS}。`,
    reach: `${ASIDE_OF_ANOTHER}（agent ask。${LEADER_ASKS}）`,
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
    hint: `ターミナルにエージェントが文字を打てる。${runsAsked("あなた")}。外すと何も書き込めない（${ALL_TYPING}。「${RUN_LABEL}」が付いていても）。`,
    reach: `文字を打てる。${runsAsked("マスター")}`,
  },
  run: {
    group: "terminal",
    label: RUN_LABEL,
    short: "実行",
    hint: `エージェントが、あなたに確かめずに実行できる${RUNS_SOMETHING}。「${TYPE_LABEL}」がなければ効かない。`,
    reach: `${WHAT_RUNS}もマスターに確かめずに打てる`,
  },
};

/**
 * The status bar's item with a holder's checks, as the person is told it: an
 * Agent's, whose mark is the browser's, and a terminal's.
 */
export const AGENT_GRANTS_ITEM = "許可の項目";
export const TERMINAL_GRANTS_ITEM = "ターミナルの項目";

export interface GrantEntry<G extends Grant = Grant> extends GrantWords {
  readonly grant: G;
}

export const GRANT_LIST: readonly GrantEntry[] = GRANTS.map((grant) => ({
  grant,
  ...WORDS[grant],
}));

export const AGENT_GRANT_LIST: readonly (GrantEntry<AgentGrant> &
  AgentGrantWords)[] = AGENT_GRANTS.map((grant) => ({
  grant,
  ...WORDS[grant],
}));

export const TERMINAL_GRANT_LIST: readonly GrantEntry<TerminalGrant>[] =
  TERMINAL_GRANTS.map((grant) => ({ grant, ...WORDS[grant] }));

export function grantLabel(grant: Grant): string {
  return WORDS[grant].label;
}

export function grantReach(grant: Grant): string {
  return WORDS[grant].reach;
}

export function isBrowserGrant(value: unknown): value is BrowserGrant {
  return typeof value === "string" && isOneOf(BROWSER_GRANTS, value);
}

export interface HeldGrants<G extends Grant = Grant> {
  readonly on: readonly G[];
  /** Those the person gave or took on this holder itself. */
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
 * What the settings let every Agent do, under what the person set on one
 * (`GrantStore`).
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

export function withGrant<G extends Grant>(
  grants: readonly G[],
  grant: G,
  on: boolean,
): readonly G[] {
  return grantsOf(
    on ? [...grants, grant] : grants.filter((one) => one !== grant),
  );
}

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

/** What a terminal's grants are called: in the status bar's item, and before them in `pane list` (`grantsWord`). */
export const GRANTS_NAME = "許可";

/**
 * The grants in the status bar's item (`docs/design-language.md`, "Status
 * bar"): how many are on. Which ones is its tooltip's to say (`grantsLine`) and
 * its card's.
 */
export function grantsSummary(grants: readonly Grant[]): {
  readonly text: string;
  readonly count?: number;
} {
  return grants.length === 0
    ? { text: `${GRANTS_NAME}なし` }
    : { text: GRANTS_NAME, count: grants.length };
}

/**
 * The grants in a line of a listing an Agent reads (`pane list`), by their
 * short words.
 */
export function grantsWord(grants: readonly Grant[]): string {
  return grants.length === 0
    ? "オフ"
    : grants.map((grant) => WORDS[grant].short).join("・");
}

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

/** Where a holder's grants are checked, its pane selected: `labels` in the popup of the bar's `item`. */
export const checkedAt = (item: string, labels: string): string =>
  `ステータスバー右の${item}で${labels}にチェックを付けます`;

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
  return `${joined(`${agent} に`, allow)}を許可してください: ${agent} のペーンを選び、${checkedAt(ITEM_BY_ITS_MARK, labels)}（コマンドラインの「${toggle(grants[0])}」でも）。`;
}

export const PER_AGENT = "許可はエージェントごとで、";

/** What a grant of asking for a secret leaves the person: `each` (`EACH_FILL`, `EACH_HANDED`, `EACH_SSH`). */
const stillApproved = (each: string): string => `許可されても、${each}。`;

function lacks(agent: string, grant: AgentGrant): string {
  return `このエージェント（${agent}）には「${WORDS[grant].label}」の許可がないため、`;
}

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

/** `what` is what was not handed over: the references, as the Agent named them. */
export function secretsForProgramsRefusal(
  agent: string,
  what: string,
  toggle: typeof grantToggleName,
): string {
  return grantRefusal({
    lacking: `${lacks(agent, "secrets_for_programs")}${what} を${SECRET_NOT_HANDED}`,
    scope: PER_AGENT,
    noOther: `${NO_OTHER_WAY}とせず、`,
    words: agentGrantWords(agent, ["secrets_for_programs"], toggle),
    without: goesOn("シークレットを使わずに"),
    besides: stillApproved(EACH_HANDED),
  });
}

/**
 * `what` is what ssh asked for, as a noun: `ssh://host のユーザー alice
 * のパスワード`.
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

export function askAgentsRefusal(
  agent: string,
  other: string,
  toggle: typeof grantToggleName,
): string {
  return grantRefusal({
    lacking: `${lacks(agent, "ask_agents")}${other} には何も聞いていません（許可なしで聞けるのは、${LEADERS_OWN}ときだけです）`,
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
 * The refusal for want of `needed` in the browser, or of any container grant
 * when it names none. `toggle` is the command's label as the command line shows
 * it.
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

function labelsOf(grants: readonly AgentGrant[]): string {
  return grants.map((grant) => `「${WORDS[grant].label}」`).join("か");
}
