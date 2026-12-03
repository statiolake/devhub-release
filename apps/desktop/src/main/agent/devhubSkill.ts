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
import { NUMBER_NOTATION } from "../../model/numberNotation.js";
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

/**
 * The on-demand skills beside `/devhub` in the same root, each its own
 * SKILL.md: a member's work, the terminal, the browser. Written on every
 * machine an agent runs on (an SSH host too), by name.
 */
export const DEVHUB_SKILLS: Readonly<
	Record<
		string,
		{ readonly text: (cli: string) => string; readonly when: string }
	>
> = {
	devhub: {
		text: (cli) => devhubSkillText(cli),
		when: "the user's message starts with /devhub or $devhub, or asks you to drive DevHub (open a workspace, start or hand work to another agent, check on or answer other agents)",
	},
	"devhub-member": {
		text: (cli) => memberSkillText(cli),
		when: "you are a member on a DevHub task (DEVHUB_CONTEXT role=worker), before raising an escalation or a completion report",
	},
	"devhub-terminal": {
		text: (cli) => terminalSkillText(cli),
		when: 'you are asked to prepare, open, use or close your terminal ("open a terminal", "the terminal on the right", "右のターミナル")',
	},
	"devhub-browser": {
		text: (cli) => browserSkillText(cli),
		when: "you need a web page (prefer DevHub's browser to Playwright MCP, Chrome or a headless browser of your own)",
	},
};

/** Where skill `name`'s SKILL.md is under a skill root (a POSIX path on a host). */
export function skillFileIn(root: string, name: string): string {
	return `${root}/.claude/skills/${name}/SKILL.md`;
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
	for (const [name, one] of Object.entries(DEVHUB_SKILLS)) {
		const file = join(skill.root, ".claude", "skills", name, "SKILL.md");
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		writeFileSync(file, one.text(skill.cli), { mode: 0o600 });
	}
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
export function devhubSkillAnswer(
	userDataPath: string,
	name = "devhub",
): {
	readonly text: string;
	readonly cli: string;
} {
	const skill = devhubSkillPaths(userDataPath);
	const one = DEVHUB_SKILLS[name];
	if (one === undefined) throw new Error(`there is no skill ${name}`);
	return { text: one.text(skill.cli), cli: skill.cli };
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
		...Object.entries(DEVHUB_SKILLS).map(
			([name, one]) =>
				`DevHub skill /${name}: when ${one.when}, read ${name === "devhub" ? skill.skillFile : skillFileIn(skill.root, name)} and follow it.`,
		),
		`They explain the \`${skill.cli} --tell\` command.`,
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
description: Drive DevHub, the app this agent runs in - open workspaces, start agents, hand GitHub Issues to new agents with a good branch name, monitor, message, answer, stop, restart and resume other agents (orchestrate several from one session). The leader's skill, and any agent's the master asks to drive DevHub. Use when the user says /devhub or explicitly asks for another agent or workspace in DevHub. A member's own work is /devhub-member; the terminal /devhub-terminal; the browser /devhub-browser. Not for subagents: "use a subagent" / "サブエージェント" / parallel helpers mean your own CLI's subagents, not DevHub agents.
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
terminal (/devhub-terminal is an agent's own).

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
  first with \`workspace open <path>\` if no Workspace is. \`--branch\` makes (or opens) a worktree of the branch,
  in the folder \`--worktree-name <folder>\` beside the clone;
  \`--root\` works in the clone itself instead (with \`--branch\`: switched
  to it; alone: as it is).
- \`--action\` is one of \`issue actions\` (or \`none\`: the agent is told
  nothing); its wording is sent as the new agent's first message.
- \`--prompt "..."\` adds your own instructions for the new agent (scope,
  constraints, what the master said). \`--editor-only\` (with \`--branch\`/\`--root\`,
  \`--repo\` and \`--workspace\` only) opens the editor without an agent.
- \`--name "..."\` names the new agent from the start, as \`agent new
  --name\` (left out: DevHub's own label).
- From the orchestrator's side (a managed agent, the leader) DevHub names
  nothing: \`--branch\`, \`--worktree-name\` (not with \`--root\`) and
  \`--name\` are required, and \`agent new\` in a clone's main checkout
  needs \`--branch\` and \`--worktree-name\` too. You choose every name.
- With \`--branch\`, \`origin\` is fetched once, first. If that fetch fails
  the call stops with git's reason; add \`--offline\` only when the master
  agreed to work from the copy on this machine.

Then tell the master which agent took it (id, workspace, branch).

## Work with no Issue yet (e.g. investigating logs to write one)

    devhub --tell workspace open ~/src/REPO --worktree investigate-api-500s --worktree-name REPO_investigate-api-500s
    devhub --tell task new --title "API 500 エラーの調査" --scope src/api/     # prints its id, 12 here
    devhub --tell agent new --workspace ~/src/REPO_investigate-api-500s --profile claude --gui --managed --task 12 --name "API 500s" --prompt "..."

\`--worktree\` makes the branch (from origin's default) and its worktree,
in the folder \`--worktree-name\` names beside the clone (required from the
orchestrator's side; the person's own default is \`<repo>_<branch>\`), when
they are not there yet. Name it for the work, with no Issue number in it:
\`investigate-<a-few-words>\`. Once the Issue
is filed, \`task link 12 <its URL>\`.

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
    devhub --tell agent forward A REQUEST_ID --note "only the master can decide"   # the leader: a managed member's question onto the master's board

As the orchestrator's leader you get each managed member's question as a
\`[member.question]\` line: answer it with \`agent answer\`, or forward it
when only the master can decide (the master's answer goes to the question).
Never leave it: a turn that ends without either brings it back.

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
- The leader keeps its work as tasks (\`task list\`, \`task show T\`).
  Say where you stopped in your own reply.
- **The main leader's housekeeping.** As the main leader (the Orchestrator
  row's own session, and your CLI's subagents; never a fork) you may close
  (\`task done\`) and drop (\`task drop\`) a task without the master's OK.
  Use it only for changes that keep the work the same: consolidating
  duplicate tasks or Issues, splitting or merging tasks, retitling,
  reordering (\`task priority\`), fixing dependencies (\`task deps set\`).
  Deciding that work is finished is not housekeeping: that is still the
  member's completion report and the master's 完了.
- **Tag the agents you start**: \`--meta parent=YOUR_ID --meta role=reviewer\`
  on \`agent new\` and \`issue assign\`, then find them again with
  \`agents --meta parent=YOUR_ID\`. \`agent meta A [set KEY VALUE | unset
  KEY]\` reads or changes an agent's pairs; they show in its row's tooltip.
  Your own id is in \`DEVHUB_ORIGIN\` (its last field).

## Numbers

${NUMBER_NOTATION}

## Other

    devhub --tell commands            # DevHub's command palette, by id
    devhub --tell run next_agent      # run one by id (one that would open a picker is refused)
    devhub --tell focus A             # select an agent (or a workspace W) in DevHub
    devhub --tell notify "Agent X finished the migration"
    devhub --tell usage               # each CLI's plan limits (5-hour, 7-day %, resets), as the Sidebar shows them
    devhub --tell usage --by agent    # who used how many tokens in the current 5-hour window (--since today|week|7d|12h, --cache weighted)

If a command fails, its message says why; fix the arguments rather than
retrying the same thing. Anyone may tell the master what DevHub lacks or
gets wrong: an escalation titled 「DevHub への要望: …」; never change DevHub
yourself. If the problem blocks your task, or keeps notifying you without
end, raise it on that task (\`--task T\`). If you can go on without it, only
less well, leave \`--task\` out (\`escalation new --title "DevHub への要望: …"
--body -\`): DevHub makes a task to track it (「DevHub の不具合/要望: … を追跡」)
and raises it there, so the task in progress can still report completion
(a task holds one open escalation).
`;
}

export function memberSkillText(cli: string): string {
	return `---
name: devhub-member
description: For a DevHub member (メンバー, a worker the leader started on a task; DEVHUB_CONTEXT says role=worker) - who is who, when and how to raise an escalation (an irreversible decision, the completion report, a credential only the master has), linking your PR or Issue to your task. Use when you work on a DevHub task, before raising an escalation or reporting completion.
---

# /devhub-member - a member's work in DevHub

The command is \`"${cli}"\` (\`devhub\` below; always by that full path, in double quotes).

**The team**: マスター is the person using DevHub; リーダー is the
Orchestrator row's session and its forks, which plan the tasks and screen
escalations; メンバー (you) does a task's work. Each message DevHub
delivers starts with who speaks (\`マスターより: \`, \`リーダーより: \`,
\`システム通知: \`); the master's word wins. Call everyone by these names.

**Raise escalations to the leader.** Do what you can before asking.
Use the same format whether the leader can answer or the master needs
to decide. State what you need decided. The leader answers directly
or releases your original escalation to the master.

When the master needs to decide, prepare an escalation for release:
- an irreversible decision (deleting data or a branch, force-push,
  sending a message to another person, merging or deploying to production,
  publishing a release, or spending money): \`--irreversible\`;
- the completion report when your deliverable is ready: \`--review\`
  (「この成果物で完了としてよいか」). The task closes only on the master's 完了;
  then merge, and say so;
- a credential or secret only the master has (a CLI login, an API key or
  token, an OAuth approval), neither a test one nor one they allowed you
  to handle beforehand: \`--secret\`. Say what is needed, where (which
  machine, which command) they do what, and what goes on once done. Never
  ask them to write the secret in the answer. Once done, check that it
  works, then go on. Never wait for them with a gate.
${NUMBER_NOTATION}

Make reversible decisions in your own work. Ask the leader to coordinate
when a decision spans members or tasks. Act on the leader's answer.

Write every escalation so it can be judged on its own:
\`## 背景\`, \`## やったこと\`, \`## 決めてほしいこと\` (options (a) (b), each
with what it leads to, one \`--option\` each, and \`--recommend-option\`
naming the one you recommend: the master sees it as the one button marked
推奨), \`## マスターに聞く理由\`,
\`## 推奨\`, \`## 確認方法\` with evidence (output, test results, the PR's
full URL, screenshots by \`--attach FILE=CAPTION\`, placed in the body with \`![画面](FILE)\`). No 前回 / 先ほど /
上記タスク, no PR by number alone; the title says the decision in words.
Only one escalation can be pending per task, including screening. Use --replaces to combine related questions.

**DevHub の不具合・足りない機能は、作業を続けられる場合も「DevHub への要望:」で上げる。** それで
タスクが進められない・通知が際限なく続くなら、自分のタスクに上げる
(\`--task 12\`)。非効率でも進められるなら \`--task\` を省く
(\`escalation new --title "DevHub への要望: …" --body -\`): DevHub が追跡用の
タスク (「DevHub の不具合/要望: … を追跡」) を作ってそこに上げるので、自分の
タスクの完了報告を妨げない (1 タスクに開けるエスカレーションは 1 つ)。

**Never end a turn just to wait for a background task** (a dev server, a
watcher, a long build): DevHub counts an Agent with only background tasks as
idle, and reminds it again and again. A background task is not progress. Wait
in the foreground for what you need, keep working on something else, or
escalate (\`escalation new --task 12 …\`) when you cannot go on.

If the leader returns an escalation, export its body, edit the requested
parts, and resubmit. The existing options, links and recommendation are
carried forward.

    devhub --tell escalation show 12 --body > escalation.md
    devhub --tell escalation revise 12 --body - < escalation.md

An open escalation the master has not answered for an hour is re-checked:
DevHub asks you (\`[escalation.recheck] !12 …\`) whether it still stands.
Answer at once with one of these (no answer leaves it marked 未再確認 on the
board, asked again an hour later):

    devhub --tell escalation recheck 12 --still                          # unchanged: kept, its check time shown
    devhub --tell escalation recheck 12 --changed --body - [--title T]   # the situation moved: the question as it stands now, whole
    devhub --tell escalation recheck 12 --gone --reason WHY              # no longer needed: withdrawn, the reason shown

    devhub --tell escalation new --task 12 --title T --body - --recommend WHAT --irreversible [--option TEXT... --recommend-option TEXT] [--attach FILE=CAPTION]
    devhub --tell escalation new --task 12 --title T --body - --recommend 完了 --reversible --review   # the completion report: its options are 完了 (recommended) / 直してほしい. Refused while your task's Issue is open: close it first (merge the PR that closes it; in a Project workflow, reach its completion state). On 完了 DevHub stops you and removes your worktree, so commit and push everything before you report.
    devhub --tell escalation new --task 12 --title T --body - --recommend WHAT --reversible --secret   # a login / key only the master has
    devhub --tell task link 12 URL=LABEL       # link your Issue, then your PRs, to your task (12: your task); a PR needs the task's Issue first
    devhub --tell task show 12                 # your task, read-only

A worker DevHub started for a task has \`DEVHUB_CONTEXT=role=worker task=T
[item=<Issue URL>]\`. \`--task\` (and \`escalation new --agent\`, the Issue of
\`issue assign\`) default from it, and you act on your own task only:
another task's edits, the plan order, escalation edit / withdraw and the
leader's controls are refused. A task with no link is work with no Issue
yet and is not tracked: once you file it (\`gh issue create\`), \`task link 12 <its URL>\` — a PR can be linked only after that; rename
the branch yourself (\`git branch -m\`) before you push if the team names
branches by Issue. Your terminal is /devhub-terminal; the browser is
/devhub-browser.
`;
}

export function terminalSkillText(cli: string): string {
	return `---
name: devhub-terminal
description: Your workspace's terminal in DevHub (the tmux session on the right of your pane) - open it, read it, and drive it with tmux, also when the master split it into panes. Use when asked to prepare / open / use a terminal ("open a terminal", "the terminal on the right", "右のターミナル", "隣の"), or to run a server, tests or a REPL there.
---

# /devhub-terminal - your terminal

The command is \`"${cli}"\` (\`devhub\` below; always by that full path, in double quotes).

Your workspace has one terminal: the tmux session its editor runs in, on your
workspace's machine, in its folder. DevHub draws it in the right area beside
your pane, on that area's ターミナル tab, when the master shows the area (the
title bar's button, Cmd+Q V; Cmd+Q Cmd+J goes into it and back). It is the
same terminal for every agent of the workspace, and the master's too — a file
you open with \`devhub <file>\` opens in its editor, beside you.
**"The terminal on the right", "右のターミナル", "the terminal", "your
terminal", "隣の" all mean this one.**

**Builds, tests and tools: \`toolchain\`.** You and your files are on the
workspace's machine. Its compilers and test runners may be in a container
(a dev container the master attached to the workspace); the toolchain is
what the workspace's builds run in, and \`toolchain\` reaches it from here:

    "${cli}" toolchain -- cargo test -p api

It runs the command in the toolchain, in your current directory as the
toolchain names it (the container's when one is attached, else this machine
itself), and acts like the command itself: your stdin goes in, its stdout and
stderr come out on yours, and its exit status is the one \`toolchain\`
returns. The words after \`--\` are the command's own arguments, not a shell
line: for a pipe or a chain, make the shell the command yourself, with the whole line as one quoted word after it.
It runs in no shell of yours, so your environment variables do not go with
it. Use it for the project's build, test and lint commands whenever the
project says they run in the container; it is refused outside a workspace, or
in a directory the container does not see. Interrupting it stops the command.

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
a pane the master is using.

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

`;
}

export function browserSkillText(cli: string): string {
	return `---
name: devhub-browser
description: DevHub's built-in browser (the ブラウザ tab on the right of your pane, signed in as the master) - navigate, snapshot, click, type, wait, screenshot, ask the master for a code, or run a Playwright script in it. Prefer it to Playwright MCP, Chrome or a headless browser of your own. Use for any web page you need to open or test.
---

# /devhub-browser - DevHub's browser

The command is \`"${cli}"\` (\`devhub\` below; always by that full path, in double quotes).

Your workspace has a browser: DevHub's own, on the right area's ブラウザ
tab, signed in wherever the master signed in (one profile for all of
DevHub). **Prefer it to Playwright MCP, Chrome (Claude in Chrome) or a
headless browser of your own**, and to curl for pages behind the master's
sign-in (staging consoles, dashboards, GitHub pages that need a session):
the master sees it beside you and can take over. **It is off for agents until the master switches it on** for your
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

`;
}
