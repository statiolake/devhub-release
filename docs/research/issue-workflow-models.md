# DevHubのIssueフローに使える既存モデル

DevHubの要件に近いのは、**工程のコースをプロセス木で表し、工程を越える条件をDevHubが検証する**構成。担当への配信、待機の登録、担当交代は、共通の作業ライフサイクルとして扱う。

## 工程の構造

**プロセス木（process tree）**は、工程を順序、択一、並行、繰り返しで組み立てる。並行ブロックではすべての子工程が終わってから先に進む。差し戻しは、修正と再検証を繰り返す範囲をブロックとして明示できる。この表現には構造による健全性の利点があり、ブロックをまたいだ依存関係に制約がある。 [Rennert・van der Aalst, _Improving Precision in Process Trees Using Subprocess Tree Logs_, §2](https://vdaalst.com/publications/p1460.pdf#page=4)、[Huangほか, _Discovering Sound Free-choice Workflow Nets With Non-block Structures_, §2](https://vdaalst.com/publications/p1317.pdf#page=3)

DevHubでは、チームごとにIssueありとなしの2本を定義できる。Issueありは「担当決定 → 実装 → 検証 → 完了承認 → 仕上げ」、Issueなしは「担当決定 → 作業 → 完了承認」が一例。まず順序を扱い、差し戻しの範囲を明示する。並行ブロックは、実装と検証で独立して進められる工程があり、合流時に両方の完了が必要になったときに使える。Issueの後付けや移管では、Lunaが既存タスクとの関係を判定し、DevHubが新しいコースの有効な通過記録を確かめる。コースはタスクに記録し、リンクが消えただけでは変えない。

**Workflow netの健全性（soundness）**は、到達できる各状態から完了への経路が残ること、完了時に他の工程を残さないこと、どの工程にも実行可能な経路があることを要求する。設定の検証にはこれらを目安として使える。実際のCIや人の承認が到着すること、繰り返しが現実に終わることは、コースの構造からは判定できない。 [van der Aalstほか, _Soundness of Workflow Nets_, §5](https://www.vdaalst.com/publications/p628.pdf#page=11)

## 工程を飛ばせなくする

Azure Pipelinesは、パイプラインのステージとは別に、リソース所有者が承認とチェックを設定する。必要なチェックがそろうまで次のステージは始まらず、拒否やタイムアウトでも実行されない。Jira Cloudも、遷移前の検証に失敗すると状態更新と遷移後の処理を行わない。DevHubではチームが工程を組み、DevHubがCLI・画面の共通処理で、いま許される操作と必要な通過記録を検証する構成が考えられる。 [Microsoft Learn, _Define approvals and checks_](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/approvals?view=azure-devops)、[Atlassian, _Configure advanced work item workflows_](https://support.atlassian.com/jira-cloud-administration/docs/configure-advanced-issue-workflows/)

たとえば必須の検証が済むまで完了報告の `release` を拒否し、仕上げが済むまで `task done` を拒否する。通過記録は対象のPR・変更・報告に結び付け、差し戻し前の承認が遅れて届いても次の実行に流用できないようにする。GitHub上で直接マージできる権限がある場合は、DevHubでの検証とは別に、GitHub上のブランチ保護が必要になる。GitHubは必須レビューやチェックを要求でき、変更時に古い承認を無効にする設定も持つ。 [GitHub Docs, _About protected branches_](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)

## GitHub Projectsのレーンと不変条件

DevHubはレーンをタスクの状態判定に使っている。ブロックされたタスクに待ち先のゲートがなく、担当も作業中でなければ `blocked_no_gate` を出す。quietレーンに置かれたカードしか作業対象に残っていない場合は、放置を示す `not_blocked` を抑える。Issue配下のPRのレーンはタスクの進行可否に使わず、CI失敗や未解決コメントは引き続き観測する。 [DevHubのカード分類と状態判定](../orchestrator.md#one-controlling-issue)

Issueありのコースでは、工程ごとに対応するレーンと、成立すべき条件を定義する。同じ定義から、DevHubが許可する操作と、GitHub側でカードが直接移動したときに検知する違反を決める。たとえば「レビュー待ち」のレーンに入った時点で、対象PRとレビューの待ち先がそろっていれば有効な待機とする。欠けていれば、待ち先を登録するか、適切なレーンへ戻すよう届ける。カードを後段のレーンに動かしても、検証や承認の記録がなければ必須工程を通過した扱いにはしない。レーンに依存する条件はIssueありのコースに置き、通知に応答がない場合の扱いはDevHub共通とする。

## 通知、待機、差し戻し

**Workflow Resource Patterns**は、作業の提示、割り当て、着手、中断、完了を個別に記録する。BPMNにも、実行中の工程を中断するタイマーと、工程を維持しながら別の処理を始めるタイマーがある。DevHubでは配信の履歴に加え、有効な待機を記録したかを見れば、通知の成功と停滞の解消を区別できる。 [Russellほか, _Workflow Resource Patterns_, §2.3、図5](https://www.vdaalst.com/publications/p250.pdf#page=9)、[OMG BPMN 2.0.2, §10.5.4](https://www.omg.org/spec/BPMN/2.0.2/PDF#page=283)

工程で認める待ち先と解除条件をDevHubに記録したら、条件が変わるまで同じ担当への催促を止める。メンバーが「待機中」と返して終了した時点で、作業再開・待機登録・エスカレーションのどれも確認できなければ、同じ通知を再送せず、リーダーに担当の措置が必要なことを届ける。人の承認待ちは保持し、タイムアウトを承認として扱わない。DevHubのゲートは条件を満たす相手と観測対象を持っているので、待機の記録を検討するときの既存の出発点になる。 [DevHubのゲート条件](../../apps/desktop/src/model/gateConditions.ts)

## Projectごとの定義に必要な情報

| 要素                       | 定義すること                                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 追跡の対象                 | タスクを制御するIssueと、そのIssueで適用するProject。追跡の開始・終了条件。                                                                     |
| 工程とレーン               | 工程とGitHub Projectsのレーンの対応。成立すべき条件と、条件が欠けているときに誰が対応するか。                                                   |
| 現在の責任者と作業上の役割 | Issueのアサインから現在の責任者を読み取る。実装者や検証者などの役割は、成果物や作業の履歴から判定する。アサインの変更後も役割の記録を保持する。 |
| 待機                       | 解除条件を観測できるようにする。条件の成立前に担当が確認する工程と、成立時だけ担当が動く工程を表現する。                                        |
| 承認                       | 対象の成果物、承認する操作、承認者の役割を指定する。ある操作への承認を別の操作に流用しない。                                                    |
| レビューと引き継ぎ         | レビューコメントから判断に必要な分類を得る規則と、分類ごとの許可操作・次の担当を指定する。                                                      |
| 成果物の操作               | ブランチやPRの状態を条件にし、どの役割にどの操作を許可するかを指定する。                                                                        |

レビューの判断、責任の引き継ぎ、Draftの解除はそれぞれ独立した操作として扱う。たとえば「承認し、Draftを維持した状態で担当に判断を戻す」を定義できる。こうすると、承認後もPRを提出した担当の判断が残るフローや、Draft解除をきっかけに別の自動化が動くリポジトリのフローを表現できる。

Issueのクローズを完了条件にできるようにする。マージや中間工程の承認は、設定された工程を通過した記録として扱う。リリースなど別のIssueで追跡する作業は、そのIssueのコースで完了まで追う。
