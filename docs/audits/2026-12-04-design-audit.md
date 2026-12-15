> Baseline: this audit was written against origin/main `1825965b` (2026-12-04); line numbers refer to that commit. Copied verbatim below.

# DevHub 設計監査 (origin/main `1825965b`, 2026-12-04 時点)

対象: `statiolake/devhub`。読み取りのみ (編集・コミットなし)。行番号はすべて `1825965b` のもの。
パスは断りがなければ `apps/desktop/src/` からの相対。`svc` = `main/orchestrator/orchestratorService.ts`。

**監査の範囲と限界 (先に明示する)**

- 深く読んだ: オーケストレーター (`docs/orchestrator.md` の主要節、`model/loop.ts` `notices.ts` `taskState.ts` `escalations.ts`、`svc` のループ周辺、`events.ts` `forks.ts` `runBackground.ts` `sessionContext.ts`)、エージェント状態 (`model/domain.ts`、`main/agent/injection.ts`、`main/shell/agentWiring.ts`)、設定層 (README、`docs/editor-extensions.md` の決定 23/24、`model/config.ts`)、拡張ホストのプロトコル版 (`ipc/extensionHost.ts`、`main/extensionHosts/hosts.ts`)、z-index トークン。
- 浅い/未監査: エディタ本体 (`editor/`)、ターミナル/tmux (`main/terminal`, `ptyHost`)、phone web UI、Go CLI (`cli/`)、Workspace/place/machine 抽象、`main/cli/tell/service.ts` (8,375 行) の中身。これらについての指摘は「匂い」の水準で、断定していない。
- テストは実行していない。「〜を読むコードが見つからない」は grep に基づく (該当箇所に明記)。

---

## 1. 概要 — 優先順の指摘

| #   | 指摘                                                                                                                                                                                                                                                                                                                           | 性質           | 影響                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------- |
| 1   | **「ターン」が一級概念でない。** ターンの開始/終了は、ポーリングした `status` 文字列から「働いているのを見た後に idle を見た」で推定され、その推定器が少なくとも 6 個、タイムアウト定数が 5 個ある。会話モデルには `TurnEndEntry` が既にあるのに、使っているのは fork だけ。                                                   | 仕様+実装      | 今日のスクリーニング洪水の第一原因そのもの。同型のバグが router / member / init に残っている                  |
| 2   | **「条件が成り立つ → 誰かに一度だけ告げる → 有限回やり直す → 昇格する」という一つの規則が、少なくとも 9 通りの機構で実装されている。** 永続・マーク付き・回数付きなのは `Task.notices` だけで、残りはメモリ上の `Set`/`Map`。                                                                                                  | 知識の非 DRY   | `SCREENING_TRIES` が書き換えで消えた (a975e9a0) のはこの構造の帰結。`#questionTries` は今も同じ形で残っている |
| 3   | **リーダーターンの「運び手」が 3 つ (fork / router 自身へのフォールバック / gate checker) あり、さらにレベルトリガのループの隣に旧来のエッジトリガ配信 (`EventDispatcher` + `InvariantWatch` の edge) が丸ごと残っている。** 仕様は「キューはない」と言うが、実装には pending・waiting・held・failed の 4 つの待ち行列がある。 | 設計の二重化   | `is_working()` の leader 側が 5 つの情報源の OR になり、context (`screen=` 等) の導出も二系統                 |
| 4   | **「エスカレーション」は 3 つの別物の合成。** (a) メンバーの報告、(b) CLI プロンプトの代理、(c) DevHub 自身の警報。寿命・一意性・回答の行き先・取り下げ規則が全部違い、その差が `kind × origin` の述語 6 個と仕様の「〜を除く」で表現されている。「タスクごとに高々 1 つ」は不変条件として成立していない。                     | **仕様が醜い** | `no_profile` が無関係なタスク (`planOrder[0]`) に付く、等の実害を誘発                                         |
| 5   | **「すべての状態はタスクの上にある」が主語 ≠ タスクのケースで破れ、その都度別機構が生える。** エージェント (`agent.untasked`)、ゲート、DevHub 全体 (`no_profile`, `github-unread`)、未追跡 Issue。                                                                                                                             | 仕様の抽象不足 | #2 #4 の根                                                                                                    |
| 6   | **仕様書が「現在の仕様」ではなく差分ログになっている。** `docs/editor-extensions.md` は "As built (XT3…XT15)"・"decision 24 supersedes decision 23 where they differ" の積み重ね (該当表現 70 箇所)。`docs/orchestrator.md` は仕様本文にインシデントの経緯と移行 TODO 表を含む。                                               | プロセス       | 読者が頭の中でパッチを当てる必要がある。古い記述の残留 (README「One file」)                                   |
| 7   | **エージェントに読ませる規則の文面が 6〜8 箇所に手書き。** エスカレーションの種類の定義だけで: charter (日)、devhub skill (英)、CLI help ×3、注入文、decoy の返答、拒否メッセージ、docs。                                                                                                                                      | 知識の非 DRY   | 仕様変更のたびに「文面の追従」コミットが出る (acbe1a9c, 1f3e1936)                                             |
| 8   | **設定の層が「原理」ではなく経緯で決まっている。** 2 ファイル → 1 ファイル (README が理由付きで宣言) → 再び 2 ファイル (決定 24)。言語サーバー 1 つの設定が 3 箇所に割れる。読めないファイルの扱いが 3 種類。                                                                                                                  | 仕様の不整合   | 「一つの事実は一箇所」の自己違反                                                                              |
| 9   | **`EXTENSION_HOST_PROTOCOL` は 2 日で 4→7 に上がったが、main 側でこの数を読むコードが見つからない。** 版 7 は「メッセージの形は変わらず意味だけ変わる」。                                                                                                                                                                      | 儀式化         | 変更コストだけがあり保護がない                                                                                |
| 10  | **用語が 3〜4 系統並走し、同じ語が別の物を指す。** `event` (リーダー宛の配信 / メンバー宛の観測 / 設定のフィルタ)、`notice` (リーダー宛通知 / 画面のトースト)、待機 = suppressed = gated = held = waiting = paused。                                                                                                           | 認知負荷       | レビューで矛盾に気づけない                                                                                    |
| 11  | **巨大ファイルが「一箇所」を名乗ることで肥大している。** `appController.ts` 15,479 行、`svc` 9,931 行 (private フィールド約 70、メソッド約 264)、`tell/service.ts` 8,375 行。                                                                                                                                                  | 構造           | #1〜#3 の重複が見えなくなる原因                                                                               |

良い点も明記しておく (基準として使える):
`model/loop.ts` (165 行、純粋、判断木が 1 関数)、`model/taskState.ts` の `taskStateOf`、`model/notices.ts` は、この監査が他の場所に求めている形そのもの。z-index は `shell/styles/tokens.css:291-300` の 10 トークンに揃い、数値リテラルの z-index は 0 件 (grep)。`docs/rendering-layers.md` は「多数のバグが同じ形をしていた → 規則を 1 つ立てた → ガードテストで守る」という手順の模範。`configReference.test.ts` がパーサとリファレンスを突き合わせているのも正しい。**問題は「原理を立てられない」ことではなく、原理を立てる前に 7 フェーズ進んでしまう速度**にある (後述 4.1)。

---

## 2. 領域別の詳細

### 2.1 ターン境界の推定 (最重要)

**事実。** ループの中心述語 `is_working()` は「ターンが走っているか」だが、ターンという対象はどこにも存在しない。代わりに:

| 推定器                              | 場所                                                     | 方式                                                                             | 逃げ道のタイムアウト                     |
| ----------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------- |
| member の busy                      | `svc:5974-5988` `#busyTasks` → `agentWorks` (`svc:9822`) | `status==="working" \|\| sending` かつ stopping/maintenance/waitsOnPerson でない | —                                        |
| member の「渡したがまだ見ていない」 | `runBackground.ts:20-27,179-189`                         | handedAt 以降に「働いているのを見た」か `workedAt`                               | `HANDOVER_MS` 2 分 (`:34`)               |
| member の送信中                     | `svc:5971` `#sending`                                    | 注入キューが取ったが CLI は未取得                                                | —                                        |
| member のターン直後                 | `svc:5629` `#headReads`                                  | git HEAD 読み取り中は working 扱い                                               | —                                        |
| router のターン                     | `svc:4026` `#routerTurn {sawWorking}` / `svc:4080-4110`  | 「working を見た後 not working」                                                 | なし (見逃すと永久に開いたまま — sim F7) |
| router の handle                    | `svc:4072` `#routerHandles {sawWorking}`                 | 同上、タスクごと                                                                 | なし                                     |
| fork のターン                       | `forks.ts:528` `forkTurnOf`                              | **会話の `turn-end` エントリ**                                                   | `FORK_TURN_WAIT_MS` 5 分 (`:561`)        |
| fork/router の init                 | `forks.ts:500,1262-1282` `seenWorking`                   | 「working を見た後 idle」                                                        | `INIT_WAIT_MS` 3 分 (`:493`)             |
| 人の直接入力                        | `svc:910` `#direct {armed}`                              | 「not working を一度見たら armed」                                               | `DIRECT_QUIET_MS`/`DIRECT_BURST_MS`      |
| リーダーの background 待ち          | `backgroundWait.ts`                                      | `background` が 60 秒                                                            | `BACKGROUND_WAIT_MS`                     |

さらに「働いているか」の述語自体が 3 つあり、**それぞれが「これが唯一」と名乗っている**:

- `model/domain.ts:884` `agentAtWork` = `working || background`。コメントは "**One rule for 'is it done yet'**… the orchestrator's invariant counts as working… all go by these two"。
- `svc:9822` `agentWorks` = `working || sending`、background は**含まない**。コメントは "**The one definition.**"
- `model/domain.ts:845` `interruptsNothing` — "**One predicate, and this is it.**"

router のターン終了 (`svc:4083`) は `agentAtWork` (background 含む)、ループの member は `agentWorks` (含まない)、fork は会話。**同じ「リーダーターンが終わったか」が運び手によって別の定義で判定される。**

**なぜ ad hoc か。** `status` はスクリーン検出器と会話の 2 系統から作られるスナップショットで (`domain.ts:783-809`)、ターンの同一性 (どのメッセージに対するターンか) を持たない。そこから境界を復元しようとすると「送った直後はまだ idle」という競合が必ず出る。今日の修正はその競合を 2 箇所で個別に塞いだ:

- `0e95473a`: 送信したラウンドは読んだ値を捨てて `working` と**偽って**報告する (`main/agent/injection.ts:388-393` `statusAfterSend`、`main/shell/agentWiring.ts:1174-1180`)。
- `b3206032`: fork だけ会話ベース (`forkTurnOf`) に替えた。

つまり根 (ターンが対象でない) は残り、router・member・init は今も sawWorking 方式。`#routerTurn` にはタイムアウトすらないので、「送ったが CLI が受け取らなかった」「working を 1 ラウンド未満で通過した」のどちらでも、そのタスクは 確認中 のまま止まる (後者は statusAfterSend で緩和されたが、前者は残る — **未検証、推論**)。

**証拠としての履歴。** `0e95473a` の本文が 3 件 (sim F3, F7, F10) を「同じ stale idle」と括っている。`8f570885`「close a fork whose turn was never seen」→ それが洪水の原因 → `b3206032`。`2bd30bd7`「nag rules — reset on restart…a commit is movement」、`95ab7f8f`「one start in flight per member」、`27054529`「the hour's exemption counts a router turn only once it is seen at work」も同じ根。さらに `agent.turn_ended` は**かつて存在し retire されたイベント型** (`model/orchestratorSettings.ts:536`) — 明示的な境界イベントを捨てて推定に置き換えた経緯がある。

**提案。** `Turn` を対象にする。

```
Turn { id, agentId, about: Subject, askedEntry: EntryId, state: accepted | handed | running | over{outcome,text} }
```

- 終了は会話の `TurnEndEntry` (`model/conversation.ts:504`; Codex は `turn/started`/`turn/completed` を既に持つ: `codex/adapter.ts:3540-3542`) のみで決める。`forkTurnOf` を `turnOf(entries, askedEntry)` に一般化し、fork・router・member が同じ関数を読む。
- 会話を持たないエージェント (`unknown` 状態、検出器のみ) は「ターンを数えられない」と明示し、オーケストレーターの管理対象から外すか、明示的な 1 個のフォールバック推定器に閉じ込める。
- `is_working(task)` = 「そのタスクについての Turn で `over` でないものがある」。`#sending`・`#memberRuns.handed`・`#routerTurn`・`#routerHandles`・`seenWorking`・`statusAfterSend` が全部消える。タイムアウトは「`handed` のまま T 経過」の 1 個になる。

### 2.2 「告げる・数える・昇格する」の 9 通り

同じ規則 — _条件 C が主語 S について成り立つ間、宛先 A に、マーク m ごとに高々 n 回告げ、なお成り立てば昇格する_ — の実装一覧:

| 機構                                         | 場所                                                   | 永続                 | マーク          | 回数上限                                | 昇格先                             |
| -------------------------------------------- | ------------------------------------------------------ | -------------------- | --------------- | --------------------------------------- | ---------------------------------- |
| `Task.notices` (10 種)                       | `model/notices.ts`                                     | する                 | あり            | `noticeTurns` 1 or 2                    | `devhub_bug`                       |
| `Task.events` (メンバー宛、8 種)             | `svc:6126-6170` `#recordEvents`                        | する                 | key+count       | `delivered` 1 回                        | (nag → stalled)                    |
| `Task.nag`                                   | `svc:6360-6385`                                        | するが再起動で捨てる | fingerprint     | 1                                       | notice `stalled`                   |
| member_question の審査                       | `svc:4653` `#questionTries`, `QUESTION_TRIES` (`:706`) | **しない**           | rule 文字列     | 2                                       | ボードへ転送 (devhub_bug ではない) |
| STATE_TYPES (`gate.check`, `agent.untasked`) | `events.ts:361`, `InvariantWatch.edge`                 | しない               | edgeKey         | onset 1 回 (+`gate.check` は 30 分ごと) | なし                               |
| illegal_wait                                 | `svc:6822` `#waitTold`                                 | しない               | transcript 抜粋 | 「1 件未決」                            | なし                               |
| 依存同期の報告                               | `svc:7524` `#syncSaid`                                 | しない               | 文字列          | 1                                       | なし                               |
| GitHub 未読                                  | `svc:7754` `#unreadSaid`                               | しない               | 状態文字列      | 状態ごと 1                              | (最初から `devhub_bug`)            |
| タスクのない DevHub bug                      | `svc:7942` `#bugNoted`                                 | しない               | rule            | 1                                       | board note                         |
| 未追跡 Issue                                 | `svc:7945` `#untrackedIssues`                          | しない               | 集合差分        | 1                                       | なし                               |
| ワークフロー選択の質問                       | `svc:2193` `#workflowAsked`                            | しない               | signature       | 1                                       | なし                               |
| fork の init                                 | `forks.ts:487` `SESSION_INIT_TRIES`                    | しない               | —               | 2                                       | router 自身へ                      |

**なぜ問題か。** 仕様 ("The loop") は「冪等: 何かを始めればタスクは `is_working()` になるか、そのフィールドが消える」ことで有界性を保証すると言う。これは**行為が必ずレベルを変える場合にしか成り立たない**。行為が空振りしうる (リーダーが判断せずにターンを終える) ものには、レベルとは別に「試行の台帳」が要る。移行表はまさにここで誤った:

> `#chaseScreening`, `SCREENING_TRIES` | merge | the loop screens an unscreened escalation on every pass where nothing runs for the task (`docs/orchestrator.md:4004`)

「毎パス screen する」を仕様が指示し、上限は「`is_working()` が守る」と仮定され、ターン終了の誤検出 (#1) と合わさって洪水になった。修正 (`b3206032`) は screening を notices に載せたが、**すぐ下の行**:

> `#forwardQuestion`, `#answerQuestion`, `QUESTION_TRIES` | merge | `member_question` kind (coexists), screened by the loop (`:4005`)

は未実施で、`#questionTries` はメモリ上の Map のまま、イベントのテキストを `questionOf(String(event.text))` でパースし直して同一性を復元している (`svc:4690-4692`)。再起動で回数が消える・昇格先が違う (ボード転送 vs devhub_bug) という非対称に理由は書かれていない。仕様自身も "A `member_question` is screened the same way, **by its own path**" (`docs/orchestrator.md:176-177`) と、同じであることと別であることを一文で言っている。

メモリ上の「言った」集合は、再起動のたびに全部もう一度言う。`[orchestrator]` の retired キー (`model/config.ts:1331-1354`) — `delivery_interval`, `state_resend`, `wait_reminder_interval`, `reminder_interval`, `needs_action_reminder`, `review_interval` — は「時計で言い直すか / 一度だけ言うか」を**6 回設計し直した**痕跡で、根の問い (空振りした通知をどう有界に追うか) に一般解を与えないまま個別に倒してきたことを示す。

**提案。** 「条件台帳」を 1 つ:

```
Standing { subject: Subject, kind, marks, to: member | leader | person, text, since,
           given: n, limit: n, then?: Kind }      // 永続、主語ごと
```

- 規則は「いま成り立つ条件」の集合を返す純関数だけを書く (`#noticeConditions` (`svc:1407`) が既にこの形)。台帳が差分・回数・昇格・消滅を一箇所で扱う (`noticesNow`/`noticesDue`/`noticesExhausted` の一般化)。
- 種類ごとの違いは表 1 枚: `{ to, limit, then, ownTurn, filterable, inOff }`。現在の `retries()`/`screens()`/`oneOff()` (`notices.ts:83-104`) は 3 つの述語に散った同じ表。
- `Task.events` (メンバー宛) も同じ台帳の `to: member` 行になる。「event は member、notice は leader」という今の二分は宛先の違いでしかない。

### 2.3 リーダーターンの運び手と、残っているキュー

仕様は「Every leader turn is a fork」(`docs/orchestrator.md:1969`) と言い、直後に例外を列挙する:

- "The gate checker is **the exception that is not a fork**" (`:1987`)
- "**Not forked** (delivered to the router itself…): `fork_deliveries` off, an orchestrator not on this Mac, no session file, a fork that could not start, and after its hold one that failed" (`:2040-2043`) — 5 条件
- "`screening` has **a turn of its own**… never one with the task's other notices" (`:1213-1215`)
- "a gate check's answers are on its gates and a screening's verdict on its escalation: those tell the router nothing" (`:2044-2046`)

実装側では router フォールバックのために `svc` に影の機構が丸ごとある: `#routed` (`:3998`)、`#routerTurn` (`:4026`)、`#routerEvents` (`:4066`)、`#routerHandles` (`:4072`)、`#routedQuestions` (`:4655`)、`#madeIn` の `ROUTER_KEY` 分岐 (`:4039-4051`)、`routerContext()` (`:4054`)。`#leaderTasks` (`svc:5997-6020`) は fork の running/waiting/held + routerHandles + routerTurn + madeHandling の **5 源の OR**。セッション文脈 (`screen=N` で transcript 読み取りを禁じる) も fork は環境変数 `DEVHUB_CONTEXT`、router は `routerContext()` が `#routerEvents` から都度導出、と二系統 (`sessionContext.ts:1-22`)。

そして**ループの隣にキューが残っている**。仕様 "The loop": "There is no queue: nothing is handed from one mechanism to another to be remembered" (`docs/orchestrator.md:46-48`)。実装 `events.ts:1-90` の `EventDispatcher`: pending (主語ごと 1 行、`merge`)、`relevant` による stale drop、`STATE_TYPES` の edge、`MAX_DELIVERY_LINES`、off での hold、`#queuedRequests`。`forks.ts` は waiting / held / failed (`FAILED_HOLD_MS`, `EXHAUSTED_RETRY_MS`) と summary の pending バッチ (`SUMMARY_BATCH`)。ループの `answer`/`notify`/`screen` は結局 `this.events.turn(event)` (`svc:6405`) でこのディスパッチャに**手渡して**フィールドを消す — 「手渡したものが落とすかもしれない所に渡した時点では消さない」(`docs/orchestrator.md:95-98`) の例外になっていないか要確認 (`turn()` が true を返す条件を私は追い切っていない。**不確か**)。

DevHub 内部のリーダー宛行も型が弱い: `custom.escalation_screening`, `custom.member_question`, `custom.gate_removed`, `custom.workflow_reset`, `custom.dependency_sync`, `custom.untracked_issues` は、**利用者スクリプト用の開いた名前空間 `custom.*`** に同居し (`events.ts:471-487`)、`subjectOf` の `default:` 節で `isScreening` を特別扱いする (`events.ts:985-988`)。コミット `71ac8871`「DevHub's own custom lines are read whole」はこの同居の後始末。

**提案。**

1. `LeaderTurn { about: Subject, kind, payload }` を 1 つの型にし、運び手 (`fork | router | fresh-session`) は `run_background` の内側の**実行戦略**に落とす。ループと `is_working()` は Turn (2.1) だけを見る。router フォールバックは「fork と同じ Turn を別の agentId で走らせる」だけになり、影の機構が消える。
2. DevHub 自身の行は `devhub.*` の閉じた判別共用体に移し、`custom.*` は利用者のものだけにする。
3. `EventDispatcher` に残る責務 (人の言葉の即時送達、設定タイマー、custom) は「主語がタスクでない条件」として 2.2 の台帳に載せ、pending/merge/edge を削除する。削除できない理由があるなら、それを仕様の「キューはない」の但し書きとして書く。

### 2.4 エスカレーションの分類 (仕様が醜い箇所)

仕様の冒頭: "An escalation is **one report to the person, raised on one task, answered once**… Everything that reaches the person's board is an escalation, and nothing else is" (`docs/orchestrator.md:915-918`)。続く節はこの定義への例外でできている:

- 「タスクに高々 1 つ」(`:1006`) → ただし CLI プロンプトは `devhub_bug` の**横に立つ**、`no_profile` も (`standsBesideBug`, `escalations.ts:1197`)。
- 「タスクが動けば取り下げ」(`:1021`) → ただし CLI プロンプトと DevHub 自身の bug と `no_profile` は除く (`movesWithTask`, `escalations.ts:86-93` — `kind === "devhub_bug" && origin === "devhub"` という kind×origin の合成条件)。
- 「回答はリーダーへ、メンバーへは決して行かない」(`:1163`) → ただし CLI プロンプトはプロンプトへ、`done` の「完了」は DevHub が即実行、DevHub の `devhub_bug` の「リトライ」は DevHub が再実行 (`:1150-1162`)。
- 「メンバーの報告はリーダーが審査」→ ただし `done` は審査なしでボードへ、リーダー起票も審査なし、`member_question` は「同じだが別経路」。
- 「1 時間で取り下げ、**どの種類でも**」(`:1139-1147`) → ただし入力中のものと、審査ターンが**いま走っている**ものは除く (`svc:4340-4345`)。条件型 (プロンプト、DevHub の bug) は取り下げた直後に同じ条件から**上げ直す** — 新しい id で。
- 一意キー `kindKey` (`escalations.ts:1179-1190`) は 4 分岐: prompt があれば agent+request、subject があれば subject、`no_profile` は全体で 1、それ以外は task。

これは 1 つの概念に 7 つの kind があるのではなく、**3 つの概念が 1 つの型に入っている**:

|              | (a) 報告                                                                    | (b) プロンプトの代理            | (c) DevHub の警報                    |
| ------------ | --------------------------------------------------------------------------- | ------------------------------- | ------------------------------------ |
| kind         | `proceed`, `blocked_by_mechanism`, `done`, メンバー/リーダーの `devhub_bug` | `permission`, `member_question` | DevHub の `devhub_bug`, `no_profile` |
| 主語         | タスク                                                                      | エージェントの 1 リクエスト     | 条件 (タスクとは限らない)            |
| 寿命         | 回答 or タスクが動く                                                        | プロンプトが在る間              | 条件が成り立つ間                     |
| 一意性       | タスクに 1                                                                  | リクエストに 1                  | 条件キーに 1                         |
| 回答の行き先 | リーダーターン                                                              | CLI のプロンプト                | DevHub の再実行                      |
| 生成         | 辺 (誰かが上げる)                                                           | **レベル** (プロンプトから導出) | **レベル** (条件から導出)            |

(b)(c) はレベルから導出できるのに「上げる/取り下げる/1 時間で落として上げ直す」という辺の操作で管理されている。レベルトリガを原則とするシステムで、ここだけ辺で持っているのが例外群の源。「1 時間」は「状況が他所で変わったかもしれない」(`:1141`) という理由で全種類に掛かるが、これは**導出していない状態が腐ることへの一律の保険**であり、(b)(c) を導出にすれば不要、(a) についても「前提 (`premiseRev`, head, workflowState) が変わったら取り下げ」という既存のレベル規則 (`svc:6315-6340` `#applyReading`) で足りるはずで、時計は要らない。1 時間ごとに id が変わると、人の側の下書き・通知・リンクが切れる — `#typing` の除外 (`svc:938`, `4343`) はその対症療法。(通知が再発火するかは**未確認**。)

**実害の例。** `no_profile` は「タスクなし」と仕様にあるが (`:965`)、型は `taskId` 必須なので、実装は配信イベントのタスク、なければ **`planOrder[0]` (最優先タスク)** に付ける (`svc:7911-7915`)。タスクが 1 つもなければ別機構の「board note」(`#bugNoted`)。GitHub 未読の bug は「それをリンクする**最小番号のタスク**」に付ける (`svc:7761-7762`)。DevHub 起票の bug のキーは `kindKey({ taskId: 0, … })` (`svc:659, 681, 7848`) と 0 番を番兵に使う。無関係なタスクが 回答待ち を表示し、`escalatedOn` により nag の対象外になりうる (`standsOnTask` は kind を見ない: `escalations.ts:352-359`) — **コードを読んだ限りの推論で、再現はしていない**。

**提案 (仕様変更)。**

- (a) だけを Escalation と呼ぶ。不変条件「**開いているエスカレーションはタスクに高々 1 つ、例外なし**」が真になる。`kind` は `proceed | blocked | done | bug` の 4 つ、origin は member/leader のみ。
- (b) は `Prompt` — エージェントの会話から毎パス導出するビュー。保存しない。ボードは Escalation と Prompt と Alarm を並べて描く (「ボードに出るのはエスカレーションだけ」を「ボードは人の判断待ちの一覧」に改める)。
- (c) は 2.2 の台帳の `to: person` 行。主語はタスクでなくてよい。
- 種類の性質は表 1 枚 (`KIND: { buttons, answerTo, screened, premise }`) にし、`isPromptKind`/`movesWithTask`/`standsBesideBug`/`kindKey`/`kindOptions`/`goesAhead` (`escalations.ts:75,86,1179,1197,1206,1226`) と `svc` 内 16 箇所・`escalationRules.ts` 12 箇所の `kind === "…"` 比較 (grep) をそこから引く。
- 「1 時間」を廃止し、「前提が動いたら取り下げ」に一本化する。残したいなら (a) にだけ、理由 (「人が 1 時間見ていない報告は古い」) を明記して。

### 2.5 主語 ≠ タスク

`Task.notices` はタスクのフィールドなので、タスクを持たない条件は載らない。結果:

- 管理下だがタスクのないエージェント → `agent.untasked` (STATE_TYPES、edge 方式、メモリ)。
- 期限超過ゲート → 「それが止めている**最初のタスク**」の notice `gate_overdue` (`docs/orchestrator.md:219-221`、`svc:8153-8170`)。
- 外部ゲートのチェック → `gate.check` (別の運び手、30 分の時計)。
- 未追跡 Issue、依存同期 → `custom.*` + メモリの Set。
- `no_profile`, GitHub 未読 → 2.4 のとおり適当なタスクに付ける。

`events.ts:959-989` の `subjectOf` は既に `task N | agent ID | plan KEY | item KEY | timer NAME | …` という主語の語彙を持っている。`SessionContext` (`sessionContext.ts:39-60`) も `task | escalation | gate | gates | item | delivery | timer` を持つ。**主語の型は 3 箇所で別々に定義され、台帳だけがタスク専用**。

**提案。** `Subject = task(n) | agent(id) | gate(n) | item(key) | devhub` を 1 つ定義し、台帳 (2.2)・Turn (2.1)・SessionContext・`subjectOf`・`kindKey` が共有する。「すべての状態はタスクの上」を「すべての状態は**その主語の上**、ストアに」に改める。

### 2.6 ループの判断木が 2 箇所にある

`model/loop.ts:142-151` の最後の if 連鎖 (deliver / screen / 何もしない / nag) と、`svc:1476-1500` `#noticeConditions` の `start_member` / `stalled` の条件は**同じ判断木の別の葉**を別ファイルで計算している。前者のコメントが "no member: nothing here — the notice `start_member` asks" と後者を参照して整合を保っている。条件は似ているが同一ではない (`start_member` は `!pending || needsMember`、ループ側は `escalated` で無条件に黙る)。両者がずれると「ループは何もしない、notice も立たない」= 誰にも告げられない 放置 が生まれるが、それを検査する性質テストは見当たらなかった (**テスト全体は読んでいない**)。

**提案。** `loopStep` が「行為」だけでなく「成り立つ条件」も返す (`{ actions, conditions }`)。そして性質テスト 1 本: _開いていて、direct でも off でもないタスクは、(working) ∨ (行為が 1 つ以上) ∨ (台帳に未消化の条件がある) ∨ (人の回答待ち) ∨ (gated) のいずれか_ — 仕様の「放置: what a pass finds before it acts, never what it leaves」を機械的に検査する。

### 2.7 メモリ上の状態

仕様: "All of a task's state lives on the task… kept in `orchestrator-tasks.json`, so a restart of DevHub resumes exactly where it was" (`docs/orchestrator.md:44-46, 82-84`)。`svc` の private フィールドは約 70 (`grep -P '^\t(readonly )?#[A-Za-z]+\s*(:|=|;)'`)。キャッシュ (`#items`, `#heads`, `#behind`) は問題ないが、**判断に効く**ものがメモリにある: `#questionTries`, `#routedQuestions`, `#routerTurn`, `#routerHandles`, `#madeIn`, `#sending`, `#workflowAsked`, `#waitTold`, `#syncSaid`, `#unreadSaid`, `#bugNoted`, `#untrackedIssues`, `#queuedRequests`, `#primaryResetDone`, `#autoOffSlot`。仕様は `nag` についてだけ「再起動で捨てる」と明記している (`:92`) が、他は書かれていない。「再起動で正確に再開」は成り立っていない — 正確には「再起動すると、数えていたものを忘れてもう一度言う」。

2.1 と 2.2 を入れればこの大半は消える。残るものは「キャッシュ (捨ててよい)」と「台帳 (永続)」の二分で分類し、どちらでもないフィールドを禁じる。

### 2.8 設定の層

**経緯。** README (`README.md:488-498`): 「One file: `settings.toml`… It was two files for a while… **the two layers were two answers to one question**」として `settings.local.toml` を畳んだ。その後 12-03 23:15 に決定 23 (Workspace の `.vscode/settings.json` + `.devhub/settings.toml`)、12-04 09:58 に決定 24 (`editor-settings.toml` を `settings.toml` の隣に) が入り、利用者の設定ファイルは再び 2 つ。README に `editor-settings.toml` の記述はない (grep)。

**分割の基準が言えない。** 言語サーバー 1 つについて:

- どう起動するか (`command`, `package`, `version`, `languages`, `root_markers`, `disable`, `init_options_section`) → `settings.toml`
- `init_options` → `settings.toml` (「そのサーバーのもので、木の一部ではない」)
- `settings` → `editor-settings.toml` < `.vscode/settings.json` < `.devhub/settings.toml` (`settings.toml` に書くと `unknown_key` で拒否)
- 拡張のパートのサーバーの既定 → マニフェスト `servers[].settings` (最下層)
- 一方、拡張そのものの設定 `[extensions."x"] settings = {…}` → `settings.toml` (`docs/editor-extensions.md:2036-2040`)

「DevHub の設定は `settings.toml`、VS Code 互換キーの木は `editor-settings.toml`」が基準だと推測できるが、どこにも一文で書かれていない。`init_options` と `init_options_section` が並ぶのは、その基準の境界事例を個別に裁いた結果。

**例外。** 「`ui` パートのサーバーには木を与えない: **Left as it was**」(`:5063-5065`)。決定 23 の「あらゆる深さでドット付きキーはパス」を決定 24 が「最上位だけ」に**上書き** (`:5034-5043`) — 1 日経たずに意味論が変わった。

**読めないファイルの扱いが 3 種類。**

- `settings.toml`: 拒否 + 診断 (`settings check`、retired キーは通知)。
- ストア類: `35389cdb`「an unreadable file is set aside and said, never replaced by a default」。
- Workspace/エディタ設定の 3 ファイル: 「main のログに言い、**空として数える**ので、サーバーは起動する」(`:4902-4904, 5059-5062`)。

三つ目は「異常を飲み込まない」原則と緊張する (ログとホストのログには出るが、設定が効いていないことは設定ウィンドウに出ない — "Left: the Settings window showing a Workspace's settings")。

**提案 (仕様)。** 層の原理を 1 文で: 「**誰のものか**で層を決める: 拡張の既定 < 人 (全 Workspace) < リポジトリ (`.vscode` < `.devhub`)。**何の語彙か**でファイルを決める: DevHub の語彙は `settings.toml`、サーバー/拡張の語彙 (VS Code の setting id) は設定木」。これに従えば `[extensions.x] settings` も木に入り、`init_options` は `init_options_section` に一本化されるか、「木に属さないサーバー固有オプション」という 1 つの名前付き例外になる。読めないファイルは 1 規則: 「その層を空として続行し、**同じ診断チャネル**で人に見せる」。

### 2.9 拡張ホストのプロトコル版

`ipc/extensionHost.ts:37-43`: "Bumped when a message here changes; the host says it in `host/hello`."。履歴 (`git log -G'EXTENSION_HOST_PROTOCOL = [0-9]'`): 12-01 → 12-03 23:15 (決定 23) → 12-04 03:43 → 03:46 → 05:57 (「protocol 5 for the file kinds' messages」: 並行ブランチの番号衝突の後始末と読める) → 09:58 (7)。

`main/extensionHosts/hosts.ts:1171-1177` の `host/hello` ハンドラは `identity.pid` と `identity.node` をログに書くだけで、`identity.protocol` を比較しない。`apps/desktop/src` の非テストコードで `EXTENSION_HOST_PROTOCOL` を参照するのは定義と `extensionHost/host.ts:124` (送る側) のみ (grep)。**読まれない版番号**である可能性が高い (ホストの配送側がビルド単位で一致を保証しているなら実害はないが、それなら番号自体が不要)。版 7 は「no message changes shape; the meaning does」(`docs/editor-extensions.md:5066-5068`) — 型で表せない意味変更を整数で記録している。

**提案。** どちらかに決める: (i) ホストとアプリは常に同一ビルド (SSH 先にも同じ成果物を配る) → 番号を削除し、hello にビルド id を載せて不一致を**拒否**する。(ii) 版を残す → main が比較して不一致を診断として出す。いずれにせよ手で上げる整数はやめ、ワイヤ型定義のハッシュを生成する。

### 2.10 文面という知識

エスカレーションの種類の説明が手書きされている場所 (`blocked_by_mechanism` の grep):
`model/injectedTexts.ts:26` (nag 文), `:221` (decoy `kind_question` の返答)、`main/orchestrator/orchestratorCharter.ts:54,61,70` (日本語)、`main/agent/devhubSkill.ts:483,506,578` (英語)、`main/cli/tell/command.ts:1394,1402,1417,1437` (help)、`:2539` (拒否文)、`:2657` (retired フラグの案内)、`shell/agents/OrchestratorScreen.tsx:2721`、`docs/orchestrator.md` (表 2 つ)。`MEMBER_KINDS` (`escalations.ts:41`) という単一の配列はあるが、**意味の説明**は配列から生成されていない。

タスク状態の語は逆に二重化が意図されている: `TASK_STATE_WORDS` (日本語、CLI・charter 用) と `TASK_STATE_DISPLAY_WORDS` (英語、UI 用) (`taskState.ts:104-112, 173-182`)。「エージェントが文字列でマッチするから」という理由は書かれているが、UI は英語 ("Needs answer")、仕様書の図とボードの説明は日本語 (「回答待ち」) で、人とエージェントが同じ状態を別の語で見る。

テスト名 (`orchestratorCharter.test.ts`: "states the escalation policy: proxy judgement, act first, only the irreversible and completion go to the person…") は方針の文章を文字列一致で固定しており、仕様を 3 つ目の場所に写している。

**提案。** 「規則カード」を 1 箇所に: `{ id, forRole, when, do, dont }` の構造化データ (kind・verdict・decoy・verb ごと)。charter・skill・help・拒否文・docs の表はそこから生成する (`configReference.ts` と同じやり方)。テストは「charter に出てくる verb がすべて CLI に存在する」「CLI の verb がすべてどこかのロールに説明されている」という**整合**を見る。

### 2.11 仕様書の形

- `docs/editor-extensions.md` (5,163 行): 本文節 (`### The API` 等) の後に "As built (XT3)"…"(XT15)"、"As built (decision 13/14/15/16)"、"The Workspace's settings (decision 23)"、"The settings tree (decision 24)" が**時系列で**並ぶ。決定 23 の冒頭は「決定 24 がこの 2 ファイルの下に層を入れ…最上位キーだけをパスとする。**以下はそれを踏まえて読め**」(`:4886-4889`)。各節に Wire / Tests / Left の小節があり、設計・実装記録・テスト一覧・TODO が 1 つの文書に混ざる。
- `docs/orchestrator.md` (4,205 行): 冒頭で「現在の仕様、概念ごとに 1 節」と宣言 (`:12`) しつつ、fork の節に洪水事故の経緯が物語として入り (`:2011-2019`)、末尾 250 行が移行表 (`:3950-4205`)、節名に "Phase 7: the four kinds…" がある。
- 識別子の名前空間が衝突している: `F7` は (1) エディタの作業項目 (`docs/editor-tasks.md:246`)、(2) シミュレーション所見 (`0e95473a` の sim F7)、(3) fork 終了の修正 (`forks.ts:1322`, コミット本文の "F7, 8f570885")、(4) ファンクションキー。`XT`, `LS`, `CP`, `CW`, `decision N`, `phase N` がコードコメントに残り、後から読む人は台帳なしに解けない。
- コメントが消えた物を指す: `invariant.ts:16,330` → `#raiseRuleKinds` (存在しない)、`events.ts:83` と `model/commands.ts:1038` → `requests.ts` (存在しない)、`events.ts:49` → "the ladder retries it once" (移行表で delete 済み)、`svc:956-957, 2728, 4030` → `not_blocked`/`blocked_no_gate` (廃止された理由名)。

**提案。** 文書を 3 種類に分ける: **仕様** (現在形、概念ごと、例外は表に)、**決定記録** (ADR: 日付・文脈・却下案 — 追記のみ)、**作業台帳** (As built / Left / Tests — 完了したら消す)。コードコメントは仕様の節名だけを参照し、チケット id を書かない。

### 2.12 用語

| 概念         | 仕様/UI (日)   | 仕様 (英)                             | コード                                                                 | イベント型/設定                                 |
| ------------ | -------------- | ------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------- |
| 人           | マスター       | the person                            | `person`, `human`                                                      | `human.*`, `by_person`                          |
| 主セッション | メインリーダー | the main leader, the router           | `router`, `orchestrator`, `orchestratorAgentId`                        | `devhub.init`                                   |
| 1 件の処理   | —              | a leader turn, a fork                 | `handler` (role), `delivery`, `fork`                                   | `role=handler delivery=fork-2`                  |
| 作業者       | メンバー       | member, managed agent                 | `worker` (role), `TaskAgent`, `member`                                 | `role=worker`                                   |
| 止まっている | 待機           | gated, held, waiting, off             | `Suppression {off, plan, cards}`, `CardsHold {blocked, held, unknown}` | workflow `work = paused \| waiting \| deferred` |
| GitHub の物  | —              | Issue, pull request, card, item, link | `ItemFacts`, `cards`, `links`                                          | —                                               |

`event` は 3 義: (1) `OrchestratorEvent` = リーダー宛配信 (`events.ts`)、(2) 仕様 "## Events" と `Task.events` = メンバー宛の観測、(3) `[orchestrator] events` = (1) のフィルタ。`notice` は 4 義: `Task.notices` (リーダー宛)、`task.notice` (その配信の型)、`model/noticeCenter.ts`/`noticeEpisodes.ts` (画面のトースト、設定 `notice_seconds`)、`#noticeUntrackedIssues` (notice ではなく `custom.*`)。

`is_gated()` (仕様) は「前提が未了、または workflow 状態が保持」だが、コードは `Suppression` の `plan` と `cards` に分かれ、`cards` の `unknown` (「カード未読」= GitHub をまだ読んでいない) も待機に入る (`taskState.ts:38-50`)。「読めていない」を「待っている」と同じ状態に畳むのは、「異常を飲み込まない」に照らすと弱い (理由の語は出るが、画面は "Waiting" 1 語: `taskState.ts:184-192`)。

### 2.13 構造

`appController.ts` 15,479 行、`svc` 9,931 行、`tell/service.ts` 8,375 行、`model/config.ts` 4,154 行、`ipc/contract.ts` 4,247 行。`svc` の `#observe` (`:5935-5957`) は 14 個の watcher を固定順で呼び、順序に意味がある (「A prompt raised first: the pass then sees its task 回答待ち」`svc:6249`、`#watchRouterHandles` を前後 2 回)。移行表は「`#observe`'s ~20 watchers → each becomes a field writer」(`docs/orchestrator.md:3975`) と書いたが、watcher は残っている。

これは症状であって原因ではない: 2.1〜2.5 の抽象 (Turn・台帳・Subject・LeaderTurn) がないので、各 watcher が自前の「見た/言った」状態を持ち、それが 1 クラスの private フィールドとして溜まる。抽象を入れると、`svc` は「事実を読む → 純関数 → 行為を実行」の薄い層になり、自然に割れる。先にファイルを割っても重複は見えるようにならない。

---

## 3. 横断的な原則違反

プロジェクト自身が掲げる原則に照らして。

**3.1 レベルトリガ。** ループ本体は守っている。守れていないのは入力: ターン境界 (2.1) は辺を推定、エスカレーションの (b)(c) は導出可能なのに辺で管理 (2.4)、STATE_TYPES は `InvariantWatch.edge`。そして**レベルトリガの落とし穴** — 空振りする行為は別途数えないと無限に繰り返す — が原則として書かれていない。追記すべき一文: 「ループの各行為は、(i) 完了時に必ずレベルを変えるか、(ii) 主語の上に試行を記録するかのどちらか。(i) を主張する行為は『完了』の定義を Turn で与える」。

**3.2 一つの事実は一箇所。** 「唯一」を名乗る述語が複数ある (2.1)。kind の性質は 6 述語 + 散在比較 (2.4)。判断木は 2 箇所 (2.6)。主語の語彙は 3 箇所 (2.5)。文面は 6〜8 箇所 (2.10)。コメントに "the one …" と書くことは一箇所性を保証しない。機械的に守れる形 (表 1 枚 + 網羅性の型検査、生成、ガードテスト) にしない限り、次の書き換えでまた割れる。

**3.3 異常を飲み込まない。** 概ね良い (`unknown-rule` を `devhub_bug` として残す、等)。弱い箇所: 読めない Workspace 設定は空として続行 (2.8)、`HANDOVER_MS`/`INIT_WAIT_MS` 経過は「ログに書いて解放」(= 人には見えない)、`noticesFrom` は読めない notice を黙って落とす (`notices.ts:185-209` "one that does not read is left out")、`cards: unknown` を待機に畳む (2.12)。

**3.4 互換シムなし。** 設定の拒否 + 案内 (`RETIRED_KEYS`, `RETIRED_EVENT_TYPES`) は原則に沿う。一方 `model/escalations.ts:882-1120` の `kindOf`/`OLD_LEADER_KINDS`/`proceedOption`/`legacyRule`、`model/taskMigration.ts` (675 行)、`settingsMigration.ts` は保存データの読み替えで、これ自体は妥当。ただし**1 日に 7 回スキーマが変わると、読み替えが 7 段積まれる**。`escalations.ts` の読み込みは今や型定義より長い。原則を「保存形式の変更は版番号つきの一段の移行関数で、前の版の読み替えは次のリリースで消す」と具体化する必要がある。

**3.5 decoy。** `model/decoys.ts` に一箇所化され、良い設計。ただし 7 個の decoy のうち 4 個 (`kind_question`, `to_master`, `screen_incomplete`, `second_issue`) は、**仕様の分類がエージェントの直感と合っていない**ことの指標でもある。「人に選んでほしい」(`question`) を禁じて `proceed`/`blocked` に押し込む設計が正しいかは、decoy の発火回数 (内部ビューで数えている) を見て判断すべきで、回数が多い decoy は文面ではなく分類を直す合図。

**3.6 仕様と実装の同時進行。** 12-03 17:20 (`a975e9a0` phase 1) から 12-04 01:00 (`ec5beb48` phase 7) まで約 8 時間で 7 フェーズ、その後 9 時間で orchestrator の修正コミットが 20 本以上 (`git log --since=2026-12-03 | grep -ci orchestrator` = 49)。週間 658 コミット。各コミットメッセージは意図を丁寧に書いており、個々の判断は合理的。問題は、**シミュレーション所見 (F1…F21) を 1 件ずつ条件分岐で塞ぐ**進め方で、「F3, F7, F10 は同じ stale idle」と気づいたのが 3 件直した後だったこと。所見を塞ぐ前に「これはどの不変条件の破れか」を書く手順がない。

---

## 4. 仕様そのものへの提案

各提案に、それが真にする不変条件を付す。

**S1. Turn を仕様の対象にする。**
不変条件: _`is_working(subject)` ⇔ その主語についての Turn で `over` でないものが存在する。Turn の終了は会話の turn-end のみで決まる。_
消えるもの: `statusAfterSend`、`HANDOVER_MS` 以外のタイムアウト、sawWorking 系 6 箇所、「working を偽って報告」の段落 (`docs/orchestrator.md:2019-2023`)。

**S2. 条件台帳を 1 つにする。**
不変条件: _DevHub が誰かに告げることはすべて、主語の上に永続する Standing の行であり、行は (kind, marks) ごとに `given ≤ limit`。`given == limit` でなお成り立つ行は、表に書かれた `then` に昇格するか、表に「昇格なし」と書かれている。_
消えるもの: `#questionTries` ほかメモリの「言った」集合 9 個、`STATE_TYPES` の edge、events/notices の二分。

**S3. Subject を導入し、「タスクの上」を「主語の上」に。**
不変条件: _すべての Standing・Turn・Escalation・Prompt は Subject を 1 つ持ち、Subject の型は 1 箇所で定義される。タスク id 0 や `planOrder[0]` を番兵に使わない。_

**S4. エスカレーションを 3 つに分ける (2.4 の表)。**
不変条件: _開いている Escalation はタスクに高々 1 つ (例外なし)。Prompt は保存されず、ライブのプロンプトと 1 対 1。Alarm は条件と 1 対 1。_
併せて「1 時間」を廃止: _Escalation は、回答されるか、それが立脚する前提 (premiseRev / head / workflowState / メンバーへの配信) が変わるまで有効。_
これで "One escalation per task" 節の優先順位 4 項目と取り下げ 4 項目が、前提の定義 1 つに畳める。

**S5. リーダーターンは 1 つの型、運び手は実行戦略。**
不変条件: _ループは運び手を知らない。fork でも router でも gate checker でも、Turn の形・文脈 (`DEVHUB_CONTEXT`)・終了判定は同じ。_
「Not forked」の 5 条件は `run_background` 内の fallback 表になり、仕様からは「fork できないとき router で走らせる」の 1 行になる。

**S6. ループが条件も返し、放置の不在を検査する。**
不変条件: _パスの後、開いているタスクは working / 行為あり / 未消化の Standing あり / 人待ち / gated / direct / off のいずれか。_ (性質テストで機械検査。)

**S7. 設定の層の原理を 1 文で (2.8)。**
不変条件: _あるキーが書ける場所は、(誰のものか, 何の語彙か) から一意に決まる。読めないファイルは 1 つの規則で扱われ、同じ場所に表示される。_

**S8. プロトコル版を、検査するか消すか (2.9)。**
不変条件: _ワイヤの互換性は機械が検査する。人が上げる整数に依存しない。_

**S9. 規則カードから文面を生成 (2.10)。**
不変条件: _エージェントに与える規則の意味は 1 箇所に書かれ、charter・skill・help・拒否文・docs はその射影。_

**S10. 語彙を 1 表に固定 (2.12)。**
`event` はリーダー宛配信をやめて `LeaderTurn`、メンバー宛は Standing。`notice` は画面のトーストだけ。`handler`→`leader-turn`、`worker`→`member`、`human`→`person` をコード・イベント型・`DEVHUB_CONTEXT` で揃える (シムなし原則に従い一括で)。

**問い直す価値のある仕様判断 (確信は中程度)。**

- 「gate は nag を止めるだけ」(`docs/orchestrator.md:120-127`)。その結果、gated タスクに events は届き、届けると「タスクが動いた」ので保留中のエスカレーションが取り下げられ、メンバーには「まだ番ではない」と前置きする。_届けるが番ではない_ は、gate が「待つ」を意味していないことの現れ。gate を「メンバーへの配信も保留する (人の言葉を除く)」にすれば、前置き文・取り下げ・`wait_unrecorded` との相互作用が単純になる。却下理由 (PR のコメントに早く反応させたい等) があるなら、それを書く。
- `instruction` と `escalation_answer` は「メンバーが働いていても、gated でも、off でも送る」。ループ疑似コードの 4 行のうち 3 行にこの但し書きが付く (`docs/orchestrator.md:53-55`)。「**人の行為は常に即時、DevHub 起点の行為だけが mode と gate に従う**」という 1 規則 (`by_person`) として最上位に書けば、行ごとの但し書きは不要。現在はリーダーの `agent send` も `instruction` として同じ扱いを受けるので、この規則は実は「人の」ではない — どちらなのかを決めるべき。
- 状態の優先順位 `処理中 > 直接対話中 > 確認中 > 回答待ち > 待機 > 放置` は 6 つの独立した事実を 1 語に潰す。ボードが 1 語しか出せないのは表示の都合で、CLI/JSON は事実の組 (`{member, leader, direct, awaitingPerson, held}`) を返す方が、エージェントが「処理中だが回答待ちでもある」を誤読しない。

---

## 5. 進め方の提案

各ステップは main を緑に保つ。順序は「次の事故を防ぐ効果が大きく、変更が局所的」なものから。

**Step 0 — 止血と可視化 (半日)。** 仕様変更なし。

- S6 の性質テストを現行コードに対して書く (落ちたらそれが次の F 番)。
- `#questionTries` を `Task.notices` に載せる (移行表 `:4005` の未了行)。screening と同じ道具で 1 コミット。
- `#routerTurn`/`#routerHandles` に `HANDOVER_MS` 相当の逃げ道とログを付ける (S1 までの暫定、暫定と明記)。
- 存在しない物を指すコメント (2.11 の 4 件) を消す。

**Step 1 — Turn (S1)。** 2〜3 コミット。

1. `turnOf(entries, askedEntry)` を `model/` に置き、`forkTurnOf` をその別名にする (挙動不変)。
2. member の送信で `askedEntry` を記録し、`MemberRuns` の `seen` を `turnOf(...).over || running` に替える。`#sending`・`handed` を Turn の状態に吸収。
3. router フォールバックを同じ Turn に載せ、`#routerTurn`/`#routerHandles`/`#routedQuestions` を削除。`statusAfterSend` を削除し、回帰テスト (sim F3/F7/F10 相当) が通ることを確認。

(追記: 3 の router の Turn と `statusAfterSend` の削除は Step 4 に回した。プロセスをまたぐ revision (R7) の問いがあるので、router/Turn の仕事と一緒にする。)

**Step 2 — Subject と台帳 (S2, S3)。** 4〜5 コミット。

1. `Subject` 型を定義し、`subjectOf`・`SessionContext`・`kindKey` をそれに寄せる (挙動不変のリファクタ)。
2. `Task.notices` を `Standing` に一般化 (保存形式の版を 1 つ上げ、移行関数 1 段)。種類の性質を表 1 枚に。
3. メモリの「言った」集合を 1 つずつ台帳へ: `#unreadSaid` → `#bugNoted` → `#untrackedIssues` → `#syncSaid` → `#waitTold` → `#workflowAsked`。各 1 コミット、各々テストで「再起動後に二度言わない」を足す。
4. `agent.untasked`・`gate.check`・`gate_overdue` を主語つき Standing に。`InvariantWatch.edge` を削除。
5. `Task.events` を `to: member` の Standing に。

**Step 3 — エスカレーションの分割 (S4)。** 仕様を先に書き直してから。

1. kind の性質表を導入し、6 述語をそこから引く (挙動不変)。
2. (c) Alarm を台帳へ移す (`no_profile`, DevHub の `devhub_bug`)。`planOrder[0]` への付与と `taskId: 0` を削除。
3. (b) Prompt を導出ビューにする。`#watchPermissions`/`#watchQuestions` の raise/withdraw を削除。
4. 「1 時間」を前提ベースの失効に置換。`#watchHour`・`#typing` 除外を削除。

**Step 4 — LeaderTurn と EventDispatcher の縮小 (S5)。**

1. DevHub 自身の行を `custom.*` から `devhub.*` の判別共用体へ。
2. 運び手を `run_background` の戦略に。gate checker も同じ口から。
3. `EventDispatcher` の pending/merge/relevant を削除し、人の言葉とタイマーの即時送達だけを残す。仕様の「キューはない」を実装と一致させる。

**Step 5 — 文面・語彙・文書 (S9, S10, 2.11)。** 並行可。

- 規則カード + 生成 (kind → verdict → decoy → verb の順)。
- 語彙の一括改名 (1 語 1 コミット、機械的)。
- `docs/orchestrator.md` から移行表とインシデント記述を `docs/decisions/` へ。`docs/editor-extensions.md` の "As built" を本文に統合し、決定 23/24 を 1 つの「設定の木」節に書き直す。

**Step 6 — 設定とプロトコル (S7, S8)。** 独立。

- 層の原理を仕様に 1 文で書き、README の「One file」を直す。`[extensions.x] settings` と `init_options` の所属を原理に合わせて決める。読めないファイルの扱いを 1 つに。
- プロトコル版: 検査を入れるか、削除してビルド id に。

**プロセスへの提案 (Step 0 と同時に)。**

- シミュレーション所見を塞ぐ PR には「破れた不変条件」を 1 行書く。既存の不変条件で言えないなら、それは仕様の穴で、先に仕様を直す。
- フェーズを切るなら、各フェーズの終わりに「削除した機構の一覧」と「残した例外の一覧」を出し、例外が増えたフェーズは次に進まない。
- 所見の識別子は `sim-2026-12-04/F7` のように run で名前空間を切る。コードコメントには書かない。

---

## 付: 確信度

| 指摘                                             | 確信                                               | 根拠の種類                                    |
| ------------------------------------------------ | -------------------------------------------------- | --------------------------------------------- |
| 2.1 ターン推定の多重化                           | 高                                                 | コード + コミット本文が同じ診断               |
| 2.2 9 通りの機構                                 | 高                                                 | コード (各フィールドを確認)                   |
| 2.3 router 影機構・キューの残存                  | 高 (存在) / 中 (`events.turn` の落とし得るか)      | コード、後者は未追跡                          |
| 2.4 3 概念の合成、`planOrder[0]`                 | 高 (構造) / 中 (無関係タスクが nag 免除になる実害) | コード読解、未再現                            |
| 2.6 判断木の二重                                 | 中                                                 | 条件の差は確認、ずれた実例は未発見            |
| 2.8 設定層                                       | 高 (経緯と分割) / 中 (README の古さは grep のみ)   | docs + git                                    |
| 2.9 版番号が読まれない                           | 中〜高                                             | `src` 非テストの grep。配送側の別検査は未確認 |
| 2.13 巨大ファイル                                | 高 (事実)                                          | 行数                                          |
| place/machine、エディタ、ターミナル、web、Go CLI | 評価なし                                           | 未監査                                        |
