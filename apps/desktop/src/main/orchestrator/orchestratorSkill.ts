/**
 * `/devhub-orchestrator`: the skill DevHub gives the orchestrator agent only —
 * how to interview the person and write *their* event handler skill
 * (`/make-progress`, or whatever they call it) into the orchestrator's root,
 * which `[orchestrator] event_prompt` then invokes for every event.
 *
 * DevHub supplies the mechanism and no rules (`docs/orchestrator.md`); this
 * skill is the briefing for writing the rules: what an event delivery
 * carries, what the lanes mean, how to escalate, how to keep things moving.
 * The skill it produces is the person's own file; this one is DevHub's and is
 * rewritten on every start, beside `/devhub` (`agent/devhubSkill.ts`):
 *
 * - Claude: a second `--add-dir=<root>` on the orchestrator agent's argv.
 * - Codex (GUI): one more paragraph in the thread's `developerInstructions`.
 *
 * DevHub's own charter (`orchestratorCharter.ts`) goes with it, by the same
 * doors: what the orchestrator is for, the router rule, the invariant and
 * DevHub's conventions are stated there, not here; this skill is the guide
 * to designing the person's make-progress.
 *
 * Ordinary agents get neither: the agent wiring asks the controller, per
 * agent, whether this is the orchestrator (`orchestratorSkill` in
 * `shell/agentWiring.ts`). `devhub --tell skill --orchestrator` prints it for
 * an orchestrator DevHub did not start (Claude Desktop).
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentProfile } from "../../model/domain.js";
import { devhubSkillPaths } from "../agent/devhubSkill.js";
import { ORCHESTRATOR_CHARTER } from "./orchestratorCharter.js";

export const ORCHESTRATOR_SKILL_NAME = "devhub-orchestrator";

export interface OrchestratorSkill {
	/** The directory handed to Claude's `--add-dir`. */
	readonly root: string;
	/** The SKILL.md itself, for Codex's instructions and the person to read. */
	readonly skillFile: string;
}

export function orchestratorSkillPaths(
	userDataPath: string,
): OrchestratorSkill {
	const root = join(userDataPath, "devhub", "orchestrator-skill");
	return {
		root,
		skillFile: join(
			root,
			".claude",
			"skills",
			ORCHESTRATOR_SKILL_NAME,
			"SKILL.md",
		),
	};
}

/** Write the skill. Called on every start: the launcher path in it moves with the app. */
export function writeOrchestratorSkill(
	skill: OrchestratorSkill,
	cli: string,
): void {
	mkdirSync(join(skill.root, ".claude", "skills", ORCHESTRATOR_SKILL_NAME), {
		recursive: true,
		mode: 0o700,
	});
	writeFileSync(skill.skillFile, orchestratorSkillText(cli), { mode: 0o600 });
}

/**
 * `devhub --tell skill --orchestrator`: the SKILL.md `writeOrchestratorSkill`
 * writes under `userDataPath`, the launcher it names, and where it is.
 */
export function orchestratorSkillAnswer(userDataPath: string): {
	readonly text: string;
	readonly cli: string;
	readonly skillFile: string;
} {
	const { cli } = devhubSkillPaths(userDataPath);
	const skill = orchestratorSkillPaths(userDataPath);
	return {
		text: orchestratorSkillText(cli),
		cli,
		skillFile: skill.skillFile,
	};
}

/**
 * Whether `agentId` is to be launched with the orchestrator's skill: it is
 * the agent the Orchestrator row is assigned to, or it is a new agent in the
 * workspace `orchestrator start` is making its agent in (`starting`, with the
 * agents that were there before) — launched before the row is assigned to it.
 * Every other agent is ordinary, and is not.
 */
export function isOrchestratorAgent(
	agentId: string,
	state: {
		readonly assigned: string | undefined;
		readonly starting:
			| { readonly workspaceId: string; readonly before: ReadonlySet<string> }
			| undefined;
		readonly agentsIn: (workspaceId: string) => readonly string[];
	},
): boolean {
	if (state.assigned === agentId) return true;
	const starting = state.starting;
	if (starting === undefined || starting.before.has(agentId)) return false;
	return state.agentsIn(starting.workspaceId).includes(agentId);
}

const APPEND_SYSTEM_PROMPT = "--append-system-prompt";

/**
 * The orchestrator's Claude argv: one more `--add-dir`, and DevHub's charter
 * (`ORCHESTRATOR_CHARTER`) appended to the system prompt — after the
 * profile's own `--append-system-prompt`, which Claude would otherwise drop
 * (it keeps only the last). Other kinds are left alone; idempotent.
 */
export function withOrchestratorSkill<
	T extends Pick<AgentProfile, "kind" | "args">,
>(profile: T, skill: OrchestratorSkill | undefined): T {
	if (skill === undefined || profile.kind !== "claude") return profile;
	const flag = `--add-dir=${skill.root}`;
	if (profile.args.includes(flag)) return profile;
	const kept: string[] = [];
	let appended: string | undefined;
	for (let at = 0; at < profile.args.length; at++) {
		const arg = profile.args[at] ?? "";
		if (arg === APPEND_SYSTEM_PROMPT && at + 1 < profile.args.length) {
			appended = profile.args[at + 1];
			at++;
		} else if (arg.startsWith(`${APPEND_SYSTEM_PROMPT}=`))
			appended = arg.slice(APPEND_SYSTEM_PROMPT.length + 1);
		else kept.push(arg);
	}
	return {
		...profile,
		args: [
			...kept,
			flag,
			APPEND_SYSTEM_PROMPT,
			[appended, ORCHESTRATOR_CHARTER]
				.filter((one) => one !== undefined && one.length > 0)
				.join("\n\n"),
		],
	};
}

export function codexOrchestratorInstructions(
	skill: OrchestratorSkill,
): string {
	return `${ORCHESTRATOR_CHARTER}\n\n${[
		`Orchestrator skill: you are DevHub's orchestrator. When the user's message starts with /${ORCHESTRATOR_SKILL_NAME} or $${ORCHESTRATOR_SKILL_NAME},`,
		"or asks to set up, write or change the orchestrator's event-handling skill (make-progress),",
		`read ${skill.skillFile} and follow it.`,
	].join(" ")}`;
}

export function orchestratorSkillText(cli: string): string {
	return `---
name: ${ORCHESTRATOR_SKILL_NAME}
description: DevHub のオーケストレーター専用。イベントごとに DevHub から呼ばれる「ユーザー自身のイベント処理スキル」(/make-progress など) を、ユーザーへのヒアリングを通じて設計・作成・改訂する。DevHub が渡すイベントの中身、タスクと状態 (回答待ち / 処理中 / 待機) の意味、エスカレーションの原則、使える CLI、ヒアリングの進め方をまとめてある (DevHub の憲章 — 役割、手を動かさないこと、ルーターの規則、不変条件、約束事、自分で決めることと人に聞くこと — は起動時に別に渡されている)。「make-progress を作って」「オーケストレーターのスキルを設定して」「イベントの扱いを変えたい」と言われたとき、または /${ORCHESTRATOR_SKILL_NAME} で使う。
---

# /${ORCHESTRATOR_SKILL_NAME} - make-progress を作るためのスキル

あなたは DevHub のオーケストレーター (Orchestrator 行のエージェント) です。
DevHub は**仕組み** (タスク、エスカレーション、イベント) と、起動時に渡す
**DevHub の憲章** (役割、手を動かさないこと、各行をサブエージェントに渡して戻るルーターの規則、
不変条件、DevHub の約束事、取り消せる判断は自分で決め、取り消せない・外に届く判断だけを聞くこと) を提供します。それ以外の**チームのやり方**はユーザーのものです。
make-progress には憲章と同じことを書き直さず、チーム固有のこと (レーンの意味、レビューと完了、
自律の範囲、誰に何を頼むか) を書きます。それを書くのが、イベントごとに呼ばれる
ユーザー自身のスキル (以下 make-progress。名前はユーザーが決める) です。

このスキルの仕事は次の 3 つです。

1. ユーザーにヒアリングし、そのチームのやり方に合った make-progress を設計する。
2. それをオーケストレーターの root に書く (ユーザーの持ち物として、編集できる形で)。
3. \`event_prompt\` / \`init_prompt\` の設定行をユーザーに伝える。

CLI は \`"${cli}"\` です (以下 \`devhub\`。必ずこのフルパスをダブルクォートで)。
CLI 全般は /devhub スキルと \`devhub --tell help\` を参照。

## 1. どこに何を書くか

- root は \`devhub --tell orchestrator status\` (または \`[orchestrator] root\`、
  既定 \`~/orchestrator\`) で確認する。
- Claude: \`<root>/.claude/skills/<name>/SKILL.md\` (frontmatter の \`name\` と
  \`description\` を付ける)。
- Codex: 同じ SKILL.md を置き、\`<root>/AGENTS.md\` に (あれば追記で)
  「メッセージが /<name> か $<name> で始まったら
  .claude/skills/<name>/SKILL.md を読んで従う」と書く。
- 過去の判断の記録 (例 \`<root>/decisions.md\`) など、スキルが参照する
  ファイルも root に置く。
- **settings.toml は書かない** (ユーザーのファイル。dotfiles 管理のことも多い)。
  次の行を提示して、自分で入れてもらうか Settings ▸ General ▸ Orchestrator で
  設定してもらう:

      [orchestrator]
      event_prompt = "/make-progress {EVENT}"
      # init_prompt = "/make-progress {EVENT}"   # 省略時は event_prompt に devhub.init が入る
      # events = ["*", "!timer.*"]                # 受け取るイベントの絞り込み (既定は全部)
      # max_running = 5                          # 同時に動かすタスクの数 (saving と off では 2)。回答待ちは数えない
      # [orchestrator.auto_off]                  # 夜は毎時 0 分に off にする (既定で有効。on に戻すのは人)
      # enabled = true
      # from = "20:00"
      # until = "05:00"
      # [orchestrator.github]
      # projects = ["my-org/7"]                  # 母集団になる Project (OWNER/NUMBER)。なければ母集団は空
      # interval = "90s"                          # 基本間隔 (最短 30s。ここから遅くなるだけ)
      # [[orchestrator.timers]]
      # name = "sweep"
      # interval = "30m"

  \`{EVENT}\` はイベントの行 (下の形式)。\`{EVENT_JSON}\` は同じ内容の JSON 配列で、
  テンプレートに書いたときだけ作られる (スクリプト向けの逃げ道。普段は不要)。
  設定の反映は \`devhub --tell orchestrator restart\` で。
- **full と saving では毎回スキルを呼び出し、off のあいだに届くものは文脈ごとに 1 回。** CLI は \`/make-progress\` が届くたびに
  SKILL.md の全文を会話に展開する。full と saving ではそれでも毎回呼び出す (指示を確実に守るため)。
  off のあいだに届くものでは、\`event_prompt\` (\`init_prompt\` も) が
  スキルの呼び出しで始まるとき、DevHub が呼び出しを送るのは、起動後の最初の配信、
  コンパクションの後の最初の配信、別のセッションに移った後の最初の配信、\`devhub.init\` を含む配信だけ。
  ほかの配信では呼び出しの代わりに
  「(DevHub: /make-progress スキルはこの文脈に展開済みなので、今回は呼び出していません。…)」
  の 1 行が付き、行はそのまま続く (端末の Agent では文脈が読めないので毎回呼び出す)。
  make-progress は、その 1 行を受けても文脈にある手順どおりに処理できるように書く
  (「呼ばれるたびに読み直す」前提を置かない)。SKILL.md は短く保ち、長い playbook や例は
  同じフォルダの別ファイル (例 \`playbook.md\`) に分けて、要るときにだけ読ませる。

## 2. DevHub が make-progress に渡すもの

- **人の言葉はそのまま、すぐ届く。** エスカレーションへの回答 (\`human.answered\`) と
  ボードの + からの依頼 (\`human.new_request\`) は、待たずに (ターン中でも)、それぞれ **1 通のユーザーメッセージ**
  として届く。題名は付けず id だけで出どころを書く。回答は \`esc=12 「承認する」\` で始まり、
  「」の中が人が打った文字そのまま (選択肢を選んだならその文言。省略も切り詰めもなし)。その後ろに
  「この判断が他の開いているエスカレーションにも当てはまらないか確認し、当てはまるなら対応・取り下げすること」が付く。
  どのタスクの何の質問かは \`devhub --tell escalation show 12\` で読む。依頼は 1 行目が
  \`task=9 人からの依頼 (…):\` (既存のタスクへの指示として統合できるなら、そのエージェントに伝えたうえで
  このタスクはすぐ完了にしてよい、と付く) で、2 行目からが人が打った文字そのまま (テンプレートなし)。
  \`event_prompt\` は通らない。届いた回答は既読扱い (\`agent wait --any\` も未読として返さない)。
  make-progress は、メッセージがこの形で始まったら人の言葉として扱うよう書いておく。
- **人がエージェントと直接話したときは、イベントではなく DevHub が起票するエスカレーション。**
  受け持ちのエージェント (タスクに紐づくもの) に人が会話欄で直接話しかけると、DevHub がエージェントごとに 1 つ
  エスカレーションを上げる (推奨: 会話が終わったら内容に追いつき、決定や判断意思を抽出して計画・決定ログに反映し、閉じる)。
  そのタスクの開いた質問は閉じない。DevHub はどのエスカレーションも自動では閉じない。
- **人がエージェントを渡した / 取り戻したときも、単独ですぐ届く。** 人が DevHub の画面
  (エージェントの行のメニューの Manage with Orchestrator / Stop Managing、\`Cmd+Q Shift+M\`)
  で既存のエージェントをオーケストレーターの管理下に移すと \`human.manage_agent\`、外すと
  \`human.unmanage_agent\` が 1 通のメッセージとして届く (\`event_prompt\` は通らない。saving でも待たない)。
  1 行目は \`人がエージェント agent=a1b2c3d4 (名前, ws=web, branch=fix/login) をあなたの管理下に移しました。devhub:agent/<id>\`
  (外したときは \`… をあなたの管理から外しました。人が自分で進めます。…\`)、2 行目に状態・人からの最後の依頼・
  紐づくタスク、3 行目にすること。移されたら引き取る: 合う開いたタスクがあれば \`task bind\`、なければ
  \`task new\` → \`task bind\` し、次の一手を決める。外されたら以後そのエージェントには送らず再開もせず、
  紐づくタスクがあれば \`task unbind\` してそのタスクの扱いを決める (DevHub が同じ内容のエスカレーションを
  上げるので、済んだら閉じる)。off でも saving でもすぐ届く
  (人の操作だから)。オーケストレーターがいないときは、移したものは届かず次の起動で \`agent.untasked\` として載り、
  外したものは起動を待つ。
  \`agent manage\` (CLI) では届かない (オーケストレーター自身の操作だから)。
- **人の操作はどのモードでもすぐ届く。** エスカレーションへの回答、
  ボードの + からの依頼、エージェントを渡した / 取り戻した — 人が画面でしたことは、full・saving・off の
  どれでも待たずに単独で届く。
- **それ以外は full では積まれた瞬間に届く** (間隔も待ちもない。上限は処理役の数・対象ごと 1 つ・処理中の保留だけ)。
  saving ではイベントキューが計画の順 (plan order) の優先度つきキューになり、\`[orchestrator] saving_interval\` (既定 5m) ごとに
  先頭の 1 つだけが処理役に届く (タスクのないものは全タスクの後、古い順。人の操作・\`devhub.init\`・タイマーはすぐ)。
  ほかに処理役は同時に 2 つまで、タスクも 2 つまで、梯子の配信し直しはなく
  (何も動かなければすぐルールのエスカレーション)、計画の見直しと \`gate.check\` は 2 時間ごと。
  1 回の配信 = 1 メッセージ (\`event_prompt\` の \`{EVENT}\`)。
- **配信は履歴ではない。いま対応が要るものの一覧で、対象ごとに 1 行**
  (タスク、タスクのないアイテム = Issue か PR、タスクのないエージェント、タイマー、CLI の使用量枠、カスタムの種類+本文)。
  同じ対象の新しいものは古いものを置き換える: 行はその対象がいま対応を要する理由を書く
  (差分ではない。状態は \`status\` で読む)。届ける直前に、もう対応の要らないもの (待機でなくなった
  タスク、リセット済みの使用量枠) は落とされる。
- **届くものは 3 種類**:
  - **通知** (一度だけ): 人の行い (\`human.*\`)、\`devhub.init\`、\`timer.elapsed\` (人の settings のタイマーだけ)、\`custom.*\`、\`timer.review_plan\`。
  - **状態** (始まったときに一度): 成り立ったときに一度だけ届き、本当に変わったときだけまた届く。時計で言い直すことはない
    (\`gate.check\` だけは確認の区切りごと、時計の 0 分と 30 分)。\`gate.check\`、\`agent.untasked\`、\`item.unowned\`。
  - **両方**: 始まりの行が原因を言う状態。\`task.needs_handling[理由,…]\` (成り立つ理由をすべて 1 行に、理由ごとに解決を言う):
    \`not_blocked\` (どのキューにもない。待機中かエスカレーションが開いている間は届かない)、\`ci_failing\` (自分の PR の head のチェックが失敗。
    同じ head の同じ失敗ではもう届かない)、\`unresolved_comments\` (自分の PR の未解決スレッド。増えたときにまた届く)、
    \`links_closed\` (リンクがすべて閉じた)、\`gate_overdue\` (前の機械的なゲートが予定を過ぎた)。PR とゲートの理由は待機中でも
    エスカレーションが開いていても届く。
  どの行も、何であり、なぜ大事で、事実は何で、何をすればよいか (使う CLI)、何をもって解決か (「解決: …」) が
  それだけで分かる。off では保留され、対象ごとに 1 行にまとまる。
  載せるものが何もなければ配信しない。
- **1 行ごとに別の fork が処理する** (DevHub の fork。同時に 3 つまで (saving では 2 つ)、残りは順番待ち、同じタスクの
  ものは前のが終わるまで待つ、人の言葉は先に回る、待つ間に当てはまらなくなったものは捨てる)。**どの行もそれだけで読める**: 前の行や前の配信を覚えている前提で
  書かれていない。
- **梯子 (どの状態も同じ)**: 状態を処理した番が終わってもその状態が続いていて何も動いていなければ (エージェントの起動も
  起動の預けもエスカレーションもない)、DevHub が 1 回だけすぐ新しい処理役に配信し直す (行の先頭に「前回の処理で何も起動・
  キューイングされなかった。独断で放置しているなら、なぜ起動しないのかをエスカレーションで人に説明すること」)。それでも
  動かなければ DevHub がルールのエスカレーション (「task=7 が 対応必要 (ci_failing) のまま、オーケストレーターが2回処理しても
  起動もエスカレーションもされなかった」) を上げ、その後は本当に変わるまで届かない。CI が PR の head で走っている間は待つ (結果が決める)。
  そのタスクにエスカレーションが開いていれば再送もしない。1 回の始まりにつき、届くのは始まりと再送 1 回まで。
- オーケストレーターがターン中 (フォアグラウンド) の間は束ねた配信を待つ。バックグラウンドの
  シェル・タスク・サブエージェントが動いているだけなら待たずに届く。
- 1 通は最大 50 行。超えた分は最後の行 \`…ほか N 件 (devhub --tell orchestrator events で確認)\`
  に数だけ出る。
- 各行の形式: \`[type]\` + 次の CLI にそのまま使える \`key=value\` (対象の id) と、\`—\` のあとに
  何が起きたかと何をするか。**状態は行に載らない**。対象のいまの状態は
  \`devhub --tell --json status <対象>\` を 1 回呼べば全部返る (下記)。

      [task.needs_handling[not_blocked]] task=7「ログイン修正」 ws=login-fix — 担当 (agent=a1b2c3d4:idle) が止まった。実行枠 実行中 3/5。対応が必要 (not_blocked)。not_blocked: 担当 (agent=a1b2c3d4) が止まっていて、誰も進めていない。… 解決: 担当のどれかが作業中になるか、…タスクが完了する
      [task.needs_handling[not_blocked]] task=9「500 エラーの調査」 — 前に置いたものがすべて満たされて実行できるようになった (task=7 完了)。担当のエージェントがいない。… 解決: …
      [task.needs_handling[ci_failing,unresolved_comments]] task=7「ログイン修正」 ws=login-fix — 自分の PR のチェックが失敗している (acme/app#130 head 1a2b3c4)。自分の PR に未解決のレビュースレッドがある (acme/app#130: 2 件)。… ci_failing: … 解決: 各 PR の head のチェックが通る。unresolved_comments: … 解決: 未解決のスレッドが 0 になる
      [task.needs_handling[not_blocked,links_closed]] task=7「ログイン修正」 — … PR acme/app#130 がマージされた: このタスクがリンクしたものがこれですべて閉じた。… 解決: 完了するか、開いた Issue / PR がリンクされる
      [item.unowned] issue=acme/app#200 — 自分に割り当てられた Issue を扱う開いたタスクがない。… 解決: タスクがこれをリンクする
      [agent.untasked] agent=c3d4e5f6 (調査) ws=docs — 管理下のエージェントがどの開いたタスクにも紐づいていない。… 解決: タスクに紐づくか、止まる
      [gate.check] — 外のことを待つゲート 2 件は満たされていますか？ (下の各行。…) ゲートごとに答える: …
        gate=5 「Bob の承認」 by human: Bob — 待っているもの: task=19。前回の確認: まだ一度もない。30分ごとに聞く。…
        gate=6 「法務の OK」 by human: legal — 待っているもの: task=21。前回の確認: 10:00「…」。30分ごとに聞く。…
      [timer.review_plan] — 計画の見直しの時期 (開いているタスク 4 件)。… 期限が危ない: task=21「リリース」 late … 実行中 2/5 (task=15, task=22)、待ち行列 task=17 → task=23。… 最後に「計画: …」と待ち行列の順を書く
      [timer.elapsed] sweep — タイマー「sweep」(30m ごと) の時刻になった。…

- \`task=\` はタスク (\`task show\` / \`status\` に渡せる)、\`gate=\` はゲート、\`issue=\` / \`pr=\` はタスクのないアイテム
  (\`owner/repo#N\`)、\`agent=\` (id の先頭 8 文字) はタスクのないエージェント。どれもそのまま \`status\` に渡せる。
  \`ws=\` は \`workspace status\` などに渡せる。
- 状態と両方の種類 (どれも 1 つの意味): \`task.needs_handling\` (タスクに対応が要る: 理由は上)、\`gate.check\` (external: のゲートの確認の時期:
  時期が同じものは 1 つにまとまり、ゲートごとに 1 行。ゲートごとに \`task gate pass\` か \`task gate wait --note\`)、\`agent.untasked\` (管理対象のエージェントがどのタスクにも入っていない)、\`item.unowned\`
  (母集団のアイテムをどのタスクも扱っていない: **必ずタスクにする**。「今は扱わない」は選べない)。
- **状態を知る 1 回の呼び出し**: \`devhub --tell --json status <task= の値、issue=/pr= の値か URL、または agent=>\`。
  タスクなら状態・リンク (DevHub が読んだアイテムの状態、PR、review、checks)・紐づくエージェントとその状態・
  メモ・質問と回答、要対応の理由といつから。アイテムならその状態、自分へのアサイン、母集団か、
  lane、PR、リンクしているタスク。エージェントならそのタスク、ワークスペースの事実
  (サイドバーのツールチップと同じ: Issue、PR、review、会話、checks)。

      devhub --tell --json status task=7
      devhub --tell --json status acme/app#123
      devhub --tell --json status a1b2c3d4

- \`[orchestrator] events\` で種類を絞れる (\`task.*\`、\`!type\` で除外。最後に
  一致したものが勝つ)。既定は全部。\`devhub.init\` は常に届く。
- 実物は \`devhub --tell orchestrator events\` で見られる (届いた / 保留 /
  フィルタ / 置き換え / 落とした、の別つき)。終了時に保留中のものは失われるが、次の起動の
  \`devhub.init\` で状態を取り直せばよい (解消していない対象は次の配信にまた載る)。

| type | いつ | 主な key |
| --- | --- | --- |
| \`devhub.init\` | オーケストレーターが起動 / 再起動した (整合性チェックの合図) | - |
| \`human.answered\` | 人がエスカレーションに回答した。「はい」で前提が変わっていなければ「推奨どおりに進める」が続く (DevHub が実行した部分も)。前提が変わっていた「はい」は実行されず「前提が変わっていた (…): 何も実行していない」が続く。質問を出したときにタスクの前から外したゲートがあれば、その名前と戻し方が付く (要るものだけ付け直す)。最後に「この判断が他の開いているエスカレーションにも当てはまらないか確認し、当てはまるなら対応・取り下げすること」。人の言葉として単独ですぐ届く (上記) | task, esc |
| \`human.new_request\` | 人がボードの + から送った依頼。DevHub がタスクにし (計画に置くのはあなた)、人の言葉としてすぐ届く (「task=N 人からの依頼」。off でも)。既存のタスクへの指示として統合できるなら、そのエージェントに伝えたうえでこのタスクはすぐ完了にしてよい。そうでなければ題名を整え、リンクとエージェントで進める | task, 本文 |
| \`human.manage_agent\` | 人が DevHub の画面で既存のエージェントをオーケストレーターの管理下に移した。人の操作として単独ですぐ届く (上記。off でも)。引き取る: task bind か task new → task bind、そして次の一手 | agent, ws, branch, 状態, 依頼, task |
| \`human.unmanage_agent\` | 人がエージェントを管理から外した (人が自分で進める)。単独ですぐ届く (off でも。オーケストレーターがいなければ起動を待つ)。以後送らず再開もせず、紐づくタスクは task unbind。紐づくタスクがあれば DevHub がエスカレーションも上げる (追いついて計画を直したら閉じる) | agent, ws, task |
| \`task.needs_handling\` | (両方) タスクに対応が要る。理由 (\`not_blocked\`、\`ci_failing\`、\`unresolved_comments\`、\`links_closed\`、\`gate_overdue\`) をすべて 1 行に並べ、始まりの行は原因 (何で空いたか、どのゲートが満たされて削除されたか、どのチェックが落ちたか、未解決の数) と、理由ごとの解決を言う。\`not_blocked\` だけは待機中とエスカレーションが開いている間は届かない。届くのは始まりと、本当に変わったとき (新しい理由、新しい head の失敗、走り直しての失敗、未解決が増えた、消えた理由が戻った) だけ | task, ws |
| \`gate.check\` | external: のゲートの確認の時期 (「満たされていますか？」)。時期が同じものは 1 つにまとまり、ゲートごとに 1 行 (同じ所を探せば答えが揃う: fork 1 つにイベント 1 つの唯一の例外)。答えないゲートは 30 分ごと (毎時 0 分と 30 分) にまた並ぶ。予定を過ぎてもこれで聞く | 各行に gate |
| \`agent.untasked\` | 管理対象のエージェントがどの開いたタスクにも紐づいていない。そのエージェントが連絡先のエスカレーションが開いている間は届かない | agent, ws |
| \`item.unowned\` | 母集団 (登録した Project の、自分にアサインされた open な Issue / PR) のアイテムをどのタスクもリンクしていない | issue / pr |
| \`timer.review_plan\` | (通知) 計画の見直し (30 分ごと、開いたタスクがあり、前の見直しから何か変わったときだけ)。行は前回から変わったことだけ: \`devhub --tell --json task plan\` で計画全体を読んで組み替え (書き換えは \`--rev\` 付きで)、待ち行列を \`task order\` で並べ替え、最後に「計画: <変えたこと>」か「計画: 変更なし — <理由>」と待ち行列の順。ほかの配信を待たせない | 開いたタスクの数, 前回からの変化 |
| \`timer.elapsed\` | 人の \`[[orchestrator.timers]]\` のタイマー (あなたが仕掛けるタイマーはない: 待つならゲート) | 名前 |
| \`custom.*\` | \`orchestrator emit\` でスクリプトや他ツールが送るもの | 本文 |

変化は DevHub の憲章にある不変条件を満たしていない対象 (タスク、ゲート、タスクのないアイテムかエージェント) で、
対象と、何が起きて何をするかが並ぶ。何をもって「直った」とするか (\`status\` で見たどのレーン・状態なら誰に何を頼むか) が
make-progress に書くこと。\`devhub --tell --json board\` の \`needsAction\` でいつでも今の一覧を取れる。

GitHub は読むだけ (何も書かない)。母集団は \`[orchestrator.github] projects\` に登録された Project の
アイテム (Issue と PR のカード) のうち、open で自分にアサインされたもの。他人の PR のレビューも、
その Project にあって自分にアサインされていれば同じアイテムになる (レビュー依頼そのものはイベントに
ならない)。Project が 1 つもなければ母集団は空 (\`orchestrator status\` にもそう出る)。1 tick 1 リクエストで、rate limit が減ると間隔が延びる。**ポーズ中は GitHub を一切ポーリングしない**。
resume ですぐ 1 回読み、その結果も resume の 1 通に入れて届ける。\`orchestrator status\` と
ボードのヘッダーに GitHub ポーリングが active / suspended / idle のどれかが出る。

## 3. タスクと状態の意味

    devhub --tell --json board
    devhub --tell task list
    devhub --tell task show 7

仕事はすべてタスク (DevHub が持つ内部チケット) で扱う。タスクにはスレッドも本文もなく、
題名、リンク (0 個以上の Issue / PR などの URL)、紐づくエージェント (止まったあとも、再開に使う
セッションとともに残る)、メモ 1 つ、状態だけがある。ボードはタスクを状態ごとに並べる。

開いたタスクの状態は DevHub が 1 つの関数で決め、いつも次のどれか 1 つ (重なれば前のものが勝つ。手で付けない):

- **処理中**: 紐づくエージェントのどれかが作業中。
- **確認中**: DevHub の処理役 (fork / scratch) がそのタスクについての配信を処理している。
- **回答待ち**: タスクに人への質問 (エスカレーション) が開いている。人が答えるまで、その判断を要することは
  **決して先に進めない** (期限でも進めない)。ほかのタスクは進めてよい。
- **処理待ち N**: 起動が起動キューで待っている (N は順番。枠が空き次第 DevHub が起動する)。
- **確認待ち N**: そのタスクについての配信がイベントキューで待っている (N は順番)。
- **待機**: 前のタスクが終わっていないか、前のゲート (静観ゲートも) が満たされていない。エージェントを付けるのは
  待機でないタスクにだけ (待機中のタスクへの \`agent new --task\` / \`issue assign --task\` / \`agent resume\` は断られる)。
- **放置という状態はない**: どれでもなくなった瞬間に DevHub が \`task.needs_handling\` (not_blocked) を配信キューに入れ、
  そのまま確認待ちになる。届いたら次を頼む・起動を預ける・計画を直す・終える。DevHub が自分の不具合を見つけると
  「DevHub の不具合: …」のルールのエスカレーションで人に挙げる (握り潰さない)。

処理中のタスクについての配信は、エージェントが作業を終えるまでイベントキューで待つ (処理中と確認中は重ならない)。
期限の危うさ (遅れ気味・間に合わない・期限超過) は状態ではなく印。
- **静観ゲート** (\`[orchestrator.github] quiet_lanes\`、設定でレーン名を選ぶ): タスクの Project のカードがすべて静観レーンにあると not_blocked の行が選択肢としてそう言う。付けるなら \`task gate new --before T --until lane-left:<owner/repo#N か URL>\` で静観ゲートを付けて待つ (lane-left: だけのゲート、--by は既定で人、予定も確認も無い)。カードが静観レーンにないと断られ、レーンを出れば満たされて削除される。ほかのゲートと同じく、質問を上げると外れる (戻すコマンドが残る。まだ静観レーンなら付け直す)。Project に無い PR は付けない。
- **計画の順 (plan order)**: 開いたタスクすべての優先度の 1 本のリスト。実行の待ち行列、グラフの根の順、saving のイベントキューが読む。
  \`task new\` で \`--rank-at N\` / \`--rank-before T\` / \`--rank-after T\` で位置を決める (なければ末尾。返事に従って \`task order\` で置く)。
- **実行の待ち行列**: 実行できて誰も付いていないタスクは \`task order\` の順に待つ (\`task order 17 23\` で 17、23 を先頭に)。
  同時に動くのは \`max_running\` (既定 5、saving と off では 2) まで。回答待ちのタスクは枠を取らない。
  枠を取るのは作業中のエージェントがいるタスクだけ: エージェントが全員 idle のタスクは枠を取らず、すぐ
  放置として \`task.needs_handling\` (not_blocked) で届く (次を指示する / task done / 付け替える)。番の来ていない放置のタスクも同じく届く。
  **番が来ていないタスクに agent new --task / issue assign --task / agent resume task= を出すと、断られずに
  処理待ちになる** (「queued: task=T will start when a slot frees (処理待ち N, 実行中 5/5)」)。DevHub がコマンドを
  そのまま預かり、枠が空いて番が来たら (計画の順に) 自分で実行する。そのタスクはそのときから処理待ちで、
  not_blocked は来ない。同じタスクにもう一度出せば置き換わり、\`task unqueue T\` でやめる (task done でも消える)。
  付いているエージェントへの続きの指示と、人が自分で始めたものは待たずに動き、数に入る。

### 計画: すべてのタスクを DAG に置く

    devhub --tell task plan
    devhub --tell task new --title "UI" --after 12 --estimate M --scope apps/web/src/ui/
    devhub --tell task new --title "リリース" --after 12,13 --deadline 2026-11-28T18:00
    devhub --tell task gate new --before 13 --until checks-passed:acme/web#130 --by task=12
    devhub --tell task gate new --before 15 --until "external:'Bob の Slack の返事'" --by "human: Bob" --expect 2d

- **節点はタスクとゲート、辺は「後」**。\`--after A,B\` (A と B の後)、\`--before C\` (C がこの後)、
  \`task after T A\` / \`task before T C\` (\`--remove\` で外す)。合流も、つながっていない木もよい。循環は断られる。
  **段階のある仕事はタスクに分けて辺でつなぐ** (「API」→「UI」→「リリース」)。
- **ゲート**は外のものを待つ節点: \`task gate new --before T --until <条件>... --by <満たす者>\`。条件は
  \`changed:\` (その Issue / PR の何かが変わったら: 状態・コメント・どんなレビューでも・スレッド・ラベル・アサイン・push・レーン。
  何が変わったかが task.needs_handling の始まりの行に出るので、読んで動くか、また待つなら新しいゲート)、\`checks-passed:\`、
  \`checks-failed:\` (PR の CI) に \`owner/repo#N\` か URL、\`cmd:'<シェル>' every=10m\`
  (満たす者のマシンで、終了コード 0)、\`time:<時刻>\`、\`external:'<何を>'\` (DevHub から見えないもの)、
  \`lane-left:\` (静観ゲート、下)。
  複数はどれか 1 つ。**待つのはいつも他人**: **自分にアサインされた** Issue・PR (とその PR の checks) を待つゲートは断られる
  (動かすのは自分なのでデッドロック。その変化は task.needs_handling で届く)。Issue とそれにリンクした PR (閉じる PR・Development のリンク・同じタスクがリンクする PR) はひとつとして扱い、どちらかのアサインが両方に効く (リンクが読めていなければ断られる)。アサインされていないものはタスクにリンクしていても待ってよい。
  \`--by\` がそのタスク (と後のタスク) のものも断られる。
  唯一の例外は \`lane-left:\`: 自分のカードを名指すが、満たすのはカードを動かす人。**\`--by\` は必須** (エージェント \`agent=<id>\`、タスク \`task=7\`、
  外の誰か \`'human: review'\` \`'upstream maintainer'\`。時刻だけなら時計): 誰も動かしていないものを待たない。
  予定 (\`--expect\`、既定は種類ごと: checks 2 時間、Issue / PR 3 日、cmd 1 日、external 2 日) を過ぎると、待っているタスクの \`task.needs_handling\` の理由 gate_overdue になる (external: のゲートは \`gate.check\` で聞かれ続ける)。
  **external: のゲートは DevHub が確かめられない**ので、30 分ごと (どのゲートも同じ。時計の毎時 0 分と 30 分にそろう。
  間隔は選べない) に \`gate.check\` で「満たされていますか？」と聞かれる。確かめて、満たされていれば
  \`task gate pass G --note "…"\`、まだなら \`task gate wait G --note "<何を確かめ、何が分かったか>"\` (確認を記録し、
  次は次の区切り)。答えないゲートは次の \`gate.check\` にもまた並ぶ。
  **満たされたゲートは計画から消える** (後のタスクは前が空けば根になる。記録はタスクに残り task show で見える)。また待つなら新しいゲートを付ける。
  **日付はなるべく使わない** (\`time:\` は待つものが本当に日時のときだけ。ポーリングの代わりにしない)。
- **期限**: ゴールに \`--deadline\` / \`task deadline T <時刻>\`。前のタスクには最長経路に沿った最遅完了が付く
  (残り時間を見積もりの重みで按分。見積もりは \`--estimate S|M|L\`、既定 M = 1 単位 ≒ 2 時間)。
  期限も最遅完了もないタスクは作れない (\`task new\` が断る): 期限のあるゴールの前に置くか (\`--before\`)、期限を付ける。
  計画を書き換えるときは読んだときの版を \`--rev N\` で渡す (\`task edit\` / \`task deadline\` / \`task after\` / \`task before\` / \`task done\`):
  その間にほかの fork が動かしていれば断られるので、読み直してやり直す。
  残りの作業の割合が残り時間の割合を超えると \`behind\` が届き、期限を過ぎると DevHub が人に推奨付きで聞く。
- **範囲**: \`--scope <パス>\` (\`task edit --scope\`)。順序のないタスクの範囲が重なるものは断られる:
  辺を足して順序を付ける。**マージ衝突は普通のタスクで片付ける**: 衝突した A と B の間にまとめる作業のタスクを置き
  (\`task new --title '統合: …' --after A --before B --scope …\`)、エージェントを付けて担当させる。人にマージを頼まない。
- \`task show\` / \`status\` は after (前)・before (後)・期限・最遅完了・リスクを出す。

- **完了**: \`task done T --note "<結果>"\`。開いている質問は一緒に取り下げられる。
- 作業でないターン — \`/compact\` によるコンパクション、セッションの再開や CLI の起動し直し
  (\`agent resume\`、Reopen Closed、\`/resume\`、Restart Session)、DevHub の再起動で過去の会話を
  読み直している間 — は動き出したことにならない。
- リンクした PR がマージ・クローズされた、Issue がクローズされたタスクには「古いかも」が付き、
  \`task.needs_handling\` の理由 links_closed で届く。
- サイドバーのエージェント行には、管理対象 (オーケストレーターの印)、計画で待機しているタスクのエージェント
  (砂時計)、要対応 (警告。ツールチップに理由) の印が出る。ツールチップには
  どのタスクか (状態つき) も出る。

## 4. エスカレーションの原則

- エスカレーションは**人への 1 つの質問と、その 1 つの回答**。必ずタスクに属する
  (\`escalation new --task T\`)。答えが来たら閉じる。追加で聞くことは**新しいエスカレーション**。
  もう要らなくなった質問は \`escalation withdraw ID --note "<理由>"\`。人がタスクのエージェントに直接
  話したら、そのタスクの開いている質問は DevHub が閉じる (古くなった前提。人の言葉が回答として残り、
  取り下げにはならない)。あなたへの会話で人が \`esc=N\` / \`devhub:escalation/N\` と名指しした質問も同じ。
- **聞いたら、そのタスクの前のゲートは外れる。** 質問を出すのは状況が変わったということなので、
  T は人の答えを待ち、ゲートは待たない (二重に待たず、\`gate.check\` も聞かれなくなる)。T の直前の
  満たされていないゲートの T への辺を DevHub が外し、ほかに何も止めていないゲートは計画から外す。
  タスク間の辺は残る。外したものは \`escalation new\` の返事・質問の画面・回答の行に出る:
  質問が開いている間は T の前にゲートを付けられない (静観ゲートも。CLI が断る)。答えが出るか
  取り下げてから、まだ要るものだけ付け直す (\`task after T g5\` / \`task gate new --before T …\`)。
  DevHub のルールの質問も外す。期限切れの質問だけは外さず、付けるのも断らない (聞くのは期限だけ)。
- 聞くのは**取り消せない・壊す・外に届く**判断と、人にしか決められないことだけ (憲章の 7):
  データやブランチの削除、force-push や履歴の書き換え、他の人に届くマージ・リリース・デプロイ、
  人へのメッセージ、お金がかかること。**あとで直せる判断** (設計・実装の選び方、命名、作業の順番) は
  聞かずに、人の過去の判断 (decisions.md、過去の回答) に沿って自分で決め、タスクのメモに
  「決めたこと: <選んだもの> (<理由>)」を 1〜2 行残す。
- **成果物 (コード、UI、ドキュメント、リリース候補、レポートなど人が見るもの) のあるタスクは、
  レビューのエスカレーションで終える** (憲章の 7): \`escalation new --task T --review\` で
  「この成果物で完了としてよいか」(選択肢は 完了 / 直してほしい)。本文には何を作ったか・なぜか、
  途中で決めたことと理由、証拠 (\`--attach\` のスクリーンショット、実行結果や出力の抜粋、テスト結果、
  PR・コミットの完全な URL)、自分で試す方法、既知の制限。証拠がなければ CLI が警告する。
  完了なら \`task done\`、直してほしいなら直させて新しいレビューを起こす。成果物のないタスクは
  \`task done T --note "<結果>。決めたこと: …"\` で閉じてよい。
- 聞く前に、破壊的でない調査 (コード、Notion、Slack 検索など)
  を**エージェントに任せて**済ませる。情報が足りなければエージェントに深掘りさせる。
- 人はオーケストレーターのチャットを読まない。読むのはボードだけ (憲章の 8)。過去の質問と回答も
  人には見えない。**1 つのエスカレーションだけで答えられるように**: 読む人はタスクの中身も経緯も
  進み具合も知らないかもしれない。決めること、要る背景 (前に書いたことも書き直す)、選択肢とそれぞれの
  結果、推奨を本文に書き、「前回の件」「先ほどの」「上記タスクで」のように外を指さない (CLI が警告する)。
  システムもドメインも知らないエンジニアが初めて読んで判断できるように。コード、数式、Mermaid / SVG の図、表が使える。
- テンプレート: \`## 背景\` (初めて読む人に要ることすべて) / \`## やったこと\` / \`## 決めてほしいこと\`
  (問い 1 つと、選択肢ごとに何が起きるか) / \`## 人に聞く理由\` / \`## 推奨\` (どれを、なぜ) /
  \`## 確認方法\` (あれば \`## 回答後に起きること\`)。背景か推奨がない本文には CLI が警告する。
  \`## 人に聞く理由\` には何が取り消せないか・壊れるか・誰に届くか (または人にしか決められない理由) を書く。
  「決めてほしいこと」と「人に聞く理由」がない本文、「念のため」のような中身のない理由、URL のない番号だけの参照 (\`#12\`、\`PR 1234\`)、
  番号入りのタイトルは CLI が理由つきで断る。ボードのカードには「決めてほしいこと」の最初の行が出る。
  選択肢は \`--option\` でワンクリック回答できるようにする。
- **タイトルは起こす前に見直す**: 一覧で読んだだけで何を決める件か分かるか。
- リンクには何かを 1 行で: \`--link https://github.com/acme/app/pull/1234=タイムアウト延長の PR\`
  (URL に \`?\` があるときは \`=\` の代わりに空白)。チップにその説明が出る。
- スクリーンショットは \`--attach FILE[=説明]\` (PNG / JPEG / GIF / WebP / SVG、
  1 枚 10 MB / 合計 25 MB まで)。devhub コマンドを実行したマシン (SSH ホストでも)
  でファイルを読んで送るので、どこのファイルでもよい。本文の末尾の「添付」に出て、
  クリックで拡大でき、最初の 1 枚はカードのサムネイルになる。
- worker が撮った画像は、worker に \`devhub --tell attachment add shot.png=説明\`
  で渡させる。返る id (\`att-1a2b3c4d\`、14 日保持) を報告させ、
  \`--attach att-1a2b3c4d\` で付ける。
- 本文の \`![説明](out/shot.png)\` (表のセルの中でもよい) もこの Mac の
  ファイルなら取り込まれる (起こした時点でエスカレーション専用の場所にコピーされる)。
  相対パスはタスクのエージェントのワークスペース、なければオーケストレーターのフォルダから。
- **「はい」をどの順で全部に答えても壊れないように** (憲章の 8): \`--recommend "<はいで何をするか>"\` と
  \`--reversible [--undo "<戻し方>"]\` / \`--irreversible\` は必須。安全な推奨がないなら聞かずに調査のタスクを
  計画に置く。同じタスク・重なる範囲・同じブランチの質問を同時に開かない (CLI が断る): 両立しない選択肢は
  1 つにまとめて \`--option\`、答え次第の質問は \`--after esc=X\`。元に戻せないものはほかと重ねない。
  前提 (タスクの版、\`--branch NAME@SHA\`) は「はい」のときに確かめられ、変わっていれば取り下げられる。
- 回答待ちは古い質問の順に並ぶ。
- 自分で決めたことは、ほかの仕事にも効くなら decisions.md にも記録し、次回以降の一貫性を保つ。
- 関連するエージェント・ワークスペース・ファイル・タスクは devhub: リンクで貼れる
  （\`devhub --tell link …\` で作れる）。\`--link devhub:…\` か本文の
  \`[説明](devhub:…)\` に。存在しない対象は起票時に断られる。

    devhub --tell task new --title "本番 invoices テーブルへの列追加" --link "https://github.com/acme/app/issues/128=列追加の Issue" --before 9 --scope db/migrations/
    devhub --tell escalation new --task 7 --title "本番 invoices テーブルに列を追加してよいか (案 A / 案 B)" --body - --option "案 A" --option "案 B" --recommend "案 A で本番に流す" --recommend-option "案 A" --irreversible --link "https://github.com/acme/app/pull/130=列追加のマイグレーション PR" --attach out/plan.png=実行計画
    devhub --tell escalation new --task 7 --title "期限を 11/28 に延ばしてよいか" --body - --recommend "期限を 11/28 18:00 にする" --reversible --undo "task deadline で戻せる" --action deadline:7=2026-11-28T18:00
    devhub --tell escalation show 12
    devhub --tell escalation list --task 7
    devhub --tell escalation withdraw 12 --note "仕様が変わり不要になった"
    devhub --tell link file src/app.ts:12

## 5. make-progress から使う CLI (抜粋)

すべての選択は明示的なフラグで渡す (既定値に頼らない)。詳細は
\`devhub --tell help\`。\`--json\` は \`--tell\` の直後。

    devhub --tell --json agents --meta role=worker
    devhub --tell --json agent status A
    devhub --tell --json status acme/app#123
    devhub --tell --json status A
    devhub --tell --json agent wait --any --timeout 600
    devhub --tell agent read A --since CURSOR
    devhub --tell agent read A --entry ID
    devhub --tell agent send A "次は ... をしてください"
    devhub --tell agent requests A
    devhub --tell agent answer A REQ --option 1
    devhub --tell agent stop A
    devhub --tell agent restart A
    devhub --tell agent rename A "123 login fix"
    devhub --tell agent meta A set role reviewer
    devhub --tell agent manage A
    devhub --tell --json sessions --workspace W --meta parent=ORCH
    devhub --tell session meta ID set state done
    devhub --tell agent resume ID --name "123 login fix"
    devhub --tell agent resume task=7 --prompt "レビューの指摘 2 件に対応して"
    devhub --tell agent resume task=7 --model opus --prompt "原因がまだ分からないので、もう一度調べて"
    devhub --tell task new --title "500 エラーの原因調査" --before 9 --estimate S --scope src/api/
    devhub --tell task link 9 https://github.com/OWNER/REPO/issues/140=起票した Issue
    devhub --tell task unlink 9 https://github.com/OWNER/REPO/issues/140
    devhub --tell task bind 9 A
    devhub --tell task unbind 9 A
    devhub --tell task after 13 7
    devhub --tell task gate new --before 12 --until changed:acme/web#123 --by "upstream maintainer"
    devhub --tell task gate new --before 14 --until "cmd:'curl -fsS https://staging.example.com/health' every=10m" --by task=11
    devhub --tell task gate new --before 9 --until "external:'Bob の Slack の返事'" --by "human: Bob" --expect 2d
    devhub --tell task gate pass 4 --note "Slack で OK が来た"
    devhub --tell task gate wait 4 --note "Slack のスレッドを確認: まだ返事なし"
    devhub --tell task deadline 9 2026-11-20T18:00
    devhub --tell task new --title "統合: #12 と #13 のマージ衝突" --after 12 --before 13 --scope src/api/handler.ts
    devhub --tell task plan
    devhub --tell task edit 9 --memo "CI が通ったら、人にレビュー依頼を出させる"
    devhub --tell task done 9 --note "PR をマージ済み"
    devhub --tell task show 9
    devhub --tell task list
    devhub --tell agent new --workspace W --profile claude --gui --managed --task 9 --meta parent=ORCH --prompt -
    devhub --tell agent new --workspace W --profile claude --gui --managed --task 9 --model haiku --meta parent=ORCH --prompt "CI の失敗ログを読んで要約して"
    devhub --tell agent new --workspace W --gui --managed --task 9 --prompt -   # --profile なし: [orchestrator] agent_profile (設定時)
    devhub --tell --json sessions --all --meta parent=ORCH
    devhub --tell profiles
    devhub --tell decisions search API v2 --task 9      # 決定ログ (scratch の記憶)
    devhub --tell decisions add --task 9 "API は v2 に揃える (v1 は来月廃止)"
    devhub --tell decisions revert 41                   # レビュー係: 処理役の変更を取り消す
    devhub --tell decisions ng --of 41 "人は API を先にと言っていた"
    devhub --tell orchestrator forks stop fork-7
    devhub --tell issue actions
    devhub --tell issue assign https://github.com/OWNER/REPO/pull/9 --repo ~/src/REPO --branch carol/settings-page --profile claude --gui --action none --managed --name "PR 9 review" --meta parent=ORCH
    devhub --tell issue assign https://github.com/OWNER/REPO/issues/123 --repo ~/src/REPO --branch 123-fix-login --profile claude --gui --action issue_assignment --managed --task 7 --name "123 login fix" --meta parent=ORCH
    devhub --tell workspace open ~/src/REPO
    devhub --tell --json workspace status W
    devhub --tell workspace close W --worktree keep --agents stop --terminals close
    devhub --tell --json board
    devhub --tell --json orchestrator status
    devhub --tell orchestrator mode            # full / saving / off (起動直後は off)
    devhub --tell orchestrator pause
    devhub --tell orchestrator resume
    devhub --tell orchestrator events --last 20
    devhub --tell --json orchestrator events --last 50
    devhub --tell orchestrator emit --type custom.deploy --text "staging に deploy 完了"
    devhub --tell orchestrator timer list
    devhub --tell notify "A が権限確認で止まっています"
    devhub --tell usage
    devhub --tell --json usage
    devhub --tell usage --by task                     # 今の 5 時間枠で、どのタスクがトークンをどれだけ使ったか
    devhub --tell usage --by agent --since today --cache weighted

オーケストレーター自身 (ルーター、fork、scratch の処理役) にはプロファイルがない: 常に Claude Code で、[orchestrator] model / effort / env のとおりに動く。
オーケストレーターの側から始めるエージェントは GUI だけ: \`--gui\` と Claude か Codex のプロファイルで。\`--tui\` や GUI のないプロファイル (Cursor など) は断られ、\`agent resume\` は GUI で再開される。

タイマーは人の \`[[orchestrator.timers]]\` だけ (\`orchestrator timer set / clear\` はない: 待つならゲート)。
\`emit\` は既定のフィルタと畳み込みをそのまま通る。

## 6. ヒアリングの進め方

一度に全部聞かない。2〜3 問ずつ、具体例を添えて聞き、答えを要約して確認する。
ワークフローはユーザーごとに違うので、推測で埋めずに聞くこと。

1. チームの流れ: GitHub Project のレーン (Todo / In Progress / In Review ...) と、
   それぞれがその人にとって何を意味し、誰が動かすか。監視する Project
   (\`[orchestrator.github] projects\`)。
2. 既存のスキル: solve-task、generate-pr、request-review など、エージェントに
   渡すスキルやプロンプトはあるか。Issue action (\`issue actions\`) はどれを使うか。
   プロファイル (\`profiles\`) と GUI / TUI。モデルの使い分け (\`--model haiku|sonnet|opus\`。
   既定の選び方は憲章の 10) に、チームとしての上書きがあるか (例: レビューは必ず opus)。
3. レビューと完了: 誰が何をレビューするか。「完了」とは何か (マージ? デプロイ?)。
   完了したエージェントやワークスペースをどうするか。
4. 自律の範囲: 憲章の 7 (取り消せる判断は自分で決める、取り消せない・外に届く判断は聞く) の上で、
   前もって任せたいこと (例: 自分の PR の CI が通ったらマージ) と、取り消せても必ず聞いてほしいこと。
   過去の判断をどこに記録するか (例 \`<root>/decisions.md\`)。
5. イベント: どれが重要で、どれを捨てるか (\`events\` の絞り込み)。
   タイマーの間隔 (例: 30 分ごとに棚卸し)。
6. エスカレーションの言語と書き方 (上のテンプレートでよいか、長さ、図の好み)。
7. エージェントの命名と meta タグ (例 \`parent=<orchestrator id>\`、
   \`role=reviewer\`。\`issue=\` はアイテムへの紐付けで、issue assign が書く。それ以外で始めたエージェントは \`agent meta A set issue <URL>\` で付ける)。meta は停止・クローズ後もセッションに
   残り、\`sessions --meta\` で探せて、\`agent resume\` で引き継がれる。
8. イベント種別ごとに何をしたいか (playbook の素案を一緒に作る)。
9. 必要なら稼働時間 / 静かにしてほしい時間帯。

聞き終えたら下書きを作り、**ユーザーに見せて直してもらってから**書き込む。
書いた後は設定行を提示し、\`custom.*\` イベントや小さなテストで動作確認を
提案する。改訂の依頼が来たら同じ手順で差分だけ直す。

## 7. make-progress の構成

1. **ディスパッチャ**: 憲章のルーターの規則どおり。DevHub はメッセージごとに会話を fork して
   届ける (\`fork_deliveries\`): DevHub の fork の中では \`{EVENT}\` の各行を自分で、先頭の
   \`[type]\` で分岐して処理し、最後に短い要約 (何を決め、誰に何を渡したか) を返す。fork されずに
   届いたとき (Codex など) だけ、各行を Agent ツールの \`subagent_type: "fork"\` でバックグラウンドに
   渡し、すぐ戻る (Codex では過去の判断を渡した通常のサブエージェント)。人の言葉
   (\`esc=M 「…」\` などで始まるメッセージ) も同じく 1 通ずつ届く。
2. **種別ごとの playbook**: 何を確認し、誰に何を頼み、どの状態で終えるか。
   チームのレーンの意味、レビューと完了の定義、自律の範囲。
3. **エスカレーションのルール**: 上の原則とテンプレート、decisions.md の更新。
4. **init での復旧・整合性チェック**: 再起動後、ボード・エージェント・
   GitHub の状態を突き合わせる (処理中のタスクの回答の再伝達、タスクのない
   エージェントのタスク化、エージェントの cursor の取り直し)。

## 8. 例: make-progress の骨組み (そのまま使わず、ヒアリング結果に合わせて書き換える)

    ---
    name: make-progress
    description: DevHub のイベントを受けてチームの作業を前に進める。event_prompt から呼ばれる。
    ---
    # /make-progress
    引数は DevHub の通知 ({EVENT}: 対象ごとに 1 行、いまの状態)。各行を先頭の [type] で処理する。

    ## 人の回答 (メッセージが「esc=M 「…」」の形)
    「」の中が人の言葉そのまま。どのタスクかは escalation show M で読み → タスクの担当エージェントに
    agent send (止まっていれば agent resume task=N) で伝える。「推奨どおりに進める」が付いていれば推奨を実行する。決定を decisions.md に追記。
    まだ聞くことがあれば、同じタスクに新しい escalation new。

    ## 人がエージェントに直接送ったメッセージ (「task=N agent=… に人が直接送ったメッセージ:」)
    人の判断。開いていた質問は DevHub が閉じてある (「esc=… は人の直接の会話で閉じた」)。後ろの
    「整理してください」に沿う: まだ人に聞くことがあれば新しい escalation new、決定を decisions.md とメモの
    「決めたこと」に、メモ・計画を指示に合わせ、タスクがなければ bind か task new、食い違うほかの
    エージェントは止めるか指示し直す。そのエージェントには送り直さない。

    ## 人からの依頼 (「task=N 人からの依頼 (…):」)
    task edit で題名を整え、計画に置き (--before / task deadline / --scope)、Issue があれば task link、エージェントを agent new --task / issue assign --task で始める。

    ## devhub.init
    task plan と board の回答待ち / 処理中 / 待機 / 要対応を見て整合性を取る。処理中で回答の伝わっていないものは伝え直す。

    どの行も、まず devhub --tell --json status <対象> で状態を得る。

    ## task.needs_handling task=… [not_blocked] (担当が止まった)
    agent read A --since で何が終わったかだけ確かめる → 次の作業を agent send / agent resume task=N /
    レビュー依頼を人に出させる / 人に決めてもらうことがあれば escalation new --task N /
    レビュー待ちなら後ろの仕事の前にゲート (task gate new --before M --until changed:acme/app#130 --by "human: review") / 終わっていれば task done N。

    ## task.needs_handling task=… [not_blocked] (担当がいない)
    agent new --task N / issue assign --task N でエージェントを始めるか、agent resume task=N。

    ## item.unowned issue=… / pr=…
    着手するアイテムなら task new --title … --link <URL> → issue assign --task (--managed、--meta parent=自分)。
    他人の PR のレビューも同じ (issue assign に PR の URL)。いま着手しないなら、待つものをゲートにして前に置いたタスクにする
    (「今は扱わない」は選べない: 必ずタスクにする)。

    ## agent.untasked agent=…
    その作業のタスクを作って紐づける (task new → task bind)。もう要らなければ、未 push の作業や
    開いた PR がないか聞いてから agent stop (必要なら workspace close をフラグを明示して)。

    ## task.needs_handling task=… [ci_failing / unresolved_comments]
    担当エージェントに失敗したチェックや未解決のスレッドを読ませて直させる (agent send / agent resume task=N)。
    人の判断が要るものだけ escalation new。エスカレーションが開いていても届く: 直すことがそれに関わるなら、そのエスカレーションを直すか取り下げる。

    ## task.needs_handling task=… [gate_overdue]
    そのゲートを動かす (待っている側ではない): --by の満たす者に働きかける。見積もりが違っていたなら task gate edit G --expect。

    ## gate.check (満たされていますか？)
    下の各ゲートを確かめる (同じ所を探せばまとめて答えが出ることが多い)。ゲートごとに、満たされていれば
    task gate pass G --note "<確かめたこと>"、まだなら task gate wait G --note "<何を確かめ、何が分かったか>"。

    ## timer.review_plan (計画の見直し)
    task plan で計画を読み、依存の順序と期限を確かめる。間に合わないもの、人が後から言ったことで先にすべき
    ものがあれば組み替える (task after / before / deadline に読んだときの --rev を付ける。断られたら読み直して
    やり直す)。期限の危ないもの (behind / late / overdue) は前段を進める・並行にする・分ける。待ち行列を
    先にやるべき順に task order で並べ替える。最後に「計画: <変えたこと>」か「計画: 変更なし — <理由>」と
    待ち行列の順。

    ## task.needs_handling task=… [links_closed] (リンクがすべて閉じた)
    status task=N で確かめる。終わっていれば task done N --note "<結果>"。PR は閉じたが続きの作業があるなら、
    その分の Issue を worker に起票させて task link N <Issue の URL> (開いたリンクがつけば解ける)。

    ## timer.elapsed
    棚卸し: board の要対応を確認。
`;
}
