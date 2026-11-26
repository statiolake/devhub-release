/**
 * `/devhub`: the skill DevHub gives the Agents it starts, so that an Agent can
 * be asked to drive DevHub itself — open a workspace, start another Agent,
 * hand an Issue on, watch the others and answer their questions — through
 * `devhub --tell`.
 *
 * Nothing of the person's is touched: no `~/.claude`, no `~/.codex`. DevHub
 * writes the skill into its own user-data directory on every start, beside a
 * `devhub` launcher that names this DevHub's socket, and points the Agents it
 * launches at it:
 *
 * - Claude (terminal and GUI): `--add-dir=<root>`. Claude Code loads
 *   `<dir>/.claude/skills/*` from every added directory as ordinary,
 *   un-namespaced skills — so the person types `/devhub`, not the
 *   `/devhub:devhub` a `--plugin-dir` plugin would be. (Checked against
 *   Claude Code 2.1: the `skills` list `system/init` reports includes
 *   `devhub` with `--add-dir=<root>` and not without.) The `=` form matters:
 *   `--add-dir` takes several directories, and a bare one would swallow the
 *   arguments after it.
 * - Codex (GUI): the thread's `developerInstructions` say that `/devhub` and
 *   `$devhub` mean "read and follow this SKILL.md". Codex has no flag that
 *   adds a skills directory, and its own skill roots are the person's.
 *
 * GUI Agents are also told to write the files they mention as Markdown links
 * to the local path, and that ```mermaid and ```svg blocks are drawn
 * (`GUI_AGENT_INSTRUCTIONS`, `conversation/linkInstructions.ts`):
 * Claude by `--append-system-prompt` (`conversation/claude/argv.ts`), Codex in
 * the same `developerInstructions` (`codexGuiInstructions`). Terminal Agents
 * are not: their screen draws no Markdown.
 *
 * Agents on another machine (an SSH host) get the same text, written there
 * under `~/.devhub/terminal/skill-<tag>/` by `RemoteShellRuntime.terminalLauncher`
 * beside the `devhub` shim DevHub installs on that machine, whose full path
 * it names. That shim reaches this DevHub over the control socket
 * reverse-forwarded onto the host (`ssh -O forward -R`), and says which
 * machine it is on, so paths it sends are read there (`docs/remote-ssh.md`).
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentProfile } from "../../model/domain.js";
import { CONFIG_SKILL_NAME, configSkillText } from "./configSkill.js";
import { GUI_AGENT_INSTRUCTIONS } from "./conversation/linkInstructions.js";

export interface DevhubSkill {
	/** The directory handed to Claude's `--add-dir`. */
	readonly root: string;
	/** The SKILL.md itself, for Codex's instructions. */
	readonly skillFile: string;
	/**
	 * `/devhub-config`'s SKILL.md (`configSkill.ts`), in the same root. This
	 * Mac's only: an SSH host's skill root has `/devhub` alone, since the
	 * settings are this Mac's (`devhub --tell skill --config` prints it there).
	 */
	readonly configSkillFile?: string;
	/** The launcher the skill tells the Agent to run. */
	readonly cli: string;
}

export function devhubSkillPaths(userDataPath: string): Required<DevhubSkill> {
	const root = join(userDataPath, "devhub", "agent-skill");
	return {
		root,
		skillFile: join(root, ".claude", "skills", "devhub", "SKILL.md"),
		configSkillFile: join(
			root,
			".claude",
			"skills",
			CONFIG_SKILL_NAME,
			"SKILL.md",
		),
		cli: join(root, "bin", "devhub"),
	};
}

/** Write the skill and its launcher. Called on every start: the paths in them move with the app. */
export function writeDevhubSkill(
	skill: Required<DevhubSkill>,
	launcher: string,
): void {
	mkdirSync(join(skill.root, ".claude", "skills", "devhub"), {
		recursive: true,
		mode: 0o700,
	});
	mkdirSync(join(skill.root, "bin"), { recursive: true, mode: 0o700 });
	writeFileSync(skill.cli, launcher, { mode: 0o700 });
	writeFileSync(skill.skillFile, devhubSkillText(skill.cli), { mode: 0o600 });
	mkdirSync(dirname(skill.configSkillFile), { recursive: true, mode: 0o700 });
	writeFileSync(skill.configSkillFile, configSkillText(skill.cli), {
		mode: 0o600,
	});
}

/** `devhub --tell skill --config`: the `/devhub-config` SKILL.md, as written. */
export function configSkillAnswer(userDataPath: string): {
	readonly text: string;
	readonly cli: string;
	readonly skillFile: string;
} {
	const skill = devhubSkillPaths(userDataPath);
	return {
		text: configSkillText(skill.cli),
		cli: skill.cli,
		skillFile: skill.configSkillFile,
	};
}

/**
 * `devhub --tell skill`: the SKILL.md `writeDevhubSkill` writes under
 * `userDataPath`, and the launcher it names — for an agent DevHub did not
 * start, which has no skill directory handed to it.
 */
export function devhubSkillAnswer(userDataPath: string): {
	readonly text: string;
	readonly cli: string;
} {
	const skill = devhubSkillPaths(userDataPath);
	return { text: devhubSkillText(skill.cli), cli: skill.cli };
}

/**
 * The profile an Agent on this machine is launched with: the person's own
 * arguments, then the one that makes `/devhub` a skill. Codex is told in its
 * thread instead (`codexDevhubInstructions`), so its argv is left alone.
 */
export function withDevhubSkill<T extends Pick<AgentProfile, "kind" | "args">>(
	profile: T,
	skill: DevhubSkill | undefined,
): T {
	if (skill === undefined || profile.kind !== "claude") return profile;
	const flag = `--add-dir=${skill.root}`;
	if (profile.args.includes(flag)) return profile;
	return { ...profile, args: [...profile.args, flag] };
}

export function codexDevhubInstructions(skill: DevhubSkill): string {
	return [
		"DevHub skill: when the user's message starts with /devhub or $devhub, or asks you to drive DevHub",
		"(open a workspace, start or hand work to another agent, check on or answer other agents),",
		'or asks you to prepare, open, use or close your terminal ("open a terminal", "the terminal on the right", "右のターミナル"),',
		`read ${skill.skillFile} and follow it. It explains the \`${skill.cli} --tell\` command.`,
		...(skill.configSkillFile === undefined
			? []
			: [
					`DevHub config skill: when the user's message starts with /devhub-config or $devhub-config, or asks to change, explain or check a DevHub setting (settings.toml),`,
					`read ${skill.configSkillFile} and follow it.`,
				]),
	].join(" ");
}

/**
 * Everything a Codex GUI Agent's thread is told: the `/devhub` skill's
 * pointer once the skill is written on the Agent's machine, any further
 * skill's pointer this Agent alone has (the orchestrator's,
 * `orchestrator/orchestratorSkill.ts`), and always how to link files.
 */
export function codexGuiInstructions(
	skill: DevhubSkill | undefined,
	more: readonly string[] = [],
): string {
	return [
		...(skill === undefined ? [] : [codexDevhubInstructions(skill)]),
		...more,
		GUI_AGENT_INSTRUCTIONS,
	].join("\n\n");
}

export function devhubSkillText(cli: string): string {
	return `---
name: devhub
description: Drive DevHub, the app this agent runs in - open workspaces, start agents, hand GitHub Issues to new agents with a good branch name, monitor, message, answer, stop, restart and resume other agents (orchestrate several from one session), and open your own terminal (on the right of your pane) and drive it with tmux. Use when the user says /devhub, explicitly asks for another agent or workspace in DevHub, or asks to prepare / open / use a terminal ("open a terminal", "the terminal on the right", "右のターミナル"). Not for subagents: "use a subagent" / "サブエージェント" / parallel helpers mean your own CLI's subagents, not DevHub agents.
---

# /devhub - drive DevHub from here

You are running inside DevHub. This command talks to the running DevHub app:

    "${cli}"

It is called \`devhub\` below; always run it by that full path, in double
quotes (the path may contain spaces), e.g. \`"${cli}" --tell agents\`. Everything it
does is something the master could do in DevHub's window; you are doing it for
them.

**If DevHub did not start you** (Claude Desktop, another tool running shell
commands - you read this through \`devhub --tell skill\`): everything below
works the same, with three differences. Name yourself with \`--as NAME\` right
after \`--tell\` (\`devhub --tell --as claude-desktop agents\`): it is who
answered a question, and what you have read for \`agent wait --any\`; without
it every outside caller is one reader, "external". You have no workspace of
your own, so pass \`--workspace\` wherever it is taken. And you have no
terminal: the \`terminal\` commands are an agent's own and are refused.

**When asked via /devhub, delegate - do not do the work yourself.** "/devhub
handle this Issue" means: start another agent on it and report back. Do not
start editing the Issue's code in your own session.

**A subagent is not a DevHub agent.** When the master asks you to use a
subagent, sub-agents, a helper or parallel workers ("サブエージェントで",
"use a subagent", "in parallel"), use your own CLI's subagent mechanism (in
Claude Code the Agent / Task tool; in Codex its own sub-agents) and keep the
work in this session. Start a DevHub agent with \`devhub --tell agent new\`
only when the master says /devhub or explicitly asks for another agent,
pane or workspace in DevHub (a new agent they will see and talk to), or to
hand an Issue on.

Add \`--json\` right after \`--tell\` for machine-readable output (recommended
when you parse results): \`devhub --tell --json agents\`.
Full reference: \`devhub --tell help\`.

**Pass every choice explicitly.** Commands that start something have no
defaults: \`agent new\` needs \`--workspace\`, \`--profile\`, \`--gui\` or
\`--tui\` and \`--managed\` or \`--unmanaged\`; \`issue assign\` needs
\`--branch\` or \`--root\`, \`--profile\`, \`--gui\` or
\`--tui\`, \`--action\` and \`--managed\` or \`--unmanaged\`
(\`--managed\`: the leader manages the agent; anyone else starting one
for the master passes \`--unmanaged\`). Run \`profiles\`
and \`issue actions\` first to see the values (and \`workspaces\` for W). A
call missing one does nothing and says which flags, and their values. No \`--tell\` command opens a picker in the window
or takes the master's screen: what you start appears in the Sidebar,
unselected, and only \`focus\` (when the master asked to be shown something)
goes there.

## Look around

    devhub --tell workspaces                # id, name, folder, branch, worktree, Issue, PR, unresolved conversations, CI, agents
    devhub --tell --json workspace status W # one workspace: Issue (lanes), PR (draft, review decision), unresolved conversations, CI counts, fetchedAt (null: unknown)
    devhub --tell agents [--workspace W]    # id, name, kind, status, unread, open requests, meta
    devhub --tell profiles                  # agent profiles: id, kind, --gui/--tui, available
    devhub --tell issue actions             # Issue actions: id, label, wording (and none)

W is a workspace id, its folder path, its name, or \`scratch\`. Folder paths
are paths on the machine you run on (on an SSH host, the host's). Agents are
named by id (a unique prefix of 4+ characters works) or by their name.
Status is one of working, background, waiting (needs somebody), idle, error.

## Open a workspace and start an agent there

    devhub --tell workspace open ~/src/app
    devhub --tell agent new --workspace ~/src/app --profile claude --gui --unmanaged --name "API fix" --prompt "Fix the failing test in api/"

\`workspace open\` answers the workspace id. Profiles are the master's
configured agent profiles (\`profiles\`); use GUI (\`--gui\`) for agents you
will read and answer, as only a GUI agent's transcript can be read.
\`--prompt\` is typed into the new agent once it is ready (without it the
agent waits idle). For long prompts use \`--prompt -\` and pipe the text in
on stdin. \`agent rename A NAME\` (\`agent rename A --clear\` drops it)
names an agent, yourself included.

## Hand a GitHub Issue (or PR) to a new agent

    devhub --tell issue actions
    devhub --tell issue assign https://github.com/OWNER/REPO/issues/123 --branch 123-fix-login-timeout --profile claude --gui --action issue_assignment --unmanaged --name "123 login fix"

- Read the Issue first (title/body, e.g. with \`gh issue view\`) and choose a
  short descriptive branch name: \`<number>-<a-few-words>\`, lowercase, words
  joined by \`-\`, e.g. \`123-fix-login-timeout\`. Keep the Issue number first;
  DevHub links a workspace to its Issue by it. For a pull request pass its own
  branch (\`gh pr view N --json headRefName\`). Either way the new agent is
  linked to the item (meta \`issue=<its URL>\`, written by DevHub): an Issue
  and a pull request are the same kind of item to the leader. An agent
  started another way is linked with \`agent meta A set issue <URL>\`.
- The code repository is the Issue's own unless \`--repo
  https://github.com/OWNER/NAME\` names another (a tracker's Issue whose
  code is elsewhere; a task's Workspace supplies it for \`--task\`). DevHub
  finds its clone: the one already open as a Workspace (this machine or an
  SSH host alike), else, with none open, the one on this machine, else one
  on an SSH host. When there are several, or none, the call is refused
  with each clone and the Workspace open on it: pick one with
  \`--workspace W\` (any machine; it must be in that repository), opening it
  first with \`workspace open <path>\` if no Workspace is. \`--branch\` makes (or opens) a worktree of the branch;
  \`--root\` works in the clone itself instead (with \`--branch\`: switched
  to it; alone: as it is).
- \`--action\` is one of \`issue actions\` (or \`none\`: the agent is told
  nothing); its wording is sent as the new agent's first message.
- \`--prompt "..."\` adds your own instructions for the new agent (scope,
  constraints, what the master said). \`--editor-only\` (with \`--branch\`/\`--root\`,
  \`--repo\` and \`--workspace\` only) opens the editor without an agent.
- \`--name "..."\` names the new agent from the start, as \`agent new
  --name\` (left out: DevHub's own label).
- With \`--branch\`, \`origin\` is fetched once, first. If that fetch fails
  the call stops with git's reason; add \`--offline\` only when the master
  agreed to work from the copy on this machine.

Then tell the master which agent took it (id, workspace, branch).

## Work with no Issue yet (e.g. investigating logs to write one)

    devhub --tell workspace open ~/src/REPO --worktree investigate-api-500s
    devhub --tell task new --title "API 500 エラーの調査" --scope src/api/     # prints its id, 12 here
    devhub --tell agent new --workspace ~/src/REPO_investigate-api-500s --profile claude --gui --managed --task 12 --name "API 500s" --prompt "..."

- \`--worktree\` makes the branch (from origin's default) and its worktree,
  \`<repo>_<branch>\`, when they are not there yet. Name it for the work,
  with no Issue number in it: \`investigate-<a-few-words>\`.
- From the leader's side (a managed agent), one way per task: a task
  that links an Issue is started with \`issue assign <url> --task T --repo
  <the code repository's GitHub URL> --branch feature/<n>-<words>\`
  (an Issue in a tracker repository still gets its worktree in the code
  repository, as \`feature/<n>-<tracker>-<words>\`)
  (\`agent new --task T\` is refused for it); a task with none with
  \`agent new --task T\`, and a clone's main checkout as \`--workspace\` is
  replaced by a worktree \`task-<T>-<title>\` of its own.
- A worker DevHub started for a task has \`DEVHUB_CONTEXT=role=worker task=T
  [item=<Issue URL>]\`. \`--task\` (and \`escalation new --agent\`, the
  Issue of \`issue assign\`) default from it, and a worker acts on its own
  task only: another task's edits, the plan order, escalation edit /
  withdraw and the leader's controls are refused.
- A task with no link is work with no Issue yet. Once the Issue is filed
  (\`gh issue create\`), link it: \`task link 12 https://github.com/OWNER/REPO/issues/N\`.
  The branch keeps its name; rename it yourself (\`git branch -m\`) before
  you push, if the team names branches by Issue.

## Monitor other agents

    devhub --tell agent wait A --until any --timeout 300   # returns when A is idle or waiting
    devhub --tell agent read A --last 20                   # transcript tail (GUI agents)
    devhub --tell agent read A --since CURSOR              # only what is new since the last read
    devhub --tell agent read A --entry ID                  # one clipped entry in full (--full: all of them)

\`agent read\` prints a cursor on its last line (\`cursor ...\`; \`cursor\` in
JSON); pass it to \`--since\` next time. \`agent wait\` is the way to wait: do
not poll in a tight loop.

## Talk to them

    devhub --tell agent send A "Please also add a test for the empty case."
    devhub --tell agent interrupt A

A message to a busy agent is held and delivered when its turn ends, just like
the master's composer does. Terminal agents get it typed in once they are
idle; reading, interrupting and answering need a GUI agent.

## Answer their questions

    devhub --tell agent requests A
    devhub --tell agent answer A REQUEST_ID --option 2
    devhub --tell agent answer A REQUEST_ID --text "Use PostgreSQL"
    devhub --tell agent answer A REQUEST_ID --q 1 --option 2 --q 2 --option 1 --option 3 --q 3 --text "Use PostgreSQL"

One request can carry several questions (Claude asks up to four at once):
\`agent requests\` lists each as \`--q N\` with its options numbered within it
and whether it takes several (\`multiSelect\`) or words of its own
(\`--text\`). Answer them all in one call, \`--q\` then that question's
\`--option\`s and/or \`--text\`; a question left out is refused and nothing
is sent.

Only questions (AskUserQuestion-style) can be answered here. Permission
prompts (may a tool run) are listed as "answer in DevHub": they are the
person's decision - tell the master, never try to get around it. When unsure
what the master would want, ask the master instead of answering. Your answer
is recorded in that agent's transcript as answered via devhub CLI by you
(except the leader's, which reads as the master's own).

## Orchestrating other agents

When the master asks you to run or coordinate several DevHub agents, loop:

    devhub --tell --json agents                    # or: agent status A (one agent in detail)
    devhub --tell --json agent wait --any [A B ...] [--workspace W] --timeout 600
    devhub --tell --json agent read A --since SINCE # the wait's since (null: --last 20)
    devhub --tell agent answer A REQ --option 1     # questions only
    devhub --tell agent send A "next step ..."
    # ... and wait --any again

\`wait --any\` returns as soon as one of them (default: every GUI agent but
you) has something you have not read: its turn is over with new output, or a
request you have not seen. It names which, why, and the \`--since\` to read
from. What you have not read stays reported until you \`agent read\` it (a
request: until you read or list it with \`agent requests\`), so nothing that
happens between two calls is missed - always read before waiting again.
\`agent wait --all ...\` waits until every one is idle (or waiting).

- **Permission prompts are the master's.** When a wait reports one ("answer
  in DevHub"), tell the master - \`devhub --tell notify "A needs your
  permission: ..."\` - and go on with the others. Never try to approve it.
- \`agent stop A\` stops an agent that is done or going wrong;
  \`agent restart A\` starts its CLI again on the same session (stuck, or
  after a configuration change). Either one stops a running turn; you cannot
  stop or restart yourself. Prefer \`agent interrupt A\` to stop just a turn.
- Close a workspace (as the window's Close Workspace; never your own):

      devhub --tell workspace close W --worktree keep --agents stop --terminals close --discard-unsaved

  Each flag answers one question the window would ask and is required when
  it applies (\`--worktree remove\` deletes a worktree's folder). Run it
  without them first: it closes nothing and lists the open questions; ask
  the master before stopping their agents or discarding unsaved work.
- \`sessions [--workspace W] [--meta K=V]...\` lists earlier sessions (with the
  meta their stopped agents had); \`agent resume ID [--name N]\` goes on with one
  in a new GUI agent, its name and meta given back; \`session meta ID [set K V
  | unset K]\` tags a stopped one. \`sessions --folder PATH\` / \`--all\` look beyond
  your workspace; \`agent resume\` opens a closed folder unfocused.
- The leader keeps its work as tasks (\`task list\`, \`task show T\`),
  each with one short memo: what it means to do next. A prompt that resumes
  or starts you on a task ends with its memo; \`status task=T\` shows it too.
  The memo is not yours to edit; say where you stopped in your own reply.
- **Tag the agents you start**: \`--meta parent=YOUR_ID --meta role=reviewer\`
  on \`agent new\` and \`issue assign\`, then find them again with
  \`agents --meta parent=YOUR_ID\`. \`agent meta A [set KEY VALUE | unset
  KEY]\` reads or changes an agent's pairs; they show in its row's tooltip.
  Your own id is in \`DEVHUB_ORIGIN\` (its last field).

## The Orchestrator row: tasks, and questions for the master

If you are the leader (the agent on DevHub's Orchestrator row), every
piece of work is a task (\`task new\`, bind its agents, \`task done\` reports it
complete; the master's 完了 closes it), and the master reads a board of tasks. Decide everything that can
be undone yourself, as the master would (their earlier answers and
corrections: \`decisions search … --kind person.correction\`), act first and
record it. Escalate only an irreversible question (\`--irreversible\`) or a
completion review (\`--review\`) — the CLI refuses anything else — one per
question, and wait for the answer; they answer in DevHub. DevHub's task leader
or leader answers the rest for them (\`escalation answer\`): DevHub's
rule-based questions once resolved, and a review sent back 直してほしい when
the master's reason for another applies; never an irreversible one,
accepting a review as complete, or a DevHub bug report:

    devhub --tell task new --title T [--link URL=WHAT ...]             # one piece of work; prints its id
    devhub --tell escalation new --task 12 --title T --body - [--link URL=WHAT] [--attach FILE=CAPTION] [--option TEXT]  # one question; body on stdin
    devhub --tell escalation show 12                # the question, and the master's answer
    devhub --tell escalation answer 12 --yes --reason "WHY (decision 41)"  # a task leader, for the master (or --option TEXT)
    devhub --tell escalation withdraw 12 [--note TEXT] # the question no longer stands
    devhub --tell --json board                      # 回答待ち, 処理中, 待機, and what needs action

The master reads escalations, not your chat, and each one cold: its body needs \`## 決めてほしいこと\` (the decision) and \`## マスターに聞く理由\` (why you hold it: what cannot be undone, destroys or reaches others, or why it is the master's own; 「念のため」 is refused), every PR/Issue its full URL, and a title that says the decision in words (the command refuses otherwise). Each one is answered alone — the master may not know the task, its history or past questions — so restate the background, give the options with what each leads to and your recommendation, and never point at 前回 / 先ほど / 上記タスク / 前回差し戻された件 (the command refuses it). A follow-up question is a new escalation on the same task. One escalation per task: while one is open on it, a second is refused — combine both questions into one (an \`--option\` each, or one joint decision) and raise it with \`--replaces <N>\`, which withdraws esc=N as merged into it in the same step. What can be corrected later (a design, a name, the order of work) is not asked: decide it, note it in the task's memo, and show the result: work with a deliverable ends in a review (\`escalation new --review\`, 「この成果物で完了としてよいか」, 完了 / 直してほしい) with its evidence — screenshots, real output, test results, full PR/commit URLs, how to try it, known limits.
The body is Markdown drawn like a chat answer (code, math, mermaid, svg).
Related agents, workspaces, files and tasks can be pasted as devhub: links, in \`--link\` or as \`[text](devhub:...)\` here or in chat (\`devhub --tell link agent A | workspace W | file PATH[:L] | task T\` prints one).
\`agent wait --any\` also wakes you on an answer you have not shown. DevHub also sends you each such event as a message (\`[event: ...]\`).
**If you are a worker, you are a member (メンバー) of a team** (マスター=人: the person using DevHub; リーダー: the Orchestrator row's session; タスクリーダー: the session leading your task; メンバー: you). Each message DevHub delivers to you starts with who speaks — \`マスターより: \`, \`リーダーより: \`, \`タスクリーダーより: \`, or \`システム通知: \` for DevHub's own rule-based notices. The master's word wins over everyone else's. Call everyone by these names in what you write (escalations, reports, messages).
**If you are a worker, you write your own escalations** — whatever you want the master to decide, a completion check included — with \`escalation new\` (your task and id are the defaults). It is read cold, by someone who knows nothing of your work: it may come back to you with a reason (\`escalation new\` again, as a new self-contained one: never write 「前回差し戻された」 or 「再提出」), be answered at once (what can be undone, or follows from earlier answers), or wait for a decision (an irreversible one, or a deliverable to accept). Whatever answer comes back is the decision: act on it. So write it to be judged cold: \`## 背景\`, \`## やったこと\`, \`## 決めてほしいこと\` (options (a) (b) (c), each with what it leads to), \`## マスターに聞く理由\`, \`## 推奨\`, \`## 確認方法\`, with evidence — what you ran and its output, screenshots (\`attachment add\` then \`--attach\`), the PR's full URL — and one \`--option\` for each choice in the body, each naming its letter, so the recommended one is a button. The command refuses a body that points outside itself (前回, 先ほど, 上記のタスク…), has no required section, or whose lettered choices do not match \`--option\`.
**If you are a worker on a task with a deliverable (a solver), report done to DevHub, not only in your reply.** When your work is ready for review, say so with \`devhub --tell review done --note -\` (on stdin: what you changed, where — branch, worktree, PR URL — and how you checked it). DevHub then starts a reviewer member on your task, or asks the same one again. Its verdict comes back to you as 「タスクリーダーより: レビューで差し戻し …」 (fix the findings, then \`review done\` again) or 「タスクリーダーより: レビュー OK …」 (only then raise the completion report, \`escalation new --review\`: it is refused before a reviewer's OK). After 3 NG rounds in a row DevHub stops the loop and asks the master; wait for the answer.
**If you are a reviewer (started with \`--purpose review_light\` or \`review_deep\`)**, read the brief DevHub gave you, check the work where it says (do not change it yourself: the solver fixes), and give your verdict in the one form DevHub reads — a chat reply is not delivered:

    devhub --tell review verdict ok                       # the round passes
    devhub --tell review verdict ng --findings -          # sent back; findings on stdin: what is wrong, where, what makes it OK

See docs/orchestrator.md in DevHub for a recommended escalation template.

## Handing screenshots over

When you are a worker and a screenshot (or another picture) shows what the master should check, hand it over: \`devhub --tell attachment add shot.png=what it shows\` prints an id (\`att-1a2b3c4d\`, kept 14 days). Put the id in your report, or attach it to your escalation with \`--attach att-1a2b3c4d\`. It works from an SSH host too: the command reads the file where it runs.

## Your terminal

Your workspace has one terminal: the tmux session its editor runs in, on your
workspace's machine, in its folder. DevHub draws it in the right area beside
your pane, on that area's ターミナル tab, when the master shows the area (the
title bar's button, Cmd+Q V; Cmd+Q Cmd+J goes into it and back). It is the
same terminal for every agent of the workspace, and the master's too — a file
you open with \`devhub <file>\` opens in its editor, beside you.
**"The terminal on the right", "右のターミナル", "the terminal", "your
terminal", "隣の" all mean this one.**

When the master asks you to "prepare a terminal" / "open a terminal" (to run a
server, tests, a REPL...), use it rather than running a long-lived process in
your own shell:

    devhub --tell --json terminal open [--focus]   # show it beside you
    devhub --tell --json terminal status           # the same answer, without showing it

It does not take the master's keyboard unless you pass \`--focus\`. The answer
(\`terminal\` in JSON) says whether it \`exists\`, is \`open\` / \`visible\` /
\`focused\`, and gives the handle:

    "tmux": { "tmux": "/path/to/tmux", "socket": "/private/tmp/tmux-501/devhub",
              "session": "ws-<id>", "target": "%7", "fullTarget": "ws-<id>:0.0",
              "prefix": ["/path/to/tmux", "-S", "/private/tmp/tmux-501/devhub"] },
    "panes": [ { "target": "%7", "where": "whole", "left": 0, "top": 0,
                 "width": 160, "height": 48, "command": "zsh", "active": true, ... } ]

\`target\` is the active pane (the one the master sees typed into). It is
shared: run a long job in a window of your own (\`new-window\`) rather than in
a pane the master is using, and never type into the editor's \`devhub-nvim\`
window.

Drive it with plain tmux, always through the handle's own \`prefix\` (that
tmux and \`-S\` socket — not your default tmux) and \`-t <target>\`:

    T="/path/to/tmux"; S="/private/tmp/tmux-501/devhub"; P="%7"
    "$T" -S "$S" send-keys -t "$P" -l -- 'npm test'   # the text, literally
    "$T" -S "$S" send-keys -t "$P" Enter              # then Return, separately
    "$T" -S "$S" capture-pane -p -J -t "$P" -S -200   # read the last ~200 lines

- Always \`send-keys -l\` for text (without \`-l\`, words like \`Enter\` or \`C-c\`
  are keys), and send \`Enter\` as its own call. \`C-c\` without \`-l\` interrupts.
- Then wait and read: poll \`capture-pane\` every few seconds (\`sleep 2\`
  between reads), stop when the prompt is back or the output you need is
  there, and give up after a sensible timeout. Do not spam keys or poll in a
  tight loop; never type into a pane that is waiting for a password.
- Do not kill the session or send \`exit\`: it is the workspace's.
  \`devhub --tell terminal close\` hides the right area; the terminal runs on.

**When the master split it.** The master may have split it (or opened windows)
with tmux's own keys, and then say "the bottom-right pane", "右下のペーン", "the
left one", "上の". Do not guess and do not type into the active pane by
default: list the panes and pick by position. \`terminal status\` lists them
in \`panes\`, each with \`where\` (\`top-left\`, \`top-right\`,
\`bottom-right\`, \`left\`, \`bottom\`, \`middle\`, \`whole\`...), its cells
(\`left\`, \`top\`, \`width\`, \`height\`), \`windowIndex\`, \`active\` and
\`command\`; \`terminal panes\` gives what runs in front of each (\`argv\`, e.g.
\`ssh prod\`). The same straight from tmux:

    "$T" -S "$S" list-panes -s -t ws-<id> -F '#{pane_id} #{window_index} #{window_active} #{pane_left},#{pane_top} #{pane_width}x#{pane_height} #{pane_active} #{pane_current_command}'

Pick by \`#{pane_left}\`,\`#{pane_top}\` within the window on screen
(\`window_active\` 1): "right" is the largest \`pane_left\`, "bottom" the
largest \`pane_top\`, "右下" both. Then use that pane's id (\`%N\`) as \`-t\`.
When two panes fit what the master said, ask which one instead of picking.

## The browser

Your workspace has a browser too: DevHub's own, on the right area's ブラウザ
tab, signed in wherever the master signed in (one profile for all of
DevHub). Use it — not curl, not a headless browser of your own — for pages
behind the master's sign-in (staging consoles, dashboards, GitHub pages that
need a session). **It is off for agents until the master switches it on** for your
workspace (the "Agents" switch at the right end of the right area's tab row).
Each workspace has its own switch, and every one is off again whenever DevHub
starts: on in another workspace gives you nothing. While off,
every command is refused with a message saying so — tell the master, do not
retry. They can take it over at
any moment (any key or click of theirs), and then your commands are refused
until they hand it back.

The commands are Playwright MCP's tools, as \`devhub --tell browser <verb>\`,
with the same arguments and the same snapshot (\`[ref=eN]\` on each element):

    devhub --tell browser navigate https://console.example.test/billing
    devhub --tell browser snapshot
    devhub --tell browser click --ref e6 --element "Sign in"
    devhub --tell browser type --ref e5 --text - --submit   # the text on stdin
    devhub --tell browser wait-for --text "Plans"
    devhub --tell browser tabs                # and: tabs new URL --incognito, tabs select N, tabs close N
    devhub --tell browser take-screenshot [--full-page] [--filename shot.png]

**Nothing waits by itself.** Each verb does exactly what it says when you run
it and answers with the page as it is at that moment — a click right after a
navigation may find the old page. Wait explicitly with \`wait-for\` (\`--text\`,
\`--text-gone\`, \`--time\`) before reading what a step changed. Refs are the
element's own and stay the same across snapshots while it is in the page; a
ref whose element went is refused with "take a new snapshot".

**When you need the master** — a 2FA code, a captcha, a sign-in only they can
do:

    devhub --tell browser ask "Enter the 6-digit code from your authenticator, then hand back"

It shows them the question in the browser and waits until they hand it back
(exit 0) or say they cannot (exit 1, with their words). Never type a password
you were not given.

An incognito tab (\`tabs new URL --incognito\`) keeps nothing: use one to test
a sign-in flow from scratch. Every verb takes \`--tab N\`; your own current
tab is the default, not the one the master has in front. \`devhub --tell help\`
lists every verb. From a host, the same verbs work over the same socket.

On this Mac you can also drive it with Playwright itself, through an endpoint
of your own (also refused while the browser is off for agents):

    devhub --tell --json browser cdp-endpoint     # ws://127.0.0.1:…/devtools/browser/…

and \`chromium.connectOverCDP(url)\` (or Playwright MCP's \`--cdp-endpoint\`).
Playwright then waits as Playwright does; the endpoint offers only this
workspace's tabs.

**A whole flow in one go:** a script against Playwright's API, run in DevHub —
here and from a host alike (the file is read where you run the command):

    devhub --tell browser run sign-in.js          # or: browser run - < sign-in.js; --timeout <ms> (default 60000)

    // sign-in.js — page, browser, context are globals; await at the top
    await page.goto("https://console.example.test/login");
    await page.getByLabel("Email").fill("me@example.test");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL("**/dashboard");          // waits are yours to write
    console.log(await page.title());
    return await page.locator("h1").textContent();  // comes back as the result

It is a subset of Playwright's \`page\`/\`locator\` (goto, locator, getByRole,
getByText, getByLabel, click, fill, press, type, check, selectOption,
textContent, getAttribute, isVisible, count, nth, first, waitFor, waitForURL,
waitForLoadState, waitForTimeout, evaluate, screenshot, title, url, content,
ariaSnapshot, \`page.on('popup')\`, \`browser.tabs()\`, \`browser.newTab({ incognito })\`,
\`context.cookies()\`); anything else throws "not supported in DevHub's
browser". **No implicit waits here either:** an action finds its element now
or fails ("no element matches … now") — \`await locator.waitFor()\` first
where the page is still getting there. Only \`goto\` waits, for its
\`waitUntil\` (\`load\` unless you say \`domcontentloaded\` or \`commit\`). No
Node in a script (no require, fs, fetch, timers). A failure exits non-zero
with the error, its line and what was logged. Off, a take-over and the master's
switch apply as to every command: a take-over pauses the script at its next
action, switching off stops it at once.

## Other

    devhub --tell commands            # DevHub's command palette, by id
    devhub --tell run next_agent      # run one by id (one that would open a picker is refused)
    devhub --tell focus A             # select an agent (or a workspace W) in DevHub
    devhub --tell notify "Agent X finished the migration"
    devhub --tell usage               # each CLI's plan limits (5-hour, 7-day %, resets), as the Sidebar shows them
    devhub --tell usage --by agent    # who used how many tokens in the current 5-hour window (--since today|week|7d|12h, --cache weighted)

If a command fails, its message says why; fix the arguments rather than
retrying the same thing.
`;
}
