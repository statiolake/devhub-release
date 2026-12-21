/**
 * What one Agent may do with its Workspace's built-in browser
 * (`docs/browser.md`, "What an Agent may do"): independent grants, each on
 * or off for that Agent alone — the one list the status bar's popup, the
 * phone's sheet, the commands, `[browser] agent_access`, `devhub --tell
 * agent-access`, `browser status` and the Agents' refusals say them
 * from.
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
 *   in the pane, as for their own. A site the person said 許可しない for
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
 * phone's sheet; the others start at `[secrets] agent_access`
 * (`docs/decisions/secrets.md`, record 8). An Agent starts at both
 * together (`defaultGrants`).
 *
 * - `secrets_for_programs`: the Agent may ask DevHub to hand a secret of
 *   `[secrets] for_agents` to a program it runs (`devhub --tell secrets
 *   exec`, its environment or stdin; SSH in a later step). Each use is
 *   still approved by the person; the grant is only whether it may ask.
 *   Every Agent starts at `[secrets] agent_access` (none by default), as
 *   the browser's start at `[browser] agent_access`; the person's checks
 *   are kept nowhere. Without it the verb is there and says so
 *   (`secretsForProgramsRefusal`).
 *
 * The browser is the Agent's to use at all with `full_session` or
 * `private` (`usesBrowser`); a folder's local-files container is in reach
 * with either, since it holds nobody's sign-in. With neither, every verb
 * but `status` and `log` is refused, a CDP connection is closed, a script
 * stops. It is about Agents only: the person opens any container whatever
 * an Agent holds.
 */

/** The grants, in the order the popup offers them. */
export const BROWSER_GRANTS = [
  "full_session",
  "private",
  "send_files",
  "receive_files",
  "fill_logins",
] as const;
export type BrowserGrant = (typeof BROWSER_GRANTS)[number];

/** The Agent's grants that are not the browser's, in the order the popup offers them. */
export const PROGRAM_GRANTS = ["secrets_for_programs"] as const;
export type ProgramGrant = (typeof PROGRAM_GRANTS)[number];

/** Every grant of an Agent: the browser's, then the others. */
export const AGENT_GRANTS = [...BROWSER_GRANTS, ...PROGRAM_GRANTS] as const;
export type AgentGrant = BrowserGrant | ProgramGrant;

/** The groups of the one list, in the popup's order, with their heading. */
export const GRANT_GROUPS = [
  { group: "browser", label: "ブラウザ" },
  { group: "programs", label: "コマンドと SSH" },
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

/** What each grant says, to the person (`hint`) and to an Agent (`reach`). */
const WORDS: Readonly<
  Record<
    AgentGrant,
    {
      readonly group: GrantGroup;
      readonly label: string;
      /** Its word in the status bar's item. */
      readonly short: string;
      /** What it lets the Agent do, as the person reads it. */
      readonly hint: string;
      /** The same, as the Agent reads it (`browser status`). */
      readonly reach: string;
    }
  >
> = {
  full_session: {
    group: "browser",
    label: "フルセッション",
    short: "フル",
    hint: "フルセッション（あなたのサインインを保つプロファイル）のタブとクッキーを使える。",
    reach:
      "フルセッション (マスターのサインインを保つプロファイル) のタブとクッキー",
  },
  private: {
    group: "browser",
    label: "プライベート",
    short: "プライベート",
    hint: "自分のシークレットコンテナ（それぞれ保存されない別のプロファイル）のタブを使える。",
    reach: "自分のシークレットコンテナ (<自分>:<名前>) のタブ",
  },
  send_files: {
    group: "browser",
    label: "ファイルを確かめずに送る",
    short: "送信",
    hint: "ページに送るファイルを、あなたが確かめずに送る。送れるのはワークスペースのフォルダの中のファイルだけ。外すと毎回あなたが確かめる。",
    reach:
      "ページに送るファイルはマスターが確かめずに送られる (ワークスペースのフォルダの中からだけ)",
  },
  receive_files: {
    group: "browser",
    label: "ファイルを確かめずに受け取る",
    short: "受信",
    hint: "ページからのダウンロードを、あなたに聞かずにワークスペースの .devhub/downloads に保存する。保存したことは通知とログに残る。外すと毎回あなたが許可する。",
    reach:
      "ページからのダウンロードはマスターに聞かずにワークスペースの .devhub/downloads に保存される (マスターが常に許可しないと決めたサイトは除く)",
  },
  fill_logins: {
    group: "browser",
    label: "ログイン情報を入力する",
    short: "ログイン",
    hint: "ページのログインフォームに、DevHub が登録済みのログイン情報 (ID とパスワード) を入力するよう頼める。入力のたびにあなたが承認する (Touch ID か、ダイアログのボタン)。エージェントには値は渡らない。",
    reach:
      "ページのログインフォームへのログイン情報の入力を頼める (browser logins、fill-login、fill-secret。入力のたびにマスターが承認し、値はあなたには渡らない)",
  },
  secrets_for_programs: {
    group: "programs",
    label: "コマンドと SSH にシークレットを渡す",
    short: "シークレット",
    hint: "エージェントが実行するコマンドに、[secrets] for_agents のシークレットを環境変数か標準入力で渡すよう頼める。エージェントの ssh には、ログイン情報 (オリジン ssh://<ホスト>) のパスワード、[[ssh.keys]] の鍵のパスフレーズと鍵での署名を DevHub が渡す。渡すたびにあなたが承認する (Touch ID か、ダイアログのボタン)。コマンドの出力はマスクしてエージェントに返す。",
    reach:
      "実行するコマンドに [secrets] for_agents のシークレットを環境変数か標準入力で渡すよう頼める (secrets exec。渡すたびにマスターが承認し、出力はマスクされて返る)。ssh のパスワード、鍵のパスフレーズ、鍵での署名も DevHub が渡す (使うたびにマスターが承認する)",
  },
};

/** Every grant of an Agent with its words, in the popup's order. */
export const AGENT_GRANT_LIST: readonly {
  readonly grant: AgentGrant;
  readonly group: GrantGroup;
  readonly label: string;
  readonly short: string;
  readonly hint: string;
  readonly reach: string;
}[] = AGENT_GRANTS.map((grant) => ({ grant, ...WORDS[grant] }));

/** A grant's label: `プライベート`. */
export function grantLabel(grant: AgentGrant): string {
  return WORDS[grant].label;
}

export function isBrowserGrant(value: unknown): value is BrowserGrant {
  return (
    typeof value === "string" &&
    (BROWSER_GRANTS as readonly string[]).includes(value)
  );
}

export function isProgramGrant(value: unknown): value is ProgramGrant {
  return (
    typeof value === "string" &&
    (PROGRAM_GRANTS as readonly string[]).includes(value)
  );
}

/**
 * What an Agent holds until the person checks or unchecks one of its own:
 * `[browser] agent_access` and `[secrets] agent_access`, as one list. Read
 * each time it is asked, so a change of the settings reaches every Agent
 * the person has not set (`BrowserHost.grants`).
 */
export function defaultGrants(
  browser: readonly BrowserGrant[],
  programs: readonly ProgramGrant[],
): readonly AgentGrant[] {
  return grantsOf<AgentGrant>([...browser, ...programs]);
}

export function isAgentGrant(value: unknown): value is AgentGrant {
  return (
    typeof value === "string" &&
    (AGENT_GRANTS as readonly string[]).includes(value)
  );
}

/** Grants as one list: in `AGENT_GRANTS`' order, each once. */
export function grantsOf<G extends AgentGrant>(
  list: Iterable<G>,
): readonly G[] {
  const given = new Set<AgentGrant>(list);
  return AGENT_GRANTS.filter((grant) =>
    given.has(grant),
  ) as unknown as readonly G[];
}

/** `grants` with `grant` checked (`on`) or not. */
export function withGrant<G extends AgentGrant>(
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
  return grants.includes("full_session") || grants.includes("private");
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
  return (
    (before.includes("full_session") && !after.includes("full_session")) ||
    (before.includes("private") && !after.includes("private"))
  );
}

/** The grants in the status bar's item, short: `フル・プライベート`, `オフ`. */
export function grantsWord(grants: readonly AgentGrant[]): string {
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
    return "何もない (status と log 以外の動詞はすべて断られる)";
  return grants
    .filter((grant) => WORDS[grant].group === "browser")
    .map((grant) => WORDS[grant].reach)
    .join("。");
}

/** What the Agent may do beyond the browser, as `agent-access` says it. */
export function programReach(grants: readonly AgentGrant[]): string {
  const given = grants.filter((grant) => WORDS[grant].group === "programs");
  return given.length === 0
    ? "なし"
    : given.map((grant) => WORDS[grant].reach).join("。");
}

/** What the grants are, as the person reads them in one line: `プライベート`, `なし`. */
export function grantsLine(grants: readonly AgentGrant[]): string {
  return grants.length === 0
    ? "なし"
    : grants.map((grant) => WORDS[grant].label).join("・");
}

/**
 * The refusal of `browser logins`, `fill-login` and `fill-secret` for want
 * of `fill_logins` (`docs/decisions/secrets.md`, record 1, "The grant"):
 * what is off, that the person turns it on, the words to pass on, where
 * they turn it on (the status bar's item, the command line's command: the
 * person's UI, never a CLI form, since the words are theirs to read), and
 * that it does not retry or log in by another browser.
 */
export function fillLoginsRefusal(
  agent: string,
  toggle: (grant: AgentGrant) => string,
): string {
  const label = WORDS.fill_logins.label;
  return `このエージェント (${agent}) には「${label}」の許可がないため、ログイン情報を入力しませんでした (この許可を決めるのはマスターだけです)。マスターに、このエージェントのページのステータスバーにあるブラウザの項目で「${label}」にチェックを入れてもらうよう頼んでください (そのまま伝えられる文: 「${agent} にログイン情報の入力を許可してください。ステータスバーのブラウザの項目にあります。コマンドラインの「${toggle("fill_logins")}」でも入れられます」)。許可されても、入力のたびにマスターの承認が要ります。許可を待つあいだ、何度も試さないでください。ほかのブラウザで代わりにログインしようとしないでください。`;
}

/**
 * The refusal of `secrets exec` for want of `secrets_for_programs`
 * (`docs/decisions/secrets.md`, record 2, "Refusals"): what was not handed
 * over and why, that the person turns it on, the words to pass on, where
 * they turn it on (the status bar's item, the command line's command: the
 * person's UI, never a CLI form, since the words are theirs to read), and
 * that it neither retries nor gets the value another way.
 * `what` is what was not handed over: the references, as the Agent named
 * them.
 */
export function secretsForProgramsRefusal(
  agent: string,
  what: string,
  toggle: (grant: AgentGrant) => string,
  /** What was not done besides: `何も実行していません`, `ssh には何も渡していません`. */
  nothing = "何も実行していません",
): string {
  const label = WORDS.secrets_for_programs.label;
  return `このエージェント (${agent}) には「${label}」の許可がないため、${what} を渡しませんでした (${nothing}。この許可を決めるのはマスターだけです)。マスターに、このエージェントのページのステータスバーにある許可の項目 (ブラウザの印の項目) で「${label}」にチェックを入れてもらうよう頼んでください (そのまま伝えられる文: 「${agent} にコマンドと SSH へシークレットを渡すことを許可してください。ステータスバーの許可の項目にあります。コマンドラインの「${toggle("secrets_for_programs")}」でも入れられます」)。許可されても、渡すたびにマスターの承認が要ります。許可を待つあいだ、何度も試さないでください。値を別の方法で手に入れようとしないでください。`;
}

/**
 * The refusal an Agent gets for want of `needed` (or of any container
 * grant, when it names none): what it lacks, in words it passes on to the
 * person as they are, that it asks once and does not retry, and never a
 * browser of its own instead. `toggle` is how the person checks it, the
 * command's label as the command line shows it.
 */
export function browserRefusal(
  agent: string,
  needed: BrowserGrant | undefined,
  toggle: (grant: AgentGrant) => string,
): string {
  const asked: readonly BrowserGrant[] =
    needed === undefined ? ["private", "full_session"] : [needed];
  const words = asked
    .map((grant) => `「${WORDS[grant].label}」`)
    .join(needed === undefined ? "か" : "");
  const lacking =
    needed === undefined
      ? `このエージェント (${agent}) には DevHub のブラウザが許可されていません`
      : `このエージェント (${agent}) には DevHub のブラウザの「${WORDS[needed].label}」が許可されていません`;
  return `${lacking}。許可はエージェントごとで、決めるのはマスターだけです。繰り返さず、自前のブラウザ (Playwright・puppeteer・ヘッドレス) に切り替えず、マスターに一度こう頼み、許可されてから続けてください: 「${agent} に DevHub のブラウザの${words}を許可してください: ${agent} のペインを選び、ステータスバー右のブラウザの項目で${words}にチェックを付けます (コマンドラインの「${toggle(asked[0]!)}」でも)。」頼めないとき (タスクのメンバーはエスカレーションで頼む) は、ブラウザなしで進められることを進め、ブラウザでできなかったこと (スクリーンショットなど) を報告に書いてください。`;
}
