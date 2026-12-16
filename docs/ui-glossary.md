# UI 用語集

見た目（色・文字の大きさ・余白・アイコン・共通の部品）はデザイン言語（`docs/design-language.md`）に従う。

DevHub の画面（デスクトップアプリとスマートフォン用ページ）は日本語で表示する。ただし名前として働く英語の語は英語のまま残す（下の「英語のまま残すもの」）。
言語の切り替えはなく、i18n の仕組みも持たない。文字列はコードの中に日本語で直接書く。
新しい UI 文字列を足すときはこの用語集と文体に合わせる。

## 英語のまま残すもの

日本語 UI は「すべてを日本語にする」ことではない。英語の専門用語や固有名詞は、無理に訳すとかえって読みにくい。
VS Code の日本語表示と同じく、**名前として働く語は英語のまま**書き、文・動詞・ボタンの動作・説明だけを日本語にする
（「Orchestrator を再起動」「Scratch を選択」「Awake on」）。

### 画面に英語で出す語

| 種類                   | 語                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 製品名・固有名詞       | DevHub、Claude、Claude Code、Codex、GitHub、tmux、Issue、PR、CI、Vim                                                                                |
| DevHub の機能名        | Orchestrator、Scratch、Awake（Awake on / Awake off）、Smart Buttons、Agent Action、Token Manager、Task Manager、Notification History、Dev Container |
| モード                 | Orchestrator の Full / Saving / Off、ブラウザの Full / Secret Only / Off、Full Session、Secret container、GUI / TUI                                 |
| モデル・トークンの用語 | Context、Effort（low / medium / high / xhigh / max）、Compact、Auto-compact、Prompt cache、Extra usage、Advisor、モデル名                           |
| 識別子として働く設定値 | purpose（quick_text、screener、gate_checker）、コマンド ID、`settings.toml` のキーと値、イベント名（`gate.check` など）                             |

英語の語と日本語の間には半角空白を入れる（「Orchestrator の実行モード」）。括弧・句読点の隣には入れない（「（Orchestrator）」）。

### 画面に出ないもの（英語のまま）

- `devhub` CLI（Go）のヘルプと出力、`devhub --tell` の応答（エージェントが読む）
- `docs/` の文書、コードのコメント、ログ行、テスト名、コミットメッセージ
- 拡張機能 API の識別子
- エディタのモード名以外の Vim 由来の記法（`:w`、`<C-d>` など）。エラー番号（`E32:` など）はコアの文字列とテストに残るが、画面には出さない（下の「エディタ（Vim）」）

## 日本語で書くもの

- 文、動詞、説明、エラー・通知・空状態のメッセージ
- 操作のラベル（開く、閉じる、キャンセル、削除、再試行、保存…）
- 一般語として定着したカタカナ語（エージェント、ワークスペース、ターミナル、エディタ、ブラウザ、ペーン、タブ、ブランチ、コミット、プルリクエスト、プロファイル、トークン、サブスクリプション）
- エージェントに渡す日本語の指示文（`orchestratorCharter.ts`、`injectedTexts.ts`）と揃える役割・概念の語: マスター、リーダー、メインリーダー、メンバー、タスク、ゲート、エスカレーション、カード、ボード、レーン、ワークフロー。画面でも同じ語を使う

## 載せる情報を先に決める

画面にはその場で必要な情報だけを載せる。「ここに何か文言を入れるなら」という発想で足さない。

- コントロール（トグル、ボタン、選択肢）がすでに示している状態を、横の文で繰り返さない。
- 一覧の上に「これは〜の一覧です」という見出し文を置かない。
- 設定のヘルプは、ラベルと値から推測できず、知らないと困ること（結果・制約・単位）だけを 1 行で書く。既定値はコントロールが示すので書かない。
- 詳しい説明が要るものは `docs/` に書き、画面には置かない。

## 文体

- ボタン・メニュー・タブ・見出しなどのラベルは体言止め（「設定を開く」「再読み込み」）。
- 確認ダイアログの問いは「〜しますか？」。
- エラー、通知、トースト、空状態など、人に向けたメッセージは「です・ます」。
- 設定画面のヘルプ・注記など、項目を説明する文は常体（「〜する」「〜できる」）。
- 一つの面（ダイアログ、通知、ヘルプ欄）の中で常体と敬体を混ぜない。
- 括弧とコロンは全角括弧「（）」と半角コロン + 空白「: 」。キー表記の括弧は半角のままでよい（`保存 (⌘S)`）。
- 英単語・数字と日本語の間には半角空白を入れる（「ワークスペース 3 件」「Git リポジトリ」）。
- 件数は「N 件」「N 個」。英語の複数形の出し分けはしない。

## 用語

| 英語                          | 日本語                                  | 備考                                                                                                  |
| ----------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Agent                         | エージェント                            |                                                                                                       |
| Agent profile / profile       | エージェントプロファイル / プロファイル |                                                                                                       |
| API key                       | API キー                                |                                                                                                       |
| Approve / Allow               | 許可                                    | 拡張機能・権限                                                                                        |
| Accept                        | 承認                                    | 計画・入力要求                                                                                        |
| Back                          | 戻る                                    |                                                                                                       |
| Browser                       | ブラウザ                                |                                                                                                       |
| Built-in browser              | 内蔵ブラウザ                            | ワークスペースのブラウザ（タブごとにペーン）。「内蔵ブラウザで開く」                                  |
| Bug report                    | 不具合報告                              | Orchestrator。エスカレーションとは別。見た目はエスカレーションと同じ（ボタンは入力欄の上）            |
| Cancel                        | キャンセル                              |                                                                                                       |
| Card                          | カード                                  |                                                                                                       |
| Charter                       | 憲章                                    | Orchestrator。指示文と揃える                                                                          |
| Close                         | 閉じる                                  |                                                                                                       |
| Command line                  | コマンドライン                          |                                                                                                       |
| Container / Dev Container     | コンテナ / Dev Container                |                                                                                                       |
| Continue / Stop (held ask)    | 続ける (+N) / 打ち切る                  | 保留中の指名                                                                                          |
| Conversation                  | 会話                                    |                                                                                                       |
| Decline / Deny                | 拒否                                    |                                                                                                       |
| Default                       | 既定 / デフォルト                       | ピッカーでは「既定」、設定値では「デフォルト」                                                        |
| Delete                        | 削除                                    |                                                                                                       |
| Desktop notification          | デスクトップ通知                        | OS の通知                                                                                             |
| Dictation / Voice input       | 音声入力                                |                                                                                                       |
| Dismiss                       | 閉じる                                  | 不具合報告の特別なボタンにも（何も送らずに閉じる）                                                    |
| Done                          | 完了                                    |                                                                                                       |
| Editor                        | エディタ                                |                                                                                                       |
| Escalation                    | エスカレーション                        |                                                                                                       |
| Extensions                    | 拡張機能                                |                                                                                                       |
| Fork (delivery leader)        | リーダー（配信リーダー）                | 配信ごとのフォーク                                                                                    |
| Group ask                     | 指名                                    | 次の発言者を指すこと                                                                                  |
| Group chat / group            | グループ                                | GUI エージェントと人の会話                                                                            |
| Group message                 | 発言                                    | グループ。ターンの最終テキスト                                                                        |
| Handle                        | ハンドル                                | グループでの呼び名（@ で宛てる）                                                                      |
| Main leader                   | メインリーダー                          |                                                                                                       |
| Member / worker               | メンバー                                |                                                                                                       |
| Gate                          | ゲート                                  |                                                                                                       |
| Idle                          | 待機                                    |                                                                                                       |
| Install                       | インストール                            |                                                                                                       |
| Leader                        | リーダー                                |                                                                                                       |
| Master                        | マスター                                |                                                                                                       |
| Notice                        | お知らせ                                | 右上のアプリ内通知。設計文書ではアプリ内通知                                                          |
| Notice bound to a condition   | 条件の間のお知らせ                      | 条件が成り立つ間だけ出ている。閉じるボタンも時間切れもなく、履歴に残らない                            |
| Off / On                      | オフ / オン                             | 一般のトグル。Orchestrator のモードは英語の Off                                                       |
| Open                          | 開く                                    |                                                                                                       |
| Operated page (browser)       | エージェントが操作中のページ            | ターン中にエージェントが操作したブラウザのページ。ターンの終わりまで人の入力を受けない                |
| Pane                          | ペーン                                  |                                                                                                       |
| Phone                         | スマートフォン                          |                                                                                                       |
| Pull request                  | プルリクエスト                          |                                                                                                       |
| Recently Closed               | 最近閉じた項目                          |                                                                                                       |
| Reload                        | 再読み込み                              |                                                                                                       |
| Retry                         | 再試行                                  | 不具合報告にも（イベント、繰り返せる操作）                                                            |
| Reviewing / confirming        | 確認中                                  |                                                                                                       |
| Round                         | ラウンド                                | グループ。人の 1 通から                                                                               |
| Round budget                  | 議論の枠                                | グループ。指名で増える上限                                                                            |
| Settings                      | 設定                                    |                                                                                                       |
| Sign in / Sign out            | サインイン / サインアウト               |                                                                                                       |
| Skip                          | 飛ばす                                  | グループの番                                                                                          |
| Subagent                      | サブエージェント                        |                                                                                                       |
| Subscription                  | サブスクリプション                      |                                                                                                       |
| System browser                | システムブラウザ                        | OS の既定のブラウザ。「システムブラウザで開く」                                                       |
| Tab page                      | タブページ                              | エディタ                                                                                              |
| Take over (browser)           | 引き継ぐ                                | エージェントが操作中のページを人が引き受ける唯一の操作。返すと戻る                                    |
| Task                          | タスク                                  |                                                                                                       |
| Terminal                      | ターミナル                              |                                                                                                       |
| Trust                         | 信頼                                    |                                                                                                       |
| Turn                          | ターン                                  |                                                                                                       |
| Update                        | 更新                                    |                                                                                                       |
| Waiting (agent status)        | 応答待ち                                | サイドバーの状態表示                                                                                  |
| Waiting (task) / queued       | 待機 / 待機中                           |                                                                                                       |
| Window                        | ウインドウ                              |                                                                                                       |
| Window's page                 | ウインドウのページ                      | Task Manager の行。ウインドウ全体を描く一つのページ（サイドバー・エージェント・お知らせ・質問も含む） |
| Working                       | 処理中                                  |                                                                                                       |
| Workspace                     | ワークスペース                          |                                                                                                       |
| Worktree                      | ワークツリー                            |                                                                                                       |
| 5-hour window / weekly window | 5 時間枠 / 週間枠                       |                                                                                                       |

## エディタ（Vim）

- エディタが言うことは DevHub の UI と同じ平易な日本語で、ファイルがあればその名前を出す（`"a.txt" に保存していない変更があります`）。Vim のエラー番号（`E32:`、`E486:`）と DevHub 独自の `E: ` は、コアの文字列の先頭に残る（テストと `feedback.ts` が読む）が、画面に出す前に外す。本文は Vim の訳語に倣わず、何が起きたかを短く言う（`見つかりません: foo`、`引数が正しくありません`、`そのコマンドはありません`）。
- main が返す理由も同じ言葉にする。よくある OS のエラー（`EACCES`、`ENOSPC` など）は英語のまま出さない（`権限がありません`、`ディスクに空きがありません`）。
- モード名: ノーマル、挿入、置換、ビジュアル、ビジュアル 行、ビジュアル 矩形。
- ステータスバーのバッファの印: 変更あり、読み取り専用、競合、コンテナ。
- 未保存の変更を閉じる前の問い: 保存して閉じる / 破棄して閉じる（`:e` では …開き直す）。
- 右クリックのメニュー: 切り取り、コピー、貼り付け、すべて選択、定義へ移動、参照を検索、名前の変更、コードアクション。

## フォント

日本語を表示するため、UI のフォントスタックは macOS の `"Hiragino Sans"`、`"Hiragino Kaku Gothic ProN"` と、Linux の `"Noto Sans CJK JP"`、`"Noto Sans JP"` を `sans-serif` の前に並べる（`apps/desktop/src/shell/styles/tokens.css`、`apps/desktop/src/settings/settings.css`）。
