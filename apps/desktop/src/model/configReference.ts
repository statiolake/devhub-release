import {
  PLAINTEXT_KEPT,
  reservedProfileIdRule,
  secretRuleSentence,
} from "./domain.js";
import { DEFAULT_TERMINAL_MARGIN } from "./config.js";
import { FILE_SETTINGS, LANGUAGE_FILE_SETTINGS } from "./editorSettings.js";
import { DEFAULT_ORCHESTRATOR_PERMISSIONS } from "./orchestratorPermissions.js";
import { describeSchema } from "./schema.js";
import {
  LANGUAGE_SECTION,
  type SettingDeclaration,
  type SettingScope,
} from "./settingLayers.js";
import { settingsFilesWhere } from "./workspaceSettings.js";

/**
 * Every key `settings.toml` takes, as the `/devhub-config` skill states it
 * (`main/agent/configSkill.ts`).
 *
 * Kept beside the parser rather than generated from it, because what a key
 * *means* is not in the parser. `configReference.test.ts` holds the two to
 * each other: every key `interpretConfig` checks for has an entry here and
 * every entry is a key it takes (it watches the parser's own `checkKeys`
 * lists, `observeConfigKeys`); every example loads through the real parser;
 * and every stated default, set explicitly, loads as `defaultConfig()`.
 *
 * Paths: `a.b` a key, `a[].b` a key of each entry of the array of tables
 * `[[a]]`, `a.*.b` a key of a table whose name is the person's (a theme, an
 * action id).
 */

export interface ConfigKeyReference {
  /** Its path, as above. */
  readonly key: string;
  /** Its TOML type and what it may be. */
  readonly type: string;
  /** The default, as TOML; absent: unset (what that means is in `means`). */
  readonly default?: string;
  /** One or two sentences. */
  readonly means: string;
  /** A value it may take, as TOML. */
  readonly example: string;
  /** True of this machine only (a path, a program): check it after copying the file to another. */
  readonly machine?: true;
}

export interface ConfigSectionReference {
  /** The table as the file spells its header, e.g. `[general]`, `[[agent_profiles]]`. */
  readonly header: string;
  /** Where the longer explanation is, relative to the repository root. */
  readonly docs?: string;
  /** A line said once under the header, before the keys. */
  readonly note?: string;
  readonly keys: readonly ConfigKeyReference[];
}

/**
 * A scope of an Editor setting, as the reference names it. Declared before
 * `CONFIG_REFERENCE`, whose `[editor]` entries are built from it as the
 * module loads (`editorSettingReference`).
 */
const SCOPE_WORDS: Readonly<Record<SettingScope, string>> = {
  global: "全体",
  language: "言語",
  window: "ウインドウ",
  buffer: "バッファ",
};

export const CONFIG_REFERENCE: readonly ConfigSectionReference[] = [
  {
    header: "(top level)",
    keys: [
      {
        key: "version",
        type: "int 1-4 (required)",
        default: "4",
        means:
          "ファイルの形。DevHub は version 1 から 4 のファイルを今の形として読み (古い DevHub の読み方で読み直すことはない)、4 で書く。そのままにしておく。",
        example: "4",
      },
    ],
  },
  {
    header: "[general]",
    docs: "README.md#configuration",
    keys: [
      {
        key: "general.import_login_environment",
        type: "bool",
        default: "true",
        means:
          "DevHub が起動するすべてのプログラム (端末、エージェント、gh や git、言語サーバー) を、GUI アプリが受け取る素の環境ではなく、ログインシェルの環境 (PATH など) で始める。",
        example: "false",
      },
      {
        key: "general.notify_on_idle",
        type: "bool",
        default: "true",
        means:
          "見ていない自分のエージェントが番を終えたか助けを求めたとき、またエスカレーションが届くたびにデスクトップ通知を出す。Orchestrator 自身のエージェント (本体、その fork、管理下のエージェント) は番ごとには通知しない。",
        example: "false",
      },
      {
        key: "general.notify_sound",
        type: "bool",
        default: "true",
        means: "その通知で音を鳴らす。",
        example: "false",
      },
      {
        key: "general.notice_seconds",
        type: "number >= 0 (seconds)",
        default: "8",
        means:
          "DevHub 自身の通知はこの時間がたつと通知の一覧にしまわれる。0: 残し続ける。",
        example: "15",
      },
      {
        key: "general.terminal_idle_seconds",
        type: "number >= 0 (seconds)",
        default: "5",
        means:
          "ワークスペースの行は、その端末のペーンのコマンドが出力している間は作業中、終わるかこの時間静かになると未読を示す。0: 終わったときだけ。",
        example: "10",
      },
    ],
  },
  {
    header: "[runtimes]",
    keys: [
      {
        key: "runtimes.shell",
        type: "string: 絶対パス、~/...、または PATH 上の名前",
        default: '"/bin/zsh"',
        means: "端末とエージェントが動くシェル。",
        example: '"/opt/homebrew/bin/fish"',
        machine: true,
      },
      {
        key: "runtimes.git",
        type: "string: 絶対パス、~/...、または PATH 上の名前",
        default: '"git"',
        means: "DevHub が使う git。",
        example: '"/usr/bin/git"',
        machine: true,
      },
      {
        key: "runtimes.op",
        type: "string: 絶対パス、~/...、または PATH 上の名前",
        default: '"op"',
        means:
          "op://… の参照と 1Password のログイン項目を読む 1Password CLI。DevHub は同梱しない (入れていなければ、op:// を使ったときにそう言って断る)。",
        example: '"/opt/homebrew/bin/op"',
        machine: true,
      },
      {
        key: "runtimes.tmux_socket_name",
        type: "string: [A-Za-z0-9_.-]",
        default: '"devhub"',
        means:
          "DevHub のセッションがある tmux のソケット。既定でない DevHub プロファイルは常に自分のものを使う。",
        example: '"devhub-work"',
      },
      {
        key: "runtimes.tmux_args",
        type: "string array (-S/-L/-f は不可)",
        default: "[]",
        means: "DevHub が動かすすべての tmux に足す引数。",
        example: '["-2"]',
      },
    ],
  },
  {
    header: "[appearance]",
    docs: "docs/themes.md",
    keys: [
      {
        key: "appearance.mode",
        type: '"auto" | "light" | "dark"',
        default: '"auto"',
        means: "ライトかダーク。auto は OS に従う。",
        example: '"dark"',
      },
      {
        key: "appearance.theme",
        type: 'string: "<name>" or "light:<name>,dark:<name>"',
        default: '"light:DevHub Light,dark:DevHub Dark"',
        means:
          "ウインドウ、端末、エディターの配色テーマ: 組み込みのテーマか [themes.<name>] の表。",
        example: '"light:Catppuccin Latte,dark:Catppuccin Mocha"',
      },
      {
        key: "appearance.title_bar",
        type: '"shown" | "hidden"',
        default: '"shown"',
        means: "ウインドウにタイトルバーを描くか。",
        example: '"hidden"',
      },
      {
        key: "appearance.terminal_font_family",
        type: "string (CSS のフォントファミリーの並び)",
        default: '"ui-monospace"',
        means: "端末とエディターのフォント、DevHub の等幅テキストのフォント。",
        example: '"JetBrains Mono, ui-monospace"',
        machine: true,
      },
      {
        key: "appearance.terminal_font_size",
        type: "number 9-24",
        default: "13",
        means: "端末とエディターのフォントサイズ (px)。",
        example: "14",
      },
      {
        key: "appearance.terminal_line_height",
        type: "number 1-2",
        default: "1",
        means:
          "DevHub の等幅テキスト (端末、エディター、会話のコード・ファイルのプレビュー・差分・コマンド出力) の行の高さ。フォント自身の行の高さの倍数。",
        example: "1.2",
      },
      {
        key: "appearance.terminal_font_thicken",
        type: "bool",
        default: "false",
        means: "端末の文字を少し太く描く。",
        example: "true",
      },
      {
        key: "appearance.terminal_scroll_sensitivity",
        type: "number 0.1-20",
        default: "3",
        means: "ホイール 1 段で端末がスクロールする量。",
        example: "1.5",
      },
      {
        key: "appearance.sidebar_density",
        type: '"compact" | "comfortable"',
        default: '"compact"',
        means: "サイドバーの行の間隔。",
        example: '"comfortable"',
      },
      {
        key: "appearance.terminal_margin",
        type: "number 0-64 (px)",
        default: String(DEFAULT_TERMINAL_MARGIN),
        means: "端末の文字のまわりの余白。",
        example: "12",
      },
    ],
  },
  {
    header: '[themes."<name>"]',
    docs: "docs/themes.md",
    keys: [
      {
        key: "themes.*.background",
        type: 'string "#rrggbb" (required)',
        means: "テーマの背景。",
        example: '"#1e1e2e"',
      },
      {
        key: "themes.*.foreground",
        type: 'string "#rrggbb" (required)',
        means: "テーマの文字色。",
        example: '"#cdd6f4"',
      },
      {
        key: "themes.*.palette",
        type: "array of 16 hex strings (必須)",
        means: "ANSI の 0-15 番の色。",
        example:
          '["#45475a","#f38ba8","#a6e3a1","#f9e2af","#89b4fa","#f5c2e7","#94e2d5","#bac2de","#585b70","#f38ba8","#a6e3a1","#f9e2af","#89b4fa","#f5c2e7","#94e2d5","#a6adc8"]',
      },
      {
        key: "themes.*.cursor",
        type: "hex string",
        means: "カーソルの色。なし: 文字色。",
        example: '"#f5e0dc"',
      },
      {
        key: "themes.*.cursor_text",
        type: "hex string",
        means: "カーソルの下の文字の色。なし: 背景色。",
        example: '"#1e1e2e"',
      },
      {
        key: "themes.*.selection_background",
        type: "hex string",
        means: "選択範囲の色。なし: 上の 2 つから作る。",
        example: '"#585b70"',
      },
      {
        key: "themes.*.selection_foreground",
        type: "hex string",
        means: "選択した文字の色。なし: 変えない。",
        example: '"#cdd6f4"',
      },
    ],
  },
  {
    header: "[terminal]",
    docs: "docs/terminal-mode.md",
    keys: [
      {
        key: "terminal.mac_option_is_meta",
        type: 'false | true | "left"',
        default: "false",
        means:
          '端末での macOS の Option: false は配列どおりの文字を入力し、true は ESC+キーを送り、"left" は左の Option だけ。',
        example: '"left"',
      },
      {
        key: "terminal.remote_clipboard_read",
        type: "bool",
        default: "true",
        means:
          "SSH ホストのプログラムがこの Mac のクリップボードを読める (docs/clipboard.md)。",
        example: "false",
      },
      {
        key: "terminal.agent_access",
        type: "string",
        default: '"text"',
        means:
          '各ワークスペースが始まるとき (新しいもの、DevHub が起動するたびにすべて) にエージェントが端末でしてよいこと: "full" (聞かずに入力・実行)、"text" (文字は入力できる。実行するもの — Return、制御キー、コマンド — はまずマスターに聞く。そのエージェントに任せたペーンでは聞かない)、"off" (何も書かない)。マスター自身はいつでも入力・実行できる。ワークスペースごとに、この起動の間だけ変えられる (端末とエージェントのステータスバーの Full access · Text only · Off。docs/terminal-permission.md)。',
        example: '"full"',
      },
    ],
  },
  {
    header: "[editor]",
    docs: "docs/editor.md",
    keys: [
      ...FILE_SETTINGS.map(editorSettingReference),
      {
        key: "editor.language_servers.*.command",
        type: "array of strings (`package` がなければ必須)",
        means:
          "言語サーバーの argv。サーバーごとに `[editor.language_servers.<name>]` の表を 1 つ。プログラムはマスター自身のプログラムと同じくツールチェーンで解決する。組み込みのサーバーはない。変更は動いているすべてのホストにすぐ届き、定義が変わったサーバーは再起動する。各サーバーの状態は `:lsp info` で見る。",
        example: '["rust-analyzer"]',
        machine: true,
      },
      {
        key: "editor.language_servers.*.package",
        type: "string (mason-registry のパッケージ名)",
        means:
          "サーバーを提供する mason-registry (Neovim の Mason のレジストリ) のパッケージ。DevHub がこの Mac でダウンロードし、各ファイルを sha256 で固定して、サーバーの場所 (SSH ホスト、コンテナ) に届ける。そこにインターネットは要らない。パッケージの bin が 1 つなら `command` は省ける。書くなら最初の語がパッケージの bin のどれかを指す。github、generic、npm のパッケージは入れられ、pypi、cargo、golang などは理由を添えて断る。",
        example: '"lua-language-server"',
      },
      {
        key: "editor.language_servers.*.version",
        type: "string",
        means:
          "パッケージのバージョン。なし: 最初に入れたときに DevHub が固定したもの、なければ固定したレジストリのもの。書き換えるとパッケージを更新する。",
        example: '"3.19.2"',
      },
      {
        key: "editor.language_servers.*.languages",
        type: "array of language ids (必須)",
        means:
          "サーバーが受け持つ言語。エディターの言語 id (バッファーの `editor.language`) で: Monaco にあるすべての言語 (`c`、`cpp`、`csharp`、`java`、`kotlin`、`lua`、`python`、`ruby`、`shell` …) と DevHub 自身の `json`、`jsonc`、`toml`、`nim`、`terraform` (`.tf`)、`terraform-vars` (`.tfvars`)、`hcl`。この id はサーバーに伝える `languageId` にもなる。",
        example: '["rust"]',
      },
      {
        key: "editor.language_servers.*.root_markers",
        type: "array of file names or globs",
        means:
          "これを持つ最も近い祖先がサーバーのルート。書かないか見つからなければワークスペースのフォルダー。`*`、`?`、`[`、`{` を含むものは 1 つの名前のグロブ (`/` なし) で、各ディレクトリーの中身と照らし合わせる。",
        example: '["*.csproj", "*.sln", ".git"]',
      },
      {
        key: "editor.language_servers.*.root_required",
        type: "bool",
        means:
          "`root_markers` のどれかの下にあるファイルのときだけサーバーを始める (lspconfig の `workspace_required`): 見つからなければ、ワークスペースのフォルダーで始めず、サーバーなし。`root_markers` が要る。なし: false。",
        example: "true",
      },
      {
        key: "editor.language_servers.*.disable",
        type: "array of LSP feature names",
        means:
          "このサーバーには決して求めない機能: DevHub が持つと伝える capabilities から外し、要求せず、登録からも受け取らない。名前は LSP の `textDocument` のクライアント capabilities: `semanticTokens`、`inlayHint`、`codeLens`、`documentHighlight`、`hover`、`completion`、`signatureHelp`、`definition`、`declaration`、`typeDefinition`、`implementation`、`references`、`documentSymbol`、`codeAction`、`formatting`、`rangeFormatting`、`rename`、`inlineCompletion`、それにまだどのサーバーにも求めていないもの (`callHierarchy`、`colorProvider`、`documentLink`、`foldingRange`、`inlineValue`、`linkedEditingRange`、`moniker`、`onTypeFormatting`、`selectionRange`、`typeHierarchy`)。",
        example:
          '["semanticTokens", "inlayHint", "codeLens", "documentHighlight"]',
      },
      {
        key: "editor.language_servers.*.init_options_section",
        type: "string",
        means: `サーバーが \`initializationOptions\` として受け取る設定ツリーのセクション。空: すべて。なし: 渡さない。サーバーのオプションは設定ツリー (${settingsFilesWhere()}) に VS Code の設定 id を TOML のキーにして書き (\`rust-analyzer.check.command = "clippy"\`)、\`workspace/configuration\` の要求にもそこから答える。ここに \`init_options\` や \`settings\` のキーを書くと断る。`,
        example: '"rust-analyzer"',
      },
      {
        key: "editor.language_servers.*.person_only",
        type: "array of settings keys",
        means:
          "このサーバーがほかのプログラムを動かしたりほかへ接続したりする、設定ツリーのキー (ドット区切り): editor-settings.toml か、信頼したフォルダー (設定 ▸ 信頼) のワークスペース自身のファイルでだけ設定できる。リポジトリのファイルがそれ (やその下) を設定しても外し、そう伝える。拡張機能の `servers[].personOnly` と同じ。制限するのはリポジトリの設定が選べることで、プロジェクトをビルドするサーバー (cargo、go) はやはりリポジトリ自身のコードを動かす。よく使うサーバーのキーは docs/editor-extensions.md にある。",
        example:
          '["rust-analyzer.check.overrideCommand", "rust-analyzer.cargo.extraEnv"]',
      },
    ],
  },
  {
    header: "[language.<id>.editor]",
    docs: "docs/editor.md",
    note: "言語ごとに表を 1 つ、エディターの言語 id (`editor.language`: `go`、`markdown`、`gitcommit`) で: language のスコープを取る [editor] の設定について、その言語のバッファーでの値。[editor] より優先する (`:setlanguage --persist` がここに書く)。拡張機能の設定も設定ツリーで同じ形を取る: `[language.markdown.copilot] enabled = false`。",
    keys: LANGUAGE_FILE_SETTINGS.map((setting) => ({
      ...editorSettingReference(setting),
      key: `${LANGUAGE_SECTION}.*.${setting.key}`,
      means: `${setting.description} この言語のバッファーでの値。なし: [editor] のもの。`,
    })),
  },
  {
    header: '[extensions."owner/repo"]',
    docs: "docs/editor-extensions.md",
    note: `拡張機能ごとに表を 1 つ、GitHub のリポジトリの名前で。DevHub はマスターの \`gh\` で取得して sha256 で固定する。この表が言うのはどのリリースか、どう設定するかだけ。拡張機能の設定は設定ツリー (${settingsFilesWhere()}) のマニフェストの名前の下に書き (\`[docker] interval = 3000\`)、\`person\` のものはマスターのファイルか信頼したフォルダーのファイルでだけ。ここに \`settings\` のキーを書くと断る。`,
    keys: [
      {
        key: "extensions.*.version",
        type: "string (required)",
        means: '動かすリリースのタグ。"latest" はない。',
        example: '"v1.2.0"',
      },
      {
        key: "extensions.*.enabled",
        type: "bool",
        means: "false は入れたまま、どの部品も読み込まない。なし: true。",
        example: "false",
      },
      {
        key: "extensions.*.secrets",
        type: "table of slot = secret reference",
        means:
          "拡張機能が宣言する各スロットを、どのシークレットの参照で埋めるか: devhub://<名前空間>/<名前> (DevHub の保存先。`devhub --tell secrets set <参照>` で入れる) か op://<保管庫>/<項目>/<フィールド> (1Password。DevHub が op で読む)。拡張機能が値を書けるのは devhub:// のスロットだけ。値はファイルには書かない。",
        example: '{ token = "devhub://local/docker-hub-token" }',
      },
      {
        key: "extensions.*.hosts",
        type: "table of host = array of capabilities",
        means:
          "リモートのホスト (`local` か SSH ホストの名前。コンテナには `/toolchain` を付ける) で拡張機能の部品に与える、ホストによって危うい capabilities。既定ではなし。",
        example: '{ "build-box" = ["clipboard.read"] }',
      },
    ],
  },
  {
    header: "[voice]",
    keys: [
      {
        key: "voice.enabled",
        type: "bool",
        default: "false",
        means:
          "音声入力。オンにすると、マスターが同意してからモデルをダウンロードする。",
        example: "true",
      },
      {
        key: "voice.model",
        type: '"small" | "large-v3-turbo"',
        default: '"small"',
        means: "音声認識のモデル。",
        example: '"large-v3-turbo"',
      },
    ],
  },
  {
    header: "[browser]",
    keys: [
      {
        key: "browser.agent_access",
        type: 'string array of "full_session" | "private" | "send_files" | "receive_files" | "fill_logins"',
        default: "[]",
        means:
          'エージェントが内蔵ブラウザでしてよいことの既定。エージェントごとに、マスターがそのエージェントのステータスバーのブラウザの項目 (またはコマンド browser_access_*) でチェックを付け外しするまで、この値に従う (付け外しは DevHub を終えるまで続き、保存されない): "full_session" (フルセッション: マスターのサインインを保つプロファイルのタブとクッキー)、"private" (プライベート: エージェント自身のシークレットコンテナ)、"send_files" (ページに送るファイルを確かめずに送る。ワークスペースのフォルダの中からだけ)、"receive_files" (ページからのダウンロードを聞かずにワークスペースの .devhub/downloads に保存する。マスターが常に許可しないと決めたサイトは除く)、"fill_logins" (ログイン情報を入力する: ページのログインフォームに、[credentials] sources のログイン情報の入力を頼める。入力のたびにマスターが承認し、値はエージェントに渡らない。docs/secrets.md)。"full_session" か "private" がなければ、エージェントはブラウザを使えない。マスター自身はいつでもどのコンテナも開ける。',
        example: '["private"]',
      },
    ],
  },
  {
    header: "[web]",
    keys: [
      {
        key: "web.enabled",
        type: "bool",
        default: "false",
        means:
          "スマートフォン向けの DevHub のページを配信する (docs/web-ui.md)。スマートフォンは 設定 → スマートフォン の QR コードを読んでサインインする。",
        example: "true",
      },
      {
        key: "web.host",
        type: "string",
        default: '"127.0.0.1"',
        means:
          "待ち受けるアドレス。ループバックならこのマシンの中だけ (`tailscale serve` で tailnet に出す)。Tailscale のアドレス (100.x) なら tailnet で直接待ち受ける。それより広いものはマスター自身の責任で。",
        example: '"127.0.0.1"',
      },
      {
        key: "web.port",
        type: "number",
        default: "8787",
        means: "待ち受けるポート。1 から 65535。",
        example: "8787",
      },
      {
        key: "web.url",
        type: "string",
        means:
          "サインインの QR コードがスマートフォンで開くアドレス。例: `tailscale serve` の `https://<machine>.<tailnet>.ts.net`。なし: `http://<host>:<port>`。",
        example: '"https://devbox.example.ts.net"',
      },
    ],
  },
  {
    header: "[[keybindings]]",
    docs: "docs/keybindings.md",
    keys: [
      {
        key: "keybindings[].keys",
        type: "string: Vim の書き方のキーの並び",
        means:
          "キー: `<D-q>N` (⌘Q のあと N)、`<D-b>`、`gd`、`<C-w>n`。場所ごとに 1 つの並びに 1 つの割り当て。どれもほかの並びの先頭であってはならない。",
        example: '"<D-q><D-j>"',
      },
      {
        key: "keybindings[].in",
        type: "string or list: global、領域 (shell sidebar agents conversations terminal side editor modal)、エディターのモード (normal visual operator insert replace)",
        means:
          "キーを受け取る場所。メインの層は global とフォーカスのある領域を先に、エディターのエンジンはそのモードのものを取る。",
        example: '["normal", "visual"]',
      },
      {
        key: "keybindings[].on",
        type: "string or list: mac、windows、linux",
        means:
          "この割り当てが効く OS (なければすべて)。DevHub の既定も同じ書き方で、その OS で同じキー・同じ場所の行が既定を置き換える。確かめるのはすべての OS について。",
        example: '["windows", "linux"]',
      },
      {
        key: "keybindings[].command",
        type: 'string: コマンドの id、またはこのキーのその場所の既定を外す ""',
        means:
          "DevHub のもの (`devhub --tell command list`)、`ext:<owner/repo>:<id>`、`user:<id>` (自分の `commands.ts`)、エディターの `<kind>:<id>`、または `keys`。",
        example: '"show_terminal"',
      },
      {
        key: "keybindings[].args",
        type: "list of strings",
        means:
          "コマンドの引数 (なければなし): 拡張機能や自分のコマンドは語として受け取る。`keys` は 1 つ、入力するキーを取る (`<Cmd>cmd args<CR>` で途中でコマンドを実行する)。",
        example: '[">gv"]',
      },
    ],
  },
  {
    header: "[scratch]",
    docs: "README.md",
    keys: [
      {
        key: "scratch.daily",
        type: "string path (日付の印 YYYY MM DD 入り)",
        default: '"~/junk/YYYYMMDD"',
        means: "今日の Scratch のフォルダー。",
        example: '"~/scratch/YYYY-MM-DD"',
        machine: true,
      },
    ],
  },
  {
    header: "[projects]",
    keys: [
      {
        key: "projects.directory",
        type: "string: 絶対パスか ~/ のパス",
        means:
          "新しいプロジェクトが始まる場所、クローンが最初に示すフォルダー。なし: 最初の filesystem ソースのパス (か ~)。",
        example: '"~/dev/new"',
        machine: true,
      },
    ],
  },
  {
    header: "[agents]",
    docs: "docs/agent-gui.md",
    keys: [
      {
        key: "agents.resume_after_limit",
        type: "bool",
        default: "true",
        means:
          "GUI エージェントがプランの上限で止まったら、上限がリセットされたときにメッセージを送る。",
        example: "false",
      },
      {
        key: "agents.resume_after_limit_message",
        type: "string",
        default: '"続けて"',
        means: "そのメッセージ。",
        example: '"continue"',
      },
      {
        key: "agents.auto_compact_before_cache_expiry",
        type: "bool",
        default: "true",
        means:
          "idle の GUI エージェントの文脈を、プロンプトキャッシュが切れる少し前に圧縮する。",
        example: "false",
      },
      {
        key: "agents.auto_compact_lead_seconds",
        type: "number > 0 (seconds)",
        default: "60",
        means: "切れるどれだけ前か。",
        example: "120",
      },
      {
        key: "agents.auto_compact_min_tokens",
        type: "int > 0",
        default: "100000",
        means: "これ以上の大きさの文脈だけを圧縮する。",
        example: "150000",
      },
      {
        key: "agents.sleep_idle_after_seconds",
        type: "number >= 0 (seconds)",
        default: "3600",
        means:
          "GUI エージェントの CLI (とそれが始めたもの) を、何も起きないままこの時間たったら止める。Claude はプロンプトキャッシュが切れた時点で、これより早く止める。次のメッセージでまた始まる。0: 止めない (キャッシュ切れや圧縮の後も)。",
        example: "1800",
      },
      {
        key: "agents.group_budget",
        type: "int >= 0",
        default: "2",
        means:
          "ワークスペースのグループチャットのメンバーが、マスターが決める前に 1 ラウンドで group ask によって始められる番の数。グループの操作はこの値から始まり、最後に選んだ値を保つ。",
        example: "4",
      },
      {
        key: "agents.claude.model",
        type: "string (別名か完全なモデル id)",
        default: '"opus"',
        means:
          "新しい Claude Code のセッションが始まる --model。DevHub は必ず 1 つ指定するので、Claude 自身の既定には任せない。args に --model があるプロファイル (やそれで始めたエージェント) は自分のものを使う。入力欄のモデル選択の「既定にする」がここに書く。",
        example: '"sonnet"',
      },
      {
        key: "agents.claude.effort",
        type: '"low" | "medium" | "high" | "xhigh" | "max"',
        default: '"medium"',
        means:
          "新しい Claude Code のセッションが始まる --effort (プロファイルの args になければ)。再開したセッションは自分のモデルのまま、この effort で始まる。",
        example: '"high"',
      },
      {
        key: "agents.claude.mode",
        type: '"default" | "acceptEdits" | "plan" | "auto" | "dontAsk" | "bypassPermissions"',
        default: '"auto"',
        means:
          "新しい Claude Code のセッションが始まる権限モード --permission-mode (プロファイルの args に --permission-mode も --dangerously-skip-permissions もなければ)。再開したセッションもこのモードで始まる。auto は Claude 自身の判定に任せ、判定で決まらないものだけが権限の確認で止まる。オーケストレータの管理下のエージェントなら、その確認はエスカレーションとしてボードに出る。入力欄の権限の選択の「既定にする」がここに書く。",
        example: '"acceptEdits"',
      },
      {
        key: "agents.codex.model",
        type: "string",
        default: '"gpt-6.2-sol"',
        means:
          "新しい Codex のセッションが始まるモデル (-c model=… で渡す。プロファイルの args に -c model= がなければ)。",
        example: '"gpt-6.1-sol"',
      },
      {
        key: "agents.codex.effort",
        type: "string (Codex が取る reasoning effort)",
        default: '"medium"',
        means:
          "その reasoning effort (-c model_reasoning_effort=…。プロファイルの args になければ)。",
        example: '"high"',
      },
      {
        key: "agents.codex.mode",
        type: '"read-only" | "auto" | "full-access"',
        default: '"auto"',
        means:
          "その権限モード: 承認の方針とサンドボックスの組 (-c approval_policy=… と -c sandbox_mode=…。プロファイルの args にどちらの -c も、承認やサンドボックスのフラグもなければ)。auto は workspace-write のサンドボックスで、承認の要求を Codex の自動レビューに回す。read-only は読み取り専用で要求は人に、full-access はサンドボックスも承認もなし。再開したセッションもこのモードで始まる。",
        example: '"read-only"',
      },
    ],
  },
  {
    header: "[secrets]",
    docs: "docs/secrets.md",
    note: "シークレットの値はどの設定にも書かない。設定に書くのは参照だけ: devhub://<名前空間>/<名前> (DevHub の保存先。macOS ではキーチェーン、ほかでは 0600 のファイル) か op://<保管庫>/<項目>/<フィールド> (1Password。DevHub が [runtimes] op の 1Password CLI で読む。読むたびに 1Password が承認を求めることがあり、[secrets] remember_until_quit に保管庫を書けば DevHub を終えるまで値を覚える)。DevHub の保存先の値は `pbpaste | devhub --tell secrets set <参照>` で入れる。`devhub --tell secrets refs` は設定が名指す参照とその場所を、`devhub --tell secrets migrate` は参照より前の形 (名前だけのシークレット、api_key_secret、プロファイルの secrets) を参照に移す。",
    keys: [
      {
        key: "secrets.for_agents",
        type: "array of secret references",
        default: "[]",
        means:
          "エージェントが自分の求めで DevHub に使ってもらえる参照 (コマンドに渡す値など)。ここにないものはエージェントの求めでは使わない。マスターが設定に書いたもの (API キー、プロファイルの secret_env、拡張機能のスロット) にはいらない。エージェントがブラウザの欄に入れるよう頼める (browser fill-secret。ブラウザの許可「ログイン情報を入力する」が要り、入力のたびにマスターが承認する)。",
        example: '["devhub://local/github-token"]',
      },
      {
        key: "secrets.remember_until_quit",
        type: "array of sources (devhub://<名前空間> か op://<保管庫>)",
        default: "[]",
        means:
          "一度読んだ値を DevHub が終わるまで覚えておく出どころ。ないもの (既定) は使うたびに読み直す。`secrets set` や `secrets delete`、設定の変更で覚えた値は捨てる。",
        example: '["devhub://work"]',
      },
      {
        key: "secrets.agent_access",
        type: 'string array of "secrets_for_programs"',
        default: "[]",
        means:
          'エージェントのブラウザの外の許可の既定 ([browser] agent_access のブラウザの許可と同じ仕組み)。エージェントごとに、マスターがそのエージェントのステータスバーの許可の項目 (またはコマンド agent_access_secrets_for_programs) でチェックを付け外しするまで、この値に従う (付け外しは DevHub を終えるまで続き、保存されない。付け外ししていないエージェントには、この値の変更がすぐ届く): "secrets_for_programs" (コマンドと SSH にシークレットを渡す: [secrets] for_agents のシークレットをコマンドに環境変数か標準入力で、ssh にパスワード、鍵のパスフレーズ、鍵での署名を渡すよう頼める。渡すたびにマスターが承認する)。決めるのはマスター: エージェントは頼まれずにこのキーを書かない。',
        example: '["secrets_for_programs"]',
      },
    ],
  },
  {
    header: "[credentials]",
    docs: "docs/secrets.md",
    note: "ブラウザのログイン情報の出どころ。サイトごとには何も書かない: ページのオリジンに合う項目が、ここに並べた出どころから見つかる。DevHub の項目は `devhub --tell secrets logins add` で入れる (ID・パスワード・ヒント。パスワードは標準入力から読み、DevHub の保存先にだけ置く)。エージェントが入力を頼めるのは、ブラウザの許可「ログイン情報を入力する」があるときだけで、入力のたびにマスターが承認する。",
    keys: [
      {
        key: "credentials.sources",
        type: "array of sources (devhub://<名前空間> か op://<保管庫>)",
        default: '["devhub://web"]',
        means:
          "ログイン情報を探す出どころ。この順に候補になる。devhub://<名前空間> は DevHub の項目のうちその名前空間に参照を置くもの。op://<保管庫> (1Password) はその保管庫のログイン項目で、ウェブサイトがページに合うもの (ユーザー名が ID、タグがヒント)。読めなかった出どころは、候補を探すときにその理由を言う。",
        example: '["devhub://web", "devhub://staging"]',
      },
    ],
  },
  {
    header: "[ssh]",
    docs: "docs/secrets.md",
    note: "DevHub 自身の ssh (SSH ワークスペースの接続) が何で認証するか。入り方ごとに 1 か所: パスワードは [credentials] sources のログイン情報 (オリジン ssh://<ホスト>)、DevHub が持つ鍵は [[ssh.keys]]、それ以外の鍵はマスター自身の ssh-agent (ここの agent。なければ DevHub を起動したときの SSH_AUTH_SOCK)。Tailscale SSH のホストには設定はいらない (認証はホストの側で、check のときのサインインは DevHub が知らせる)。ssh はホストが受け付ける方法を ~/.ssh/config のとおりに順に試す。",
    keys: [
      {
        key: "ssh.agent",
        type: "path (絶対か ~/。ssh-agent のソケット)",
        means:
          "DevHub 自身の ssh が、[[ssh.keys]] にない鍵を頼むマスター自身の ssh-agent。書かなければ、DevHub を起動したときの SSH_AUTH_SOCK のもの。1Password の SSH エージェントや、SSH_AUTH_SOCK と別のエージェントを使うときに書く。使うのは DevHub 自身の接続 (そのホストへの接続だと session-bind で確かめられたもの) だけで、エージェントの ssh は今までどおり SSH_AUTH_SOCK のエージェントだけに届く (ここのエージェントには届かない)。署名を承認するかはそのエージェントが決める (1Password からは、頼んでいるのは DevHub に見える)。ソケットに届かなければ、`devhub --tell secrets log` にその理由が出る。",
        example:
          '"~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"',
        machine: true,
      },
    ],
  },
  {
    header: "[[ssh.keys]]",
    docs: "docs/secrets.md",
    note: 'SSH の鍵。値はどこにも書かない: key は秘密鍵の中身を保存した参照、passphrase はパスフレーズの参照。key の鍵は DevHub 自身の SSH エージェントが署名のたびに参照から読んでメモリの中で署名し (ディスクに書かず、渡さない)、passphrase のある file の鍵も DevHub のエージェントがファイルを読んで復号し、署名する (パスフレーズは ssh にも誰にも渡さない)。SSH のパスワードは [credentials] sources のログイン情報で、オリジンは ssh://<ホスト>。DevHub 自身の SSH ワークスペースの接続は、ここの鍵と合うパスワードを承認なしで使う。エージェントの ssh が使うには「コマンドと SSH にシークレットを渡す」の許可と、そのたびのマスターの承認が要る (許可のないエージェントの ssh には、DevHub の鍵を見せもしない)。\n\n```toml\n[[ssh.keys]]\nkey = "devhub://ssh/deploy"\npassphrase = "devhub://ssh/deploy-pass"\nhosts = ["build.example.com"]\n\n[[ssh.keys]]\nfile = "~/.ssh/id_ed25519"\npassphrase = "op://Private/Laptop SSH/passphrase"\n```',
    keys: [
      {
        key: "ssh.keys[].key",
        type: "secret reference (file とどちらか一方)",
        means:
          "秘密鍵の中身 (OpenSSH の形か PEM。ssh-keygen が書いたファイルそのまま) を保存した参照。署名のたびに参照から読み、暗号化されていれば passphrase で復号して、DevHub のエージェントがメモリの中でだけ使う (公開鍵だけを DevHub を終えるまで覚える)。`devhub --tell secrets set devhub://ssh/deploy < ~/.ssh/deploy` で入れる。",
        example: '"devhub://ssh/deploy"',
      },
      {
        key: "ssh.keys[].file",
        type: "path (絶対か ~/。key とどちらか一方)",
        means:
          "このマシンの鍵のファイル (既定の名前か ~/.ssh/config の IdentityFile で ssh が使うもの)。ファイルはそのまま。passphrase があれば、DevHub のエージェントが署名のたびにファイルを読み、passphrase で復号してメモリの中で署名する。ssh はパスフレーズを聞かず、DevHub もパスフレーズを誰にも渡さない (askpass はパスフレーズの問いに答えない)。passphrase がなければ、ssh が自分でファイルを読む。",
        example: '"~/.ssh/id_ed25519"',
        machine: true,
      },
      {
        key: "ssh.keys[].passphrase",
        type: "secret reference",
        means:
          "鍵のパスフレーズを保存した参照。暗号化されていない鍵にはいらない。",
        example: '"devhub://ssh/deploy-pass"',
      },
      {
        key: "ssh.keys[].hosts",
        type: "array of host names (key の鍵だけ)",
        means:
          "この鍵で署名するホスト。ほかのホストへの接続には使わない。接続先は ssh が知らせるホスト鍵 (session-bind@openssh.com) で確かめ、その鍵が known_hosts でこの名前のものかを見る。ないとどのホストにも使う。",
        example: '["build.example.com"]',
      },
    ],
  },
  {
    header: "[claude]",
    docs: "docs/claude-billing.md",
    note: 'ここにキーは書かない: ここに書くのはキーの参照 (api_keys。DevHub の保存先 — macOS ではキーチェーン、ほかでは 0600 のファイル — に `devhub --tell secrets set <参照>` で入れたもの)。使う順は、まずサブスクリプション、DevHub が数えた支出が月の上限より下なら API キー (Agent SDK のバックエンド。プランの月の API クレジットで払える)、次にプランの追加の使用量、それから再び API キー。キーの作り方: サードパーティのアプリに API キーを渡す OAuth や CLI の道はない (Claude Code 自身の Console へのログインは Claude Code の中だけのもので、使い回せない) ので、マスターが Claude Console で作る。まず claude.ai でプランに Console の組織を結びつけ (Settings > Billing > API credits)、月のクレジットがそこに入るようにする。API キー: その組織で Console > Settings > API keys (platform.claude.com/settings/keys)。それから `pbpaste | devhub --tell secrets set devhub://local/anthropic-api-key` で入れ、api_keys = ["devhub://local/anthropic-api-key"] と書く。値は標準入力から読み、表示しない。',
    keys: [
      {
        key: "claude.api_switch",
        type: "bool",
        default: "false",
        means:
          "Claude の 5 時間か週の枠がいっぱいの間 (やエージェントが上限で止まったとき)、この Mac の Claude GUI エージェントを、番と番の間に同じセッションのまま、API キーで Agent SDK のバックエンドで動かす。枠がリセットされたら idle のときに CLI とサブスクリプションに戻る。その間に始まる新しい Claude のセッションは SDK で始まる。エージェントには API の印が出る。api_keys にキーが要る。",
        example: "true",
      },
      {
        key: "claude.api_switch_five_hour",
        type: '"ask" | "auto" | "never"',
        default: '"ask"',
        means:
          "api_switch がオンでキーが指定されているときに、Claude の 5 時間の上限で止まったらどうするか。ask: 止まったエージェントに「API で続ける」(すべてをすぐ API キーに切り替えて続ける) と「待つ」(リセットを待つ) を出し、通知はまとめて 1 つ。答えがなければリセットで消え、サブスクリプションでの再開はいつもどおり続く。auto: すぐ切り替える。never: いつも待つ。週の枠は、これによらず api_switch_weekly_percent でひとりでに切り替わる。",
        example: '"auto"',
      },
      {
        key: "claude.api_switch_weekly_percent",
        type: "integer 1–100",
        default: "100",
        means:
          "api_switch がオンのとき、Claude のエージェントが API キーに切り替わる週の枠の使用量。5 時間の枠は使い切ったとき (100) だけ切り替わる。下げると、週の枠の一部を自分の対話の作業に残せる。週の値がこれを下回り (5 時間が 100 未満) になったら、idle のときに戻る。100: 週を使い切ったときだけ。",
        example: "80",
      },
      {
        key: "claude.api_before_extra_usage",
        type: "bool",
        default: "true",
        means:
          "今月 DevHub が数えた API の支出が api_monthly_limit_usd より下なら、プランの追加の使用量より先に API キーを使う。false: 追加の使用量が先で、それがオフか使い切ったら API キー (やはり上限より下のときだけ)。",
        example: "true",
      },
      {
        key: "claude.api_monthly_limit_usd",
        type: "number >= 0 (USD)",
        default: "0",
        means:
          "DevHub が数えた API の支出の月の上限: DevHub 自身のエージェントがこの暦月 (UTC) に API バックエンドで行った要求を定価で数える。数えるのは DevHub 自身のキーの使用だけで、ほかでの使用は数えない。0: api_switch がオンでキーがあっても、DevHub は Claude を API で動かさない。0 より大きければ、数えた支出がそれより下で、API がクレジットの残高不足を返していない間だけ API キーを選ぶ (週の切り替え、5 時間の auto と ask、新しいセッション)。上限に達すると、API のエージェントは idle のときにサブスクリプションに戻り、通知は 1 つ。プランのクレジットか予算の許す値にする。何も仮定しない。",
        example: "50",
      },
      {
        key: "claude.accounts",
        type: "array of agent profile ids (kind claude)",
        default: "[]",
        means:
          '複数の Claude のサブスクリプション。1 つにつき 1 プロファイル (それぞれの CLAUDE_CONFIG_DIR でサインイン済み) を、使う順に。この Mac の GUI エージェントのアカウントが尽きたら (枠が切り替えの点に達したか、番が上限で止まった)、エージェントは番と番の間に同じ会話のまま、余裕のある次のアカウントで続ける: セッションファイルをそのアカウントの設定ディレクトリーに写し、CLI が再開する。すべてのアカウントが尽きてはじめて api_switch (API キー) かリセット待ちになる。切り替えのたびに通知 1 つとログ 1 行。空か 1 アカウント: アカウント間で切り替えない。各 id は kind claude のエージェントプロファイル。例: ["claude", "claude-b"] と、env で CLAUDE_CONFIG_DIR を自分のディレクトリー (絶対パス) にした 2 つ目のプロファイル。docs/multi-account.md を参照。',
        example: '["claude"]',
      },
      {
        key: "claude.api_keys",
        type: "array of secret references",
        default: "[]",
        means:
          "API バックエンドの API キーを、シークレットの参照で、使う順に (1 つのキーは 1 つだけの並び)。devhub://<名前空間>/<名前> は DevHub の保存先 (`pbpaste | devhub --tell secrets set <参照>`)、op://… は 1Password (この起動で読むのに失敗するまでは使えるキーと見なす)。Agent SDK のバックエンドを始めるたびに DevHub が値を読み、ブリッジが読んで消すファイルで渡す。SDK の env オプション (ANTHROPIC_API_KEY) にだけ入る。使っているキーを API がクレジット不足で断ったら、API のエージェントは次のキーで続ける。すべてのキーが断られてはじめて API は尽きる。claude.accounts とは独立: クレジットはサブスクリプションではなくキーの Console の組織のもの。空: キーなし、API では動かさない。",
        example:
          '["devhub://work/anthropic-api-key", "devhub://local/anthropic-api-key.personal"]',
        machine: true,
      },
    ],
  },
  {
    header: "[[agent_profiles]]",
    docs: "docs/agent-gui.md",
    keys: [
      {
        key: "agent_profiles[].id",
        type: "string slug, 重複なし (必須)",
        means: `プロファイルの id (\`--profile\`)。${reservedProfileIdRule()} そうしたプロファイルのあるファイルも読み込むが、そのプロファイルは使わず、通知で伝える。`,
        example: '"claude-work"',
      },
      {
        key: "agent_profiles[].display_name",
        type: "string (required)",
        means: "選択肢での名前。",
        example: '"Claude (work)"',
      },
      {
        key: "agent_profiles[].kind",
        type: '"codex" | "claude" | "cursor" | "opencode" | "acp" | "custom" (required)',
        means:
          "どの CLI か。エージェントは GUI で始まる (custom だけはターミナル: DevHub が読めるプロトコルがない)。表示を選ぶ設定はない。acp: 標準入出力で Agent Client Protocol を話す任意のエージェント。command と args だけで始める。",
        example: '"claude"',
      },
      {
        key: "agent_profiles[].command",
        type: "string",
        means:
          "プログラム。なし: その kind のもの (claude、codex、cursor-agent、opencode)。acp と custom では必須。",
        example: '"~/.local/bin/claude"',
        machine: true,
      },
      {
        key: "agent_profiles[].args",
        type: "string array",
        means:
          "毎回の起動に足す引数。キーは書かない: --api-key や --token のあるプロファイルは始めない (そのファイルも通知付きで読み込む)。キーは secret_env で指定する。",
        example: '["--model", "opus"]',
      },
      {
        key: "agent_profiles[].env",
        type: "table NAME = string",
        means: `CLI の環境。キーは書かない: ${secretRuleSentence()} 値のあるものは保存せず、ファイルにそれがあるプロファイルは始めず、そう通知する。ほかの設定は動く。設定ウインドウはその値を "${PLAINTEXT_KEPT}" と見せ、ウインドウには送らない。そのままなら保存はファイルの値を保ち、代わりに入力したものは断る。空の値はよい: CLI が受け継ぐキーを取り除く。`,
        example: '{ CLAUDE_CONFIG_DIR = "~/.claude-work" }',
      },
      {
        key: "agent_profiles[].secret_env",
        type: "table NAME = secret reference",
        means:
          "値がシークレットの変数を、その参照で: devhub://<名前空間>/<名前> (DevHub の保存先。`pbpaste | devhub --tell secrets set <参照>` で入れる) か op://<保管庫>/<項目>/<フィールド> (1Password。DevHub が op で読む)。DevHub は起動のたびに値を読み、プログラムが動くマシンの ~/.devhub/secrets (0600、そのログインの 0700 のディレクトリー) のファイルに接続の標準入力で書き、起動はプログラムを始める直前にそれを読んで消す。GUI エージェントのホストは CLI を始めるたびに読むので、DevHub はそのたびに置き直す (再起動すればその後保存先に入れたキーも使う)。読まれずに残ったファイルは、そのマシンへの次の書き込みが 10 分を過ぎたものを消す。値は設定にも argv にもログにも出ない。変数は env かここのどちらか一方に書く。env に devhub:// と書いても参照ではなくその文字列のまま渡る。",
        example: '{ CURSOR_API_KEY = "devhub://local/cursor-api-key" }',
      },
      {
        key: "agent_profiles[].hidden",
        type: "boolean (既定 false)",
        means:
          "新しいエージェントの選択肢やメニューに出さない。[orchestrator.purposes] と Orchestrator は使える (メンバーのプロファイルを選ぶリーダーには profile list が見せる)。",
        example: "true",
      },
      {
        key: "agent_profiles[].description",
        type: "string (300 文字まで)",
        means:
          "得手不得手: リーダーが起動のたびに、プランの残りとあわせて各メンバーのプロファイルを選ぶ材料 (devhub --tell profile list と、プロファイルのない起動の断り。いまメンバーが動けるプロファイルを並べる)。その選択のために書く: 向いている作業、苦手な作業。",
        example: '"cheap and fast: mechanical edits, lookups"',
      },
      {
        key: "agent_profiles[].advisor",
        type: "string (kind claude のみ)",
        means:
          "Claude の advisor ツールが相談するモデル。プロファイルの args のあとに --advisor <model> として渡す (args の --advisor が優先)。Opus に聞く Sonnet のエージェント向け。",
        example: '"opus"',
      },
      {
        key: "agent_profiles[].bare",
        type: "boolean (kind claude か codex)",
        means:
          "セッションを素で始める: GUI のみ、ツールなし、CLI のものの代わりに 1 行のシステムプロンプト。設定、CLAUDE.md / AGENTS.md、MCP サーバー、スキル、プラグイン、フック、DevHub 自身の指示やスキルもなし。モデルと effort はプロファイルのまま (args、[agents.<cli>])。言葉だけで済む問いに最も速く安い — DevHub の短い問いのための quick_text の用途のプロファイル。quick_text とスクリーナーでは、bare のプロファイルはセッションを作らず、CLI の一発の実行 (Claude は claude -p、Codex は codex exec) で答える: 行もペインもなく、問いごとに 1 つのプロセス。作業するエージェントには使えない: ツールがないので devhub CLI もなく報告できないため、ゲートの確認役は飛ばし (並びにないものとして)、profile list は member: no とし、タスクや Orchestrator の側からこれを指す --profile は断る。マスター自身の GUI エージェントは始められる。なし: false。",
        example: "true",
      },
    ],
  },
  {
    header: "[agent_actions.<trigger>.<id>]",
    docs: "README.md#agent-actions-and-smart-buttons",
    keys: [
      {
        key: "agent_actions.*.*.display_name",
        type: "string",
        means:
          "アクションのラベル。トリガー: issue、commit、push、pull_request、draft_pull_request、unresolved_review_comments、ci_failing、always。組み込みの id なら変更し、新しい id なら足す。",
        example: '"Answer the reviewers"',
      },
      {
        key: "agent_actions.*.*.template",
        type: "string ({{VARS}} 入り)",
        means: "エージェントに送る文言。",
        example: '"{{PR_URL}} のレビューに対応して"',
      },
      {
        key: "agent_actions.*.*.confirm_before_send",
        type: "bool",
        means:
          "先に文言を見せて確かめる (既定は Smart Button で false、issue と自分のもので true)。",
        example: "true",
      },
      {
        key: "agent_actions.*.*.button",
        type: "bool (issue には使えない)",
        means: "Smart Button として描く (既定 true)。",
        example: "false",
      },
      {
        key: "agent_actions.*.*.enabled",
        type: "bool",
        means: "false は組み込みのものを消さずに隠す。",
        example: "false",
      },
      {
        key: "agent_actions.*.*.order",
        type: "int",
        means: "トリガーのアクションの中での位置。",
        example: "1",
      },
    ],
  },
  {
    header: "[[workspace_sources]]",
    docs: "README.md",
    keys: [
      {
        key: "workspace_sources[].type",
        type: '"filesystem" | "command" | "date" (required)',
        means: "ワークスペースの選択肢のフォルダーをどこから取るか。",
        example: '"filesystem"',
      },
      {
        key: "workspace_sources[].id",
        type: "string slug, 重複なし (必須)",
        means: "ソースの id。",
        example: '"src"',
      },
      {
        key: "workspace_sources[].path",
        type: "string path (filesystem、date)",
        means: "filesystem: 探すフォルダー。date: 日付の印入りのパス。",
        example: '"~/src"',
        machine: true,
      },
      {
        key: "workspace_sources[].min_depth",
        type: "int (filesystem)",
        means: "並べる最も浅い階層。",
        example: "1",
      },
      {
        key: "workspace_sources[].max_depth",
        type: "int (filesystem)",
        means: "探す最も深い階層。",
        example: "3",
      },
      {
        key: "workspace_sources[].kinds",
        type: 'array of "directory" | "git_repository" | "git_worktree" (filesystem)',
        means: "並べるもの。既定は directory。",
        example: '["git_repository", "git_worktree"]',
      },
      {
        key: "workspace_sources[].include_hidden",
        type: "bool (filesystem)",
        means: "ドットで始まるフォルダーにも入る。",
        example: "true",
      },
      {
        key: "workspace_sources[].exclude_names",
        type: "string array (filesystem)",
        means: "入らないフォルダーの名前。",
        example: '["node_modules", "target"]',
      },
      {
        key: "workspace_sources[].create_if_missing",
        type: "bool (date)",
        means: "今日のフォルダーがなければ作る (既定 true)。",
        example: "false",
      },
      {
        key: "workspace_sources[].command",
        type: "string array (command)",
        means: "1 行に 1 つフォルダーを出すプログラム。",
        example: '["ghq", "list", "-p"]',
        machine: true,
      },
      {
        key: "workspace_sources[].timeout_ms",
        type: "int (command)",
        means: "動いてよい時間 (既定 2000)。",
        example: "5000",
      },
    ],
  },
  {
    header: "[orchestrator]",
    docs: "docs/orchestrator.md#settings-orchestrator",
    note: "Orchestrator の動き方 (その charter) は DevHub のもの。ルート自身のスキル (make-progress など) が足すのはチームの知識だけ (チームのレーンや列の扱いなど) で、イベントの扱い、エスカレーション、ゲート、配送を言い直さない。書き方は /devhub-orchestrator スキルを見る。",
    keys: [
      {
        key: "orchestrator.root",
        type: "string: 絶対パスか ~/ のパス",
        default: '"~/orchestrator"',
        means:
          "Orchestrator が動くフォルダー。そのスキルはこのフォルダーのもの。",
        example: '"~/work/orchestrator"',
        machine: true,
      },
      {
        key: "orchestrator.model",
        type: "string",
        means:
          "Orchestrator のセッションの --model。なし: agents.claude.model。",
        example: '"opus"',
      },
      {
        key: "orchestrator.effort",
        type: '"low" | "medium" | "high" | "xhigh" | "max"',
        means: "Its --effort; unset: agents.claude.effort.",
        example: '"high"',
      },
      {
        key: "orchestrator.env",
        type: "table NAME = string",
        default: "{}",
        means: `すべての Orchestrator のセッションの環境。プロファイルと同じ規則でキーは書かない: ${secretRuleSentence()} 値のあるものは保存せず、ファイルにそれがある間は Orchestrator のセッションを始めず、そう通知し続ける。`,
        example: '{ CLAUDE_CODE_AUTO_COMPACT_WINDOW = "256000" }',
      },
      {
        key: "orchestrator.secret_env",
        type: "table NAME = secret reference",
        default: "{}",
        means:
          "すべての Orchestrator のセッションの、値がシークレットの変数を参照で。agent_profiles[].secret_env と同じ規則。",
        example: '{ GH_TOKEN = "devhub://local/github-token" }',
      },
      {
        key: "orchestrator.usage_limit_percent",
        type: "number 1–100",
        default: "90",
        means:
          "使用量の枠がこのパーセント以上のプロバイダーは、リセットされるまで [orchestrator.purposes] で飛ばし、そのプロファイルでのメンバーの起動を断る (profile list: member: no)。",
        example: "85",
      },
      {
        key: "orchestrator.event_prompt",
        type: "string ({EVENT} (か {EVENT_JSON}) 入り)",
        means:
          "イベントを届けるたびの文言。なし: DevHub の既定。スキルを呼んでもよい。",
        example: '"/make-progress {EVENT}"',
      },
      {
        key: "orchestrator.init_prompt",
        type: "string ({EVENT} 入り)",
        means: "最初の配送の文言。なし: event_prompt。",
        example: '"/start-orchestrating {EVENT}"',
      },
      {
        key: "orchestrator.worker_guide",
        type: "string (multi-line)",
        means:
          "各メンバーのプロファイルを選ぶ方針を自然な言葉で。リーダーの charter に入り、リーダーは起動のたびに各プロファイルの説明とプランの残り (profile list) から --profile を選ぶ。なし: 短い組み込みの既定。",
        example:
          '"""\n残りが同じくらいなら Claude を優先。設計の判断が要る仕事は説明に「設計」とあるものから。\n"""',
      },
      {
        key: "orchestrator.texts",
        type: "table NAME = string",
        default: "{}",
        means:
          "DevHub の差し込み文面 (メンバーとリーダーに伝えること: 話し手の頭、答え、促し、fork の枠) を名前で置き換える。それぞれ自分の {PLACEHOLDER} だけを取り、知らない名前やプレースホルダーは断る。名前と既定は下の「差し込み文面」。",
        example: '{ leader_prefix = "リーダー: " }',
      },
      {
        key: "orchestrator.events",
        type: 'string array of type patterns ("*", "task.*", "!timer.*")',
        default: '["*"]',
        means: "どのイベントの種類が届くか。",
        example: '["*", "!timer.*"]',
      },
      {
        key: "orchestrator.permissions",
        type: 'string array of devhub --tell command prefixes ("agent stop", "task")',
        default: JSON.stringify(DEFAULT_ORCHESTRATOR_PERMISSIONS),
        means:
          "Orchestrator が聞かずに実行してよいもの: DevHub が Orchestrator のすべてのセッションの最初のメッセージでマスターに代わってこの許可を言い、auto モードの分類器がマスターの言葉として受け取る (--allowedTools の規則ではないので、呼び出しごとに判断される)。取り消せない操作 (delete、force、push、merge、release、deploy、publish) は決して許さない。",
        example: '["agent new", "agent stop", "escalation screen", "task"]',
      },
      {
        key: "orchestrator.saving_threshold",
        type: "number 1-100 (percent)",
        default: "80",
        means:
          "アカウントのどれかの枠 (7 日の Opus のようなモデルごとの週は数えない) がこのパーセントになるとフルから節約に切り替わり、リセットされると戻る。節約は同時に動く数が少ないフル (リーダーの番 2 つ、動くタスク 2 つまで) で、ほかは変わらない。",
        example: "70",
      },
      {
        key: "orchestrator.max_running",
        type: "int 1-20",
        default: "5",
        means: "フルのときに同時に動かすタスク (節約とオフでは 2 まで)。",
        example: "3",
      },
      {
        key: "orchestrator.fork_deliveries",
        type: "bool",
        default: "true",
        means:
          "DevHub が配送ごとに Orchestrator のセッションを fork する。false: Orchestrator が自分で fork する。",
        example: "false",
      },
    ],
  },
  {
    header: '[orchestrator.purposes] <purpose> = ["<profile id>", …]',
    docs: "docs/orchestrator.md#purposes-orchestratorpurposes",
    note: 'リーダーが選ぶ場のない、DevHub 自身の起動のプロファイル: 短い文の手順、スクリーナー、ゲートの確認役。用途ごとにプロファイル id の並び (1 つでもよい) を優先順に書く。新しいセッションは並びの最初の使えるプロファイル (スクリーナーなら次に quick_text のもの) をそのプランで使い、どのプランも使えないときだけ有料の道 (Claude の API キーか追加の使用量) を取る。メンバーのプロファイルはどの用途のものでもない: リーダーが起動のたびに各プロファイルの説明とプランの残り (devhub --tell profile list) から選んで --profile で指す。素のもの、GUI がないもの、いま上限のものは断る。リーダーとその fork は [orchestrator] の model / effort で動く。用途が選ぶのはプロファイルだけで、モデル、ツール、bare はプロファイルのもの。古い `[orchestrator.tiers]`、`purposes.handler`、メンバーの用途 (`chore`、`research`、`solver`、`review_light`、`review_deep`) は断る。\n\n```toml\n[orchestrator.purposes]\nquick_text = ["quick-bare"]  # 短い問い\nscreener = ["quick-bare"]  # スクリーナー。なし: quick_text のもの\ngate_checker = ["claude-haiku", "codex-mini"]\n\n[[agent_profiles]]\nid = "quick-bare"\ndisplay_name = "Quick (bare)"\nkind = "claude"\nargs = ["--model", "haiku", "--effort", "low"]  # 小さいモデル、低い effort\nbare = true\nhidden = true\n```',
    keys: [
      {
        key: "orchestrator.purposes.quick_text",
        type: "GUI プロファイルの id、または優先順のその並び",
        means:
          "DevHub の短い文の手順。bare = true のプロファイルなら CLI の一発の実行 (claude -p、codex exec)、そうでなければこのプロファイルの新しい GUI セッション: 開いているエスカレーションが 5 つより多いとき、言葉での答えが関わるものを、答えが行ったあとに選ぶ (なし: すべて並べる)。10 分の待ちの確かめのために、メンバーの長い番を判断する (なし: 確かめない)。DevHub が自分で上げた困りごとを、人に知らせる前に読み、なぜうまくいかなかったかを報告に足す (なし: 足さずに知らせる)。この並びの最初の使えるプロファイルを、bare でもそうでなくても使い、ほかは使わない。新しいセッションは最初の使えるプロファイル (サブスクリプションが先、次に有料の道。上限に近くなく、入っているもの) で始まる。",
        example: '["claude"]',
      },
      {
        key: "orchestrator.purposes.screener",
        type: "GUI プロファイルの id、または優先順のその並び",
        means:
          "スクリーナー: 各メンバーのエスカレーションを、その文だけから最初に読み、差し戻すか、マスターかリーダーに回す一発の問い (bare のプロファイルなら CLI の一発の実行、そうでなければ新しい GUI セッション)。この並びの最初の使えるプロファイルを、bare でもそうでなくても (1 回の文の答えで devhub CLI なし) 使い、プロファイルのまま (自分のモデルと args) 動かす。なしか使えるものがない: quick_text の並び。そこにもなければリーダーだけで審査する。",
        example: '["claude"]',
      },
      {
        key: "orchestrator.purposes.gate_checker",
        type: "GUI プロファイルの id、または優先順のその並び",
        means:
          "各ゲートの条件が満たされたかだけを確かめる軽いモデル (gate.check のイベントの配送): fork ではない短い新しいセッション。kind は問わないが、bare のプロファイルは使えない (devhub CLI で答えるため)。なし: Orchestrator 自身のプロファイル。新しいセッションは最初の使えるプロファイル (サブスクリプションが先、次に有料の道。上限に近くなく、入っているもの) で始まる。",
        example: '["claude"]',
      },
    ],
  },
  {
    header: "[orchestrator.github]",
    note: 'レーンや担当者は Project のワークフローを通してだけ意味を持つ: DevHub はどちらにも自前の規則を持たない (ほかの人が担当する開いた Issue も、状態がそう言わない限り作業する。事実 issue.assigned_to_me、issue.assigned、issue.assignees がそれを言う)。blocked_lanes と quiet_lanes はなくなった (これを名指して断る)。作業がゲートを待つレーンは work = "waiting" の状態、マスターがカードを置いておくレーンは work = "paused"。状態は重なってはならない (完全に当てはまるものが複数あれば選択であって、先勝ちではない):\n\n```toml\n[orchestrator.github]\nprojects = ["my-org/7"]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "work"\nwork = "active"\nprimary_entry_point = true\nentry = { assign_to_me = true }\nwhen = [\n  { fact = "issue.state", equals = "open" },\n  { fact = "issue.assigned_to_me", equals = true },\n  { fact = "issue.lane", equals = "Blocked", not = true },\n  { fact = "issue.lane", equals = "Parked", not = true },\n]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "blocked"\nwork = "waiting"\nwhen = [\n  { fact = "issue.state", equals = "open" },\n  { fact = "issue.assigned_to_me", equals = true },\n  { fact = "issue.lane", equals = "Blocked" },\n]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "parked"\nwork = "paused"\nwhen = [\n  { fact = "issue.state", equals = "open" },\n  { fact = "issue.assigned_to_me", equals = true },\n  { fact = "issue.lane", equals = "Parked" },\n]\n\n# 割り当ての意味はワークフローが言う (組み込みで読むものはない):\n# ここでは自分に割り当てられていない開いた Issue は、誰も促さずに 待機 (担当が他の人) として待つ。\n[[orchestrator.github.workflows."my-org/7"]]\nname = "担当が他の人"\nwork = "paused"\nmute = ["ci_failing", "review_comments"]  # ほかの人のものの間は、失敗した CI と未解決のレビュースレッドを知らせない\nwhen = [{ fact = "issue.state", equals = "open" }, { fact = "issue.assigned_to_me", equals = false }]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "done"\ndone = "auto"\nwhen = [{ fact = "issue.state", equals = "closed" }, { fact = "cards.all_closed", equals = true }]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "closed, pull request open"\nwork = "paused"\nwhen = [{ fact = "issue.state", equals = "closed" }, { fact = "cards.all_closed", equals = false }]\n```\n\nマスターの許しがなければ入れない状態は approval = "<step>" でそう言う (例: approval = "merge" の "merge" の状態): その工程についてのメンバーのエスカレーション (工程を名指す --step) に、そのときのタスクの前提で「すすめてよい」と答えられてはじめて入る。留まるのは止めず、出ると許しを使い切る。マスターの許しがなければ出られない状態は exit_approval = "<step>" でそう言う (approval と同じく求めて記録する)。どちらかの守りを工程なしで越える GitHub での移動 — エージェントによるものかマスターによるものか DevHub には見分けられない — は書き戻さない: 移動ごとに 1 度、メンバー (戻すか工程を求める)、リーダー、マスターに伝え、その間はどの状態でもないものとして数える。ほかの状態は { fact = "approved", contains = "<step>", not = true } で工程がまだ進んでいないことを言う — 1 つのレーンに前とあとの 2 つの状態。工程はどれかの状態の approval でなければならない。状態の done はそこでタスクをどう完了するかを言う: done = "confirm" は task done で作業の完了を宣言し、マスターが確かめる (done のエスカレーション)。done = "self" は task done で確かめずにすぐ閉じる。done = "auto" はタスクがその状態に入るとすぐ DevHub が規則で閉じる (エージェントの番なし。そこで作業する者はいないので work、entry、drop を取らず、自分の条件が要る。そこでの task done もすぐ閉じる)。done がなければ、その状態では task done を断る。事実 cards.all_closed は、タスクの Issue とそのすべての PR が閉じたかマージ済みと読めたら true。work = "complete"、done_allowed、done_confirm はなくなった (done を名指して断る)。Issue がどのワークフローにもない (default_workflow もない) タスクにワークフローはない: 作業は自由で task done もできる。requires_review と事実 report.accepted はなくなった (approval を名指して断る)。',
    keys: [
      {
        key: "orchestrator.github.projects",
        type: 'string array "OWNER/NUMBER"',
        default: "[]",
        means:
          "開いていてマスターに割り当てられた項目が対象になる Projects (v2) のボード。任意: なければ対象は空で、タスクが結びつけた項目 (とその PR の詳細) はそれでも読む。",
        example: '["my-org/7"]',
      },
      {
        key: "orchestrator.github.interval",
        type: "duration string (30s 以上)",
        default: '"90s"',
        means: "GitHub を読む基本の間隔。延びることはあっても縮まない。",
        example: '"3m"',
      },
      {
        key: "orchestrator.github.default_workflow",
        type: 'string "OWNER/NUMBER" (workflows のどれか)',
        means:
          "制御する Issue がワークフローのあるどの Project にもないタスクのワークフロー。なし: そうしたタスクにワークフローはなく、作業は自由。",
        example: '"my-org/7"',
      },
      {
        key: "orchestrator.github.workflows",
        type: "table of Project references to arrays of workflow states",
        means:
          '結びつけた Issue と、登録した Project で見た事実からタスクを分類する。各状態は条件、作業のモード、任意の entry の置き場所を宣言する。Project ごとにちょうど 1 つの状態が primary_entry_point = true で entry を持つ: DevHub の起動時、Issue がどの状態にも当てはまらないタスクはすべてそこへ入れる (ログに残し、リーダーに伝える)。approval = "<step>" の状態には、その工程についてのメンバーのエスカレーション (--step) にマスターの答えが「すすめてよい」のときだけ入る (留まるのは止めず、出ると使い切る)。exit_approval = "<step>" の状態はそれがあるときだけ出られる。どちらかを工程なしで越える GitHub での移動は、移動ごとに 1 度メンバー、リーダー、マスターに伝え、書き戻さない。事実 approved (contains = "<step>"、not = true) は、その工程がまだ進んでいない間だけ状態に当てはまる (1 つのレーンの 2 つの状態のため)。done はその状態でのタスクの完了の仕方: "confirm" (task done が done を上げ、マスターの 完了 で閉じる)、"self" (task done で確かめずにすぐ閉じる。完了 と同じ)、"auto" (タスクがその状態に入るとすぐ DevHub が規則で閉じる — いつかは自分の when が言う。例: { fact = "cards.all_closed", equals = true }。エージェントを止め、ワークツリーを消す。そうした状態は work も entry も持たない)。done がなければ、そこでは task done を断る。drop = true の状態 (entry や primary_entry_point とは使えない) のタスクは規則で外す: DevHub は追跡をやめてリーダーに伝える。GitHub には触れない。状態の mute = ["ci_failing", "review_comments", …] は、タスクがその状態にある間は知らせない、タスクのカードで見るイベント (ci_failing、review_comments、review_approved、changes_requested、conflict、comment、mention、pr_closed、issue_closed、pr_under_closed_issue、cards_closed) を並べる。docs/orchestrator.md の Project workflows を参照。',
        example:
          '{ "my-org/7" = [{ name = "open", work = "active", primary_entry_point = true, entry = { assign_to_me = true }, when = [{ fact = "issue.state", equals = "open" }, { fact = "issue.assigned_to_me", equals = true }] }, { name = "担当が他の人", work = "paused", when = [{ fact = "issue.state", equals = "open" }, { fact = "issue.assigned_to_me", equals = false }] }, { name = "closed", done = "auto", when = [{ fact = "issue.state", equals = "closed" }, { fact = "cards.all_closed", equals = true }] }] }',
      },
    ],
  },
  {
    header: "[orchestrator.auto_off]",
    keys: [
      {
        key: "orchestrator.auto_off.enabled",
        type: "bool",
        default: "false",
        means:
          "時間帯の中の毎正時に、Orchestrator をひとりでにオフにする (オンにはしない)。",
        example: "true",
      },
      {
        key: "orchestrator.auto_off.from",
        type: '"HH:MM" local',
        default: '"20:00"',
        means: "時間帯の始まり。",
        example: '"22:00"',
      },
      {
        key: "orchestrator.auto_off.until",
        type: '"HH:MM" (ローカル。日をまたいでよい)',
        default: '"05:00"',
        means: "終わり (含まない)。",
        example: '"06:00"',
      },
    ],
  },
  {
    header: "[[orchestrator.timers]]",
    keys: [
      {
        key: "orchestrator.timers",
        type: "array of tables",
        default: "[]",
        means: "timer.elapsed で Orchestrator を起こすタイマー。",
        example: '[{ name = "sweep", interval = "30m" }]',
      },
      {
        key: "orchestrator.timers[].name",
        type: "string (required)",
        means: "timer.elapsed が運ぶもの。",
        example: '"sweep"',
      },
      {
        key: "orchestrator.timers[].interval",
        type: "duration string (10s 以上、必須)",
        means: "間隔。",
        example: '"30m"',
      },
    ],
  },
];

/** Every entry, in the order above. */
export function configKeyReferences(): ConfigKeyReference[] {
  return CONFIG_REFERENCE.flatMap((section) => section.keys);
}

/** A value of an Editor setting as TOML writes it. */
function toml(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

/**
 * An Editor setting's entry, from its declaration (`model/editorSettings.ts`).
 * Its default is said in `means`, not as `default`: a value written in the
 * file is the file's even when it equals the default (`:set` says
 * `settings.toml` as its source).
 */
function editorSettingReference(
  setting: SettingDeclaration,
): ConfigKeyReference {
  const scopes = setting.scopes.filter((s) => s !== "global");
  return {
    key: setting.key,
    type: describeSchema(setting.schema),
    means: `${setting.description}デフォルトは ${toml(setting.default)}。${
      scopes.length > 0
        ? `エディタの \`:set\` で設定した${scopes.map((s) => SCOPE_WORDS[s]).join("・")}の値が優先される。`
        : ""
    }`,
    example: toml(
      typeof setting.default === "boolean" ? !setting.default : setting.default,
    ),
  };
}
