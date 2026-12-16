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
import {
	BUG_REPORT_IS,
	ESCALATION_IS,
	askHow,
	memberSkillKinds,
	memberSkillScreener,
} from "../../model/ruleCards.js";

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
		when: "you are a member on a DevHub task (DEVHUB_CONTEXT role=worker), before raising an escalation",
	},
	"devhub-terminal": {
		text: (cli) => terminalSkillText(cli),
		when: 'you are asked to prepare, open, use or close your terminal, or to read, type into or run something in a pane beside you ("open a terminal", "the terminal on the right", "the terminal below", "右のターミナル", "下のターミナル", "隣のペーン")',
	},
	"devhub-browser": {
		text: (cli) => browserSkillText(cli),
		when: "you need to look at, test or screenshot a web page or a local dev server (DevHub's browser is the one to use: never install Playwright or puppeteer, nor write a script that starts a browser of its own)",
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
description: Drive DevHub, the app this agent runs in - open workspaces, start agents, hand GitHub Issues to new agents with a good branch name, monitor, message, answer, stop, restart and resume other agents (orchestrate several from one session). The leader's skill, and any agent's the master asks to drive DevHub. Use when the user says /devhub or explicitly asks for another agent or workspace in DevHub. A member's own work is /devhub-member; the terminal and the panes beside you (右のターミナル, 下のターミナル) /devhub-terminal; the browser /devhub-browser (to look at or screenshot a web page or a local dev server - never Playwright or puppeteer of your own). Not for subagents: "use a subagent" / "サブエージェント" / parallel helpers mean your own CLI's subagents, not DevHub agents.
---

# /devhub - drive DevHub from here

You are running inside DevHub. This command talks to the running DevHub app:

    "${cli}"

It is called \`devhub\` below; always run it by that full path, in double
quotes (the path may contain spaces), e.g. \`"${cli}" --tell agent list\`. Everything it
does is something the master could do in DevHub's window; you are doing it for
them.

**If DevHub did not start you** (Claude Desktop, another tool running shell
commands - you read this through \`devhub --tell skill\`): everything below
works the same, with three differences. Name yourself with \`--as NAME\` right
after \`--tell\` (\`devhub --tell --as claude-desktop agents\`): it is who
answered a question, and what you have read for \`agent wait --any\`; without
it every outside caller is one reader, "external". You have no workspace of
your own, so pass \`--workspace\` wherever it is taken, \`pane\` and \`term\`
(/devhub-terminal) included; in the master's panes they ask the master as
they ask an agent.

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
when you parse results): \`devhub --tell --json agent list\`.
Full reference: \`devhub --tell help\`.

**Pass every choice explicitly.** Commands that start something have no
defaults: \`agent new\` needs \`--workspace\`, \`--profile\`, \`--gui\` or
\`--tui\` and \`--managed\` or \`--unmanaged\`; \`issue assign\` needs
\`--branch\` or \`--root\`, \`--profile\`, \`--gui\` or
\`--tui\`, \`--action\` and \`--managed\` or \`--unmanaged\`
(\`--managed\`: the leader manages the agent; anyone else starting one
for the master passes \`--unmanaged\`, and so no \`--task\`: an agent on a
task is the leader's). Run \`profile list\`
and \`issue actions\` first to see the values (and \`workspaces\` for W).
Nothing picks a profile for you: choose it each time by what each one is
good and bad at (its description) and what its plan has left, and only one
marked \`member: yes\` for an agent on a task or the leader's (one that is
bare, has no GUI or is at its limit is refused, with the ones that can run
listed). A
call missing one does nothing and says which flags, and their values. No \`--tell\` command opens a picker in the window
or takes the master's screen: what you start appears in the Sidebar,
unselected, and only \`focus\` (when the master asked to be shown something)
goes there.

## Look around

    devhub --tell workspace list            # id, name, folder, branch, worktree, Issue, PR, unresolved conversations, CI, agents
    devhub --tell --json workspace show W   # one workspace: Issue (lanes), PR (draft, review decision), unresolved conversations, CI counts, fetchedAt (null: unknown)
    devhub --tell agent list [--workspace W] # id, name, kind, status, unread, open requests, meta
    devhub --tell profile list              # agent profiles: id, kind, --gui/--tui, available, plan left, member: yes/no, strengths
    devhub --tell issue actions             # Issue actions: id, label, wording (and none)

W is a workspace id, its folder path, its name, or \`scratch\`. Folder paths
are paths on the machine you run on (on an SSH host, the host's). A path
no workspace has open is still that folder for \`agent new\`, \`sessions\`
and \`agent resume\`: \`agent new\` opens it (unselected, unfocused) and
starts there, or, for a clone's main checkout with \`--branch\` and
\`--worktree-name\`, makes and opens that worktree without opening the
clone. Other commands need it open first (\`workspace open PATH\`). Agents are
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
    devhub --tell issue assign https://github.com/OWNER/REPO/issues/123 --branch feature/123-fix-login-timeout --profile claude --gui --action issue_assignment --unmanaged --name "123 login fix"

- Read the Issue first (title/body, e.g. with \`gh issue view\`) and choose a
  short descriptive branch name: \`feature/<number>-<a-few-words>\`,
  lowercase, words joined by \`-\`, e.g. \`feature/123-fix-login-timeout\`.
  Keep the Issue number first after the \`/\`; DevHub links a workspace to
  its Issue by it. An Issue of another repository than the code's (a
  tracker's, with \`--repo\`) is named in full, as GitHub writes it:
  \`feature/OWNER/TRACKER#123-fix-login-timeout\` (a bare number would be
  the code repository's own #123; a branch without it is refused), and its
  worktree folder carries the tracker too
  (\`<repo>_OWNER-TRACKER-123\`). For a pull request pass its own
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
is filed, tell the leader its URL: the work goes on in a task made for that
Issue (a task's Issue is given when it is made, never linked later).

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

## The group chat (when you are a member of one)

The master can put a Workspace's GUI agents into one group chat (its
グループ tab). A message that starts with \`[グループ #N–#M]\` is your group
turn: it carries, oldest first and whole, everything said in the group since
your last turn (the master's messages and each member's final text; never
tool calls or their output).

- **Your reply's final text is your 発言**: everyone in the group gets it,
  whole, at the head of their next group turn. Nothing else you do in the
  turn reaches them.
- **Hand the floor over only when you need another member's view**, during
  your group turn: \`devhub --tell group ask <handle> [<handle>...]\`. It takes
  no text (your final text is what they read) and answers at once: queued
  (with the round's budget left), already due, or held (the budget is used:
  the master decides). If you hand over nothing, the floor goes back to the
  master. If you have nothing to add, say so in a line.
- **Turns are one at a time**, so no two members work at once because of
  the group; the master decides who does hands-on work.
- **\`agent send\` to another member is refused**: the group is the channel.
  \`agent read\` and \`agent wait\` stay allowed.
- \`devhub --tell group show\` prints your group: members, who is due, the log.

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

    devhub --tell --json agent list                # or: agent show A (one agent in detail)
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

- **Permission prompts are the master's.** When a wait reports one, DevHub
  raises it to the master as an escalation by itself; go on with the
  others. Never try to approve it. Once the master has answered it, the
  answer reaches the leader, which passes it on (\`agent answer\`).
- \`agent stop A\` stops an agent that is done or going wrong;
  \`agent restart A\` starts its CLI again on the same session (stuck, or
  after a configuration change); \`agent restart A --profile P\` does it from
  another profile of the same CLI (\`profile list\`), the conversation and
  pane kept - another CLI's profile is a new agent. Either one stops a
  running turn; you cannot stop or restart yourself. Prefer \`agent interrupt A\` to stop just a turn.
- Close a workspace (as the window's Close Workspace; never your own):

      devhub --tell workspace close W --worktree keep --agents stop --terminals close --discard-unsaved

  Each flag answers one question the window would ask and is required when
  it applies (\`--worktree remove\` deletes a worktree's folder). Run it
  without them first: it closes nothing and lists the open questions; ask
  the master before stopping their agents or discarding unsaved work.
- \`session list [--workspace W] [--meta K=V]...\` lists earlier sessions (with the
  meta their stopped agents had); \`agent resume ID [--name N]\` goes on with one
  in a new GUI agent, its name and meta given back; \`session meta ID [set K V
  | unset K]\` tags a stopped one. \`session list --workspace PATH\` (a folder that is not open, by its path) / \`--all\` look beyond
  your workspace; \`agent resume\` opens a closed folder unfocused.
- The leader keeps its work as tasks (\`task list\`, \`task show T\`).
  Say where you stopped in your own reply.
- **The leader's housekeeping.** As the leader (the main leader, its CLI's
  subagents, or a fork) you may drop (\`task drop\`) any task with nothing
  running — DevHub stops its agents
  and removes its worktrees — after moving its links and agents to the task
  that keeps the work. Use it only for changes that keep the work the same:
  consolidating duplicate tasks or Issues, splitting or merging tasks,
  retitling, reordering (\`task priority\`), fixing dependencies (\`task
  deps set\`). Work is declared done with \`task done T --body -\` where its
  workflow allows it (a state with \`done\`, or no workflow): the
  master's 「完了」 closes it (a state with \`done = "self"\` or
  \`"auto"\`: closed at once, unconfirmed).
- **Tag the agents you start**: \`--meta parent=YOUR_ID --meta role=reviewer\`
  on \`agent new\` and \`issue assign\`, then find them again with
  \`agent list --meta parent=YOUR_ID\`. \`agent meta A [set KEY VALUE | unset
  KEY]\` reads or changes an agent's pairs; they show in its row's tooltip.
  Your own id is in \`DEVHUB_ORIGIN\` (its last field).

## Numbers

${NUMBER_NOTATION}

## Other

    devhub --tell command list        # DevHub's command line, by id
    devhub --tell run next_agent      # run one by id (one that would open a picker is refused)
    devhub --tell focus A             # select an agent (or a workspace W) in DevHub
    devhub --tell notify "Agent X finished the migration"
    devhub --tell usage               # each CLI's plan limits (5-hour, 7-day %, resets), as the Sidebar shows them
    devhub --tell usage --by agent    # who used how many tokens in the current 5-hour window (--since today|week|7d|12h, --cache weighted)

If a command fails, its message says why; fix the arguments rather than
retrying the same thing. Anyone may tell the master what DevHub lacks or
gets wrong: \`devhub --tell bug new "<title>" --body -\`, a bug report — no
draft, no screening, it reaches the master at once; never change DevHub
yourself. It goes on a task of its own (naming yours), so your work goes
on; \`--blocking\` puts it on your task instead and stops the task until
the master handles it — only when you cannot go on. A bug report is
stronger than an escalation: an escalation shown on that task goes back
to being the task's draft (nobody is told, nothing to raise again) and is
shown again once the report is handled; one raised meanwhile waits as a
draft too. Found a way around a
blocking one: \`bug separate N --reason …\`. A report stays until the
master handles it (「再試行」 or 「閉じる」, every report's two buttons).
Anyone may revise a standing report's words into a better one (\`bug edit
N --title … --body -\`): it stays as it was, the words it had kept.

Two nouns, not to be mixed up: ${ESCALATION_IS}; ${BUG_REPORT_IS}.
Both are written the same way — \`<noun> new\` raises one, \`<noun> show N\`
reads one. The open bug reports are \`bug list\` (\`bug show N\` reads one);
no escalation is in that list, and no bug report is in the escalations'.
`;
}

export function memberSkillText(cli: string): string {
	return `---
name: devhub-member
description: For a DevHub member (メンバー, an agent the leader started on a task; DEVHUB_CONTEXT says role=worker) - who is who, when and how to raise an escalation (a plain question, or with --step a step's approval - written ready for the master), never waiting, linking your PR or Issue to your task. Use when you work on a DevHub task, before raising an escalation or declaring it done.
---

# /devhub-member - a member's work in DevHub

The command is \`"${cli}"\` (\`devhub\` below; always by that full path, in double quotes).

**The team**: マスター is the person using DevHub; リーダー is the
Orchestrator row's session and its forks, which plan the tasks and screen
escalations; メンバー (you) does a task's work. Each message DevHub
delivers starts with who speaks (\`マスターより: \`, \`リーダーより: \`,
\`システム通知: \`); the master's word wins. Call everyone by these names.

**Raise an escalation only for what you cannot settle yourself.** An
escalation is one question to the master; nothing names its kind: ${askHow("en")}.

${memberSkillKinds()}

A choice that can be undone is yours: make it and say so in your report.

**Write it ready for the master**: a released escalation is shown to the
master **as you wrote it, without edits**.

${memberSkillScreener()}

The screener's verdict and its reason are shown with the escalation. Sent
back, its reason reaches you: complete it and raise it again, or go on
by yourself. Handed to the leader, it comes with the screener's reason;
the leader judges from what you wrote alone (it cannot read your
transcript) and decides it for the master wherever it can, sends it back
with what is missing, or releases it to the board when only the master
can decide it.
Say what you were doing and why; what happened, with evidence (\`--attach
FILE=CAPTION\` placed with \`![画面](FILE)\`, the PR's full URL); what is
needed now; and what you will do once answered. No 前回 / 先ほど / 上記タスク,
no PR or Issue by number alone; the title says the matter in words.
${NUMBER_NOTATION}

**The master's answer comes to you through the leader**, never straight to
you: the leader reads it and tells you what to do next (\`リーダーより: …\`),
or resumes or replaces the work. A CLI prompt of yours (a permission, a
question tool) is answered in the prompt itself, the leader passing on the
master's answer.

**Your escalation is first your task's draft, shown once your turn ends.**
What you raise (\`escalation new\`, \`task done\`, \`escalation reraise\`)
is not seen until your turn ends: keep working, and amend it meanwhile
(\`escalation edit 12 --title T --body - < escalation.md\`). A second raise
is refused while the draft is there. Once your turn ends it goes to the
screener, then the leader's screening or the board — one per task: it waits while the
task shows another. Something stronger raised on the task — a bug
report, or a live request of a member's (a CLI prompt, its plan's limit
reached, a browser ask) — puts a shown one back to being the task's draft: not
withdrawn, nothing to raise again; it is shown again once that is over.

**A shown escalation lasts only while you are stopped.** As soon as you work
again — DevHub delivers you something (CI, a review, a comment, an
instruction), the master writes to you, anything — DevHub withdraws it and
tells you. It is also withdrawn when the master, back at work, re-checks
the board at once (「一括再確認」), and DevHub tells you: the person has
most often settled it outside DevHub by then, so look again. It is never
withdrawn for its age. When the task closes, it goes with it.
If it still needs the person, raise it again: it is the same question
asked again, so everything it carried is kept (its step or event, title,
body, buttons, recommendation, links, attachments); \`--add\` appends to
its body, \`--body\` and \`--title\` replace that field whole (\`--body\`
is the full new text, never only what changed), and it is your draft
again:

    devhub --tell escalation reraise 12 [--add - < what-changed.md]

The same when the leader sends it back: add what is missing, and reraise
it:

    devhub --tell escalation reraise 12 --add - < missing.md

**Finishing your task.** When the work is finished and nothing is left,
declare it done where the workflow allows it (a state with \`done\`,
\`task show\` says; with no workflow, any time):
\`task done 12 --body -\` with a report like an escalation's — what was
done, its evidence, that nothing is left. It is your draft until your turn
ends, then goes to the master's board as is; their 「完了」 closes the task at once, stopping its agents and
removing its worktrees (leave nothing uncommitted or unpushed: work left
in a worktree stops the cleanup, and the leader then decides whether it
is kept or discarded, asking you to commit what is kept). Where the
state has \`done = "self"\` (\`task show\` says), nothing goes to
the master: \`task done\` closes the task then and there, your turn with it
— commit and push first. Done means
no follow-up: work that remains is not done (\`--follow-up\` is answered with
this). Elsewhere \`task done\` is refused: go on with the workflow's
steps; DevHub closes the task itself once it is in a state with
\`done = "auto"\`.

**A gate only stops the reminders.** When your task waits behind another
(待機), DevHub still delivers you what happens (CI, reviews, comments),
saying it is not your task's turn yet: if you only wait for the task
before, no escalation is needed.

\`--to-master\` does not exist: every escalation is screened, and what is
the master's goes to the master — just raise it.

**システム通知は DevHub が見ている事実を述べる。** その事実を成り立たなくする
(GitHub を自分で編集することも含む) か、マスターに上げる (エスカレーション) /
不具合として報告する。事実が変わらないまま番を終えるのは違反で、リーダーに伝わる。
何をするかは通知に書かれない: 事実を読んで決める。通知は一度だけ届き、同じものが
繰り返し届くことはない。

**DevHub の不具合・足りない機能は不具合報告で上げる** (エスカレーションではない):
\`devhub --tell bug new "…" --body -\`。下書きも審査もなく、すぐマスターに届く。
既定では別タスクに置かれ、作業は止まらないので続ける。DevHub が見ている事実が
誤っている (通知の事実が実際と違う) ときは、通知の内容と実際に確かめた状態を添える。
不具合のせいで作業を進められないときだけ \`--blocking\`: タスクはマスターが扱うまで止まる
(不具合報告はエスカレーションより強い: タスクに出ているエスカレーションは下書きに戻り
(取り下げではない。上げ直さなくてよい)、報告が扱われたらまた出る。その間に上げたものも下書きのまま待つ)。
回避の道が見つかったら \`devhub --tell bug separate N --reason …\` で別タスクに移す。

**A move on GitHub is never approval.** When your task's Issue was
moved into (or out of) a state that needs approval without the master's
「すすめてよい」, move it back on GitHub to the state it names (reopen a closed Issue first), or ask for the
step with \`escalation new --step S\`; once approved, the
move stands.

**Plan first (plan_first)**: when your first message tells you to raise
the plan first (\`方針: …\`), before a large change (several files, design
or structure) raise the plan as \`escalation new --title "方針: …"
--body -\` — what changes and how, the files, the options you did
not take and why, how you will verify it — and end your turn without
implementing (reading on is fine). The leader screens it and answers; it
does not go to the master. On 「LGTM」 implement it; when it returns points,
revise the plan and raise it again. A small, plain change (one file, a
mechanical fix) goes ahead without a plan.

**Never wait** — neither by ending a turn with background tasks running
(a dev server, a watcher, a long build, CI) nor by sitting in a sleep or a
poll. DevHub looks at a turn that has lasted ten minutes, and at background
work still running ten minutes after your turn ended: found waiting, it
interrupts you, stops what you waited on, and tells you to escalate
instead. Keep working in the foreground on
something else, or raise an escalation saying what you are waiting for and
why; DevHub tells you when something changes (CI, reviews, comments,
conflicts, mentions, a pull request closed). When nobody moves your task,
nothing of yours runs, no escalation is pending and no gate holds it,
DevHub tells you so once
(止まっています): a システム通知 like any other.

    devhub --tell escalation new --title T --body - [--option O]... [--attach FILE=CAPTION]... [--link URL=LABEL]...   # a plain question
    devhub --tell escalation new --step S --title T --body - [--attach …]   # the approval of your workflow's step S
    devhub --tell escalation new --event KIND [--pr URL] --title T --body -   # muting an event of your task
    devhub --tell escalation edit 12 --title T --body -   # 12: your draft; amend it before your turn ends
    devhub --tell task done 12 --body -        # the work is done (where the workflow allows it)
    devhub --tell bug new "…" --body - [--blocking] # DevHub is wrong: a bug report (separate unless --blocking)
    devhub --tell bug edit 3 --body -          # revise bug 3's words (anyone may; the old words are kept)
    devhub --tell bug list                     # the open bug reports (no escalation is in it)
    devhub --tell bug show 3                   # bug 3, all of it
    devhub --tell task link 12 <PR URL>        # attach your PR to your task (12: your task)
    devhub --tell task show 12                 # your task, read-only: its workflow state, what it needs

Your task has one Issue, given when it was made, and its pull requests are
the ones attached to the task. Attach every PR you create for it with
\`task link 12 <PR URL>\` before reporting work on it: that link is what
makes it the task's, whatever GitHub shows under the Issue (DevHub also
attaches a PR GitHub relates to the Issue, such as one whose body says
\`Fixes owner/repo#n\`). \`task unlink 12 <PR URL>\` takes one off.
Anything else is refused: no other Issue, no other URL.

A member DevHub started for a task has \`DEVHUB_CONTEXT=role=worker task=T
[item=<Issue URL>]\`. \`--task\` for \`agent new\` and \`escalation new\`, and
the report's contact (you), default from it, and you act on your own task only:
anything on another task, a task's edits and workflow entry (task edit,
task workflow enter: the leader's, yours too), the plan order,
escalation edit of another's draft, withdraw / screen and the leader's controls are refused. Managed \`issue assign\` takes the URL,
\`--task\`, and \`--name\` explicitly. A task with no Issue is work with no Issue
yet and is not tracked: once you file it (\`gh issue create\`), tell the leader,
which makes a task for it and binds you to it — a PR comes only after that; rename
the branch yourself (\`git branch -m\`) before you push if the team names
branches by Issue. Your terminal is /devhub-terminal; the browser is
/devhub-browser: look at and screenshot web pages and local dev servers
there (\`devhub --tell browser navigate http://localhost:3000/\`, \`wait-for
--load\`, \`take-screenshot\`, then read the file it names), never with
Playwright, puppeteer or a browser script of your own.
`;
}

export function terminalSkillText(cli: string): string {
	return `---
name: devhub-terminal
description: Your workspace's terminal in DevHub and the panes beside you (the ターミナル on the right of your pane or below it, with its tabs and panes) - find the pane the master names, read it, type and press keys in it, run a command there and get its output and exit status, start a server and wait for it, show the terminal, split it, signal what runs - all through devhub --tell pane and devhub --tell term. Use when asked to prepare / open / use a terminal or a pane next to you ("open a terminal", "the terminal on the right", "the one below", "右のターミナル", "下のターミナル", "左の", "隣の"), or to run a server, tests or a REPL there.
---

# /devhub-terminal - your terminal

The command is \`"${cli}"\` (\`devhub\` below; always by that full path, in double quotes).

Your workspace has one layout: tabs, each split into panes, and you are in
one of them. A pane holds a terminal (on your workspace's machine, in its
folder), an agent, an editor window, a browser view or another page. It is
the same layout for every agent of the workspace, and the master's too — a
file you open with \`devhub <file>\` opens in an editor pane, beside you.
**"The terminal on the right", "右のターミナル", "the terminal", "your
terminal", "下のターミナル", "隣の" all mean a terminal pane of this layout.** You reach it only through \`pane\` (its
tabs and panes) and \`term\` (what runs in a pane), never by other means.

## The pane the master names, in four steps

"Run the tests in the terminal below", "右のターミナルを見て":

    devhub --tell pane list                       # 1. find it: id, where in its tab, what runs, whose
    devhub --tell term capture bottom --lines 40  # 2. read it (by its id, or by where: bottom, right, t2/left)
    devhub --tell term type bottom npm test       # 3. type a line: text only, no Return
    devhub --tell term keys bottom '<CR>'         # 4. press Return: this runs it, and asks the master
    devhub --tell term wait bottom --idle 3 --timeout 120   # then capture again

**What asks the master.** Looking (\`pane list\`, \`term capture\`, \`term
wait\`), typing text and pressing keys that only edit or move (characters,
arrows, Backspace, Delete, Tab, Esc, Home, End, PageUp, PageDown) never ask.
Running something in a terminal asks the master first, in DevHub's window:
Return or any other key (a Ctrl or Alt key, a function key), \`term type\`
or \`term paste\` with a newline or a control character, and a new
terminal given a command (\`term run\`, \`pane split\` or \`pane tab new\`
with \`-- CMD\`). It asks in every pane, the ones you opened included,
unless the master let you have that pane ("this pane" to the question, or
\`pane share\`; \`pane list\` then says it is shared with you). In a pane
that is neither yours nor let to you, sending a signal, closing, moving or
sizing it asks too; in your own they do not. Your command waits for the
answer (up to 90 s), and no answer is no: it fails saying the master did not
allow it. Then do not try again in a loop: ask the master in your
conversation.

This is the workspace's terminal access at Text only, where every
workspace starts unless the master set otherwise. The master sets it per
workspace (\`pane list\` says it): at Full access running asks nothing; at
Off you may not write to its terminals at all (no text, no key, no
command) and every such command is refused at once, asking nobody. Only
the master changes it.

## Builds, tests and tools: \`toolchain\`

You and your files are on the workspace's machine. Its compilers and test runners may be in a container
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

## Running something the master should see

When the master asks you to "prepare a terminal" / "open a terminal" (to run
a server, tests, a REPL...), run it there rather than as a long-lived process
in your own shell. A command that ends:

    devhub --tell term run -- npm test
    devhub --tell --json term run --timeout 600 -- make check

Like every command run in a terminal, it asks the master first (above).

\`term run\` opens a tab of your own, runs the command in your current folder
(\`--cwd DIR\` for another), waits for it (60 s unless \`--timeout\`), and
prints its output, ending with \`[exit N]\` (JSON: \`output\`, \`exitStatus\`,
\`exitSignal\`); the tab closes then unless \`--keep\`. The words after \`--\` are
the command and its arguments; one word is a shell line (\`-- 'make lint && make
test'\`). A server, which does not end:

    devhub --tell term run --detach -- npm run dev
    devhub --tell term wait r1a2b3c4d --text 'ready on' --timeout 120
    devhub --tell term capture r1a2b3c4d --lines 50
    devhub --tell pane close r1a2b3c4d

\`--detach\` answers at once with the pane's id (\`r\` and eight letters or
digits). \`term wait\` waits for one of \`--text REGEX\` (on the screen),
\`--exit\` (the program ended; with its status) or \`--idle SECONDS\` (nothing
changed that long), and fails after \`--timeout\` — never poll with sleep.
To put it on screen beside you: \`devhub --tell pane show terminal\`
(\`--focus\` also gives it the master's keyboard, which you normally leave
alone); closing its pane (\`pane close\`) ends it.

## Panes

    devhub --tell pane list

lists every pane of every tab: its id, \`where\` it is in its tab
(\`whole\`, \`left\`, \`right\`, \`top\`, \`bottom\`, \`top-left\`,
\`bottom-right\`, \`middle\`...), what runs in it, its folder, whose it is
(\`yours\`, the person's, another agent's) and whether the tab is on screen.
Every \`pane\` and \`term\` line names a pane by its id, by \`focused\` (the one
with the keyboard), or by where it is in the tab on screen (\`bottom-right\`;
\`t2/right\` for tab 2). Panes of your own:

    devhub --tell pane split right --size 40% -- npm run watch
    devhub --tell pane tab new
    devhub --tell term type r1a2b3c4d echo hello
    devhub --tell term keys r1a2b3c4d '<CR>'
    devhub --tell term capture r1a2b3c4d --screen
    devhub --tell term signal r1a2b3c4d INT

\`term type\` types its words as text, literally, without Return; \`term keys\`
presses keys in Vim's notation (\`<CR>\` Return, \`<C-c>\`, \`<Esc>\`, \`<Tab>\`,
\`<Up>\`, \`x\`); \`term paste <pane> -\` pastes what you pipe in; \`term signal\`
sends INT, TERM, HUP or KILL to what runs in front. \`pane move\`, \`pane swap\`,
\`pane rotate\`, \`pane resize\`, \`pane zoom\` and \`pane close\` (\`--scope tab|kind\`
for several at once, all or none) rearrange; panes are also named \`next\`, \`prev\`, \`first\`,
\`last\` and \`back\` from the focused one; \`pane broadcast on|off|toggle\` makes what the
master types in one terminal of a tab go to all of its terminals (your \`term type\` never
fans out); \`devhub --tell pane --help\` has every form.

**When the master split it.** The master may have split it into panes or
opened tabs, and then say "the bottom-right pane", "右下のペーン", "the left
one", "上の". Do not guess and do not type into the focused pane by default:
\`pane list\` and pick by \`where\` in the tab on screen, or name the place itself
(\`devhub --tell term capture bottom-right\`). When two panes fit what the master
said, ask which one instead of picking.

Never type into a pane that is waiting for a password.
`;
}

export function browserSkillText(cli: string): string {
	return `---
name: devhub-browser
description: DevHub's built-in browser (the ブラウザ tab on the right of your pane, signed in as the master) - navigate, snapshot, click, type, wait, take a screenshot (a PNG file you read), ask the master for a code, or run a Playwright script in it. Use it to look at, test or screenshot any web page or a local dev server (http://localhost:…). Never install Playwright or puppeteer, nor write a script that starts a browser of its own, instead.
---

# /devhub-browser - DevHub's browser

The command is \`"${cli}"\` (\`devhub\` below; always by that full path, in double quotes).

Your workspace has a browser: DevHub's own, shown in a browser pane of
your workspace's layout, signed in wherever the master signed in (one profile for all of
DevHub). **To look at or screenshot a web page or a local dev server, use
it.** Do not install Playwright or puppeteer, nor write a script (\`.mjs\`,
Python) that starts a browser of its own, and do not use Playwright MCP,
Chrome (Claude in Chrome) or a headless browser instead; nor curl for pages
behind the master's sign-in (staging consoles, dashboards, GitHub pages that
need a session). The master sees it beside you and can take over.

    devhub --tell browser navigate http://localhost:5173/
    devhub --tell browser wait-for --load
    devhub --tell browser take-screenshot --full-page   # "saved it as /…/page-….png": Read that file

The screenshot is the viewport unless you say \`--full-page\`, or
\`--ref e6\` for one element (a ref from \`snapshot\`); \`--filename F\` writes
it where you say. The answer names the file: read it to see the page. A
local HTML file is not opened as \`file:\` — serve its folder
(\`python3 -m http.server 8000 --directory <folder>\`, in the background)
and open \`http://localhost:8000/<file>\`.

**It is off for agents until the master switches it on** for your workspace
(its mode, Full or Secret Only, chosen in the status bar while a browser pane
has the keys). Each workspace has its own mode, Off whenever DevHub starts
unless the master's \`[browser] mode\` says otherwise: on in another
workspace gives you nothing. While off, every command is refused with words
to ask the master in — ask them, do not retry, and do not fall back to a
browser of your own. From your first command on a page until your turn ends, the page is
yours: the master's clicks, scrolls and keys there do nothing. They take it
over only with its take-over button (or its key), and then your commands are
refused until they hand it back.

The commands are Playwright MCP's tools, as \`devhub --tell browser <verb>\`,
with the same arguments and the same snapshot (\`[ref=eN]\` on each element):

    devhub --tell browser navigate https://console.example.test/billing
    devhub --tell browser snapshot
    devhub --tell browser click --ref e6 --element "Sign in"
    devhub --tell browser type --ref e5 --text - --submit   # the text on stdin
    devhub --tell browser wait-for --text "Plans"     # or --load: until the page has loaded
    devhub --tell browser tabs                # and: tabs new URL --incognito, tabs select N, tabs close N
    devhub --tell browser take-screenshot [--full-page] [--filename shot.png]

**Nothing waits by itself.** Each verb does exactly what it says when you run
it and answers with the page as it is at that moment — a click right after a
navigation may find the old page. Wait explicitly with \`wait-for\` (\`--text\`,
\`--text-gone\`, \`--load\`, \`--time\`) before reading what a step changed. Refs are the
element's own and stay the same across snapshots while it is in the page; a
ref whose element went is refused with "take a new snapshot".

**When you need the master** — a 2FA code, a captcha, a sign-in only they can
do:

    devhub --tell browser ask "Enter the 6-digit code from your authenticator, then hand back"

It shows them the question in the browser and waits until they hand it back
(exit 0) or say they cannot (exit 1, with their words). Never type a password
you were not given.

An incognito tab (\`tabs new URL --incognito\`) keeps nothing: use one to test
a sign-in flow from scratch. To be several accounts at once, name containers
of your own: \`tabs new URL --container admin\`, \`--container guest\` (the
same name is the same sign-in). You see and drive your own containers' tabs
only, and they close when you end. Every verb takes \`--tab N\`; your own current
tab is the default, not the one the master has in front. \`devhub --tell help\`
lists every verb. From a host, the same verbs work over the same socket.

**Files.** No dialog is ever shown for you, and none can stop you:

- **Downloads** you cause (a click that starts a download) are saved, without
  asking, in your workspace's \`.devhub/downloads/\` (never over a file).
  The next answer says each one under \`### Downloads\` — saved where, still
  downloading, or failed and why — and \`devhub --tell browser downloads\`
  lists them all.
- **Uploads**: pressing a page's upload control opens no dialog; the answer's
  \`### Modal state\` says a file chooser waits. Name the file:

      devhub --tell browser file-upload --path ./report.pdf     # --path once per file; --ref eN for an input instead

  By default the master approves each file in DevHub (or chooses another,
  or declines: exit 1 with why — then do not retry, ask them). If they left
  sending to agents (\`browser status\` says which), files inside your
  workspace's folder go at once and any other is refused: copy it into the
  folder first. Files are this Mac's: from a host, ask the master.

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
