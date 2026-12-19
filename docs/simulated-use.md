# Simulated use

At the end of a big change, use DevHub the way a person (or the
Orchestrator's agents) would, against an isolated copy, and look at what
happens. This page is the method and the checklists; the tools are in
`apps/desktop/test/sim/` (its README lists them).

## Purpose

Unit tests, `test:pty` and the smoke test answer "is this piece right".
Simulated use answers what they cannot:

- **loops and stalls**: a nag that repeats, a resume that happens twice, an
  escalation raised, withdrawn after an hour and raised again, a
  notice turned to the person that leaves the board and comes back under a
  new number, a wait nobody ends;
- **wrong state shown versus reality**: the board says "working" while the
  agent waits on a permission, a task is "blocked" while a comment for it
  never arrives, a count that is not what `devhub --tell … status` says;
- **the UX at real widths**: a popover cut off at 1400 px, a chord that
  reaches the wrong pane, focus that does not return, a phone page at
  390 px;
- **what only shows across time or restarts**: sleep and wake, a restart in
  the middle of a delivery, a prompt that must keep its number across one,
  an hour passing.

It is **not CI** and not an e2e suite: nothing here is wired into
`scripts/test-local.sh` or a workflow, nothing runs on every change, and a
step script is thrown away with its scratch directory. A bug it finds gets a
unit or harness test where one can see it; the simulation's job is to find
it.

## When

At the milestone of a big change, once, before calling it done or releasing:
an Orchestrator phase, an escalation redesign, a layout overhaul, a new
agent surface, a release. **Scope it to what changed**: a layout overhaul
needs the screenshot pass and the personal workflow, not an Orchestrator
week; an escalation redesign needs the Orchestrator checklist's escalation
items and the board, not the Editor. Read the diff, pick the checklist
items it can reach, and say in the report which you ran and which you
skipped.

## Setup

Heavy parts first: an Electron on Xvfb, a build, several processes. Run one
simulation at a time and put the heavy commands (install, build, launch)
behind the machine's lock (`flock -o <lock> nice -n 10 …` where agents
share a machine: `-o`, or Xvfb and the app inherit the lock's descriptor and
an Xvfb left behind holds it for everyone). Build first (`pnpm run build`), since the harness runs
`apps/desktop/out`.

### Isolate DevHub

`CLAUDE.md` is the rule: you are likely inside the person's own DevHub on
its live tmux server, and a DevHub started with the inherited environment
joins that server and its startup sweep can kill the person's sessions and
your own shell (exit 137). Start it only through the harness
(`test/harness/app.mjs`), whose environment is an **allowlist**: `TMUX*`,
`CLAUDE*`, `NVIM*` and the rest never pass; `HOME`, `XDG_*_HOME` and
`TMUX_TMPDIR` point into a scratch root; the app has its own
`--user-data-dir` and tmux socket (`-L devhub-harness`).
`test/sim/launch.mjs <root>` is that, plus a settings tail and extra
variables; do not add variables to the allowlist in the harness to make a
simulation work, pass them with `--env`.

Run it under a virtual display big enough for the window at its scale
(the helper's own screen is 1280x1024): `scripts/with-xvfb.sh --screen
2880x1800x24 node apps/desktop/test/sim/launch.mjs <root> --size 1440x900
--scale 2 …`. Never `xvfb-run`: killed, it leaves its Xvfb behind with
every descriptor it was given, a lock's included; the helper's display
goes with it however it ends, and gets no descriptor beyond 0-2. Here
`x.sh`'s coordinates are the screen's pixels (CSS px × 2). Keep the
root short (`/tmp/sim`): the app's control socket lives deep inside it, and
a Unix socket path of more than 107 bytes stops the app at startup
(`listen EINVAL`; `launch.mjs` says so). `launch.mjs` puts a `devhub`
launcher (the built CLI on this app's socket) at `<root>/bin`, first on the
app's PATH, so Agents and terminals can run `devhub --tell …` as they do
after "Install 'devhub' command in PATH". Under root, remember the app starts with `--no-sandbox` and the test stages
use the `devhub-test` user; a simulation does not need that user.

### Drive it like a person, read it like a developer

- **Input**: real X events (`test/sim/x.sh <root> key ctrl+k`,
  `type`, `mousemove … click 1`) on the app's display, chords included. Use
  these for anything about focus, keybindings, hit areas, drag, IME or
  scrolling. `page.click` skips the window system and has hidden a dead
  chord before.
- **Reading**: Playwright over CDP (`test/sim/cdp.mjs <root> step.mjs`)
  for DOM text, computed styles, which element has focus, console errors,
  and screenshots of the page; `x.sh <root> --shot name` for the whole X
  screen (menus and native popups are not in the page's screenshot).
- **The app's own face**: `devhub --tell …` (task, escalation, agent,
  status) as the person would type it; `tell()` in a step does that from the
  scratch HOME. The app log (`<root>/app-*.log`) is evidence too: read it
  for WARN lines and for `[loop]`, `[rule]`, `[run.start]` lines after every
  scenario.
- **Screenshots**: 1440x900 at scale 2 for a UI pass, light and dark (the
  profile starts dark; `launch.mjs --mode light` starts it light, since
  the settings tail cannot write the `[appearance]` table a second time). Name files by area and theme. Look at them, do not diff them.

### The phone

Settings → General → Phone → Show QR code (`docs/web-ui.md`; enable
`[web]` in the settings tail, `host = "127.0.0.1"`, a fixed port).
Screenshot the QR, decode it (jsQR on the PNG), and keep the `#signin=` URL
in a mode-0600 file, never in a log or a report; it is a credential for the
scratch app only, but treat it as one. Open it in headless Chrome with a
persistent profile at 390x844, scale 2, `isMobile`, `hasTouch`, a phone
user agent and `--no-proxy-server` (the page is on loopback). Collect
console errors and any HTTP status of 400 or more. Check the sign-in
persists across a restart of DevHub.

### GitHub: the fake

For anything that reads GitHub (discovery, lanes, events, pull requests),
use `test/fakeGitHub/` (its README has the control actions). Wiring, all
through `launch.mjs`:

- `--env PATH=<fakeGitHub>/bin:$PATH` for the `gh` and `git` shims (agents
  inherit it, so their `gh api …` writes land in the fake);
- `--env NODE_OPTIONS=--require <fakeGitHub>/redirect.cjs` and
  `--env FAKE_GITHUB_URL=http://127.0.0.1:<port>` for DevHub's own REST and
  GraphQL;
- a clone whose `origin` is `https://github.com/<owner>/<repo>.git`, with
  `url.<local bare repo>.insteadOf` in the scratch HOME's `.gitconfig`;
- `[orchestrator.github] projects = ["<owner>/<n>"]` and the workflow
  tables in the settings tail.

Events are made with `POST /_sim/<action>` (a comment, a review thread, a
push, a lane move). A request the fake answers `unhandled` is a thing DevHub
started asking: either add it to the fake or note it as a finding. It
cannot reveal how real GitHub rate-limits, paginates large boards or
orders events; do not draw conclusions about those.

### The agent: puppet, fake, or real

| Stand-in                                                                | Use it for                                                                                                                                                       | It cannot show                                                             |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `harness/fake-claude.mjs`                                               | a conversation that streams an answer                                                                                                                            | anything with tools or permissions                                         |
| a scripted stream-json fake (like the puppet with `permission` actions) | permission and question cards, tool results, interrupts                                                                                                          | how a model reacts                                                         |
| `test/sim/puppet-claude.mjs` with a `policy.mjs`                        | the Orchestrator: delivery, nags, escalations, waits, background tasks, resume and fork, restart; each turn's actions are yours, so a stall is staged on purpose | whether a real model follows the charter or the nag text; wording problems |
| a real `claude`                                                         | wording, charter compliance, the real tool set                                                                                                                   | repeatability, and it costs money and time                                 |

A puppet is a profile (`[[agent_profiles]]` with `command =` the puppet) and
the Orchestrator's purposes (`[orchestrator.purposes]`, `quick_text`,
`gate_checker`, …) pointed at it; the leader puppet names it (`--profile`)
for the members it starts. The Orchestrator itself (its main leader and every
leader turn: forks, screening) runs the **first** Claude profile's command,
which is the harness's own `fake`: `launch.mjs --puppet` points that profile
at the puppet, so the leader is a puppet too. Screening is a leader turn
(`esc=N` in its context), not a purpose of its own. Its turns come from `policy.mjs` and the
`ctl/<agent>/script.json` hand-off, so the person simulating can hold a
turn, release it, or write the next turn live. Everything it does is in
`puppet.log` and `agents/<id>/inbox.log` (every message DevHub delivered,
verbatim): the inbox files are how you check what DevHub told an agent.
`agents/<id>/io.log` has every stream-json line to and from DevHub, timed to
the millisecond: what to read when DevHub closes or interrupts an agent and
you need to know where in its turn it was.

A real `claude` can stand in when the environment and permissions allow it.
Under the cloud egress proxy, `claude -p` worked without any auth
variables; check that before assuming you need a key, and never put a key
in the scratch root. A real model is for the last pass of a wording change,
not for the loop checks, since it is slow and not repeatable. The
allowlisted environment drops `CLAUDE*`, so pass what a real CLI needs
explicitly with `--env` and nothing more.

### Memory and time

Electron, Xvfb, Chrome for the phone, tmux and a build are a lot at once.
Serialize heavy runs: one simulation at a time, the phone browser closed
after its step, the scratch app stopped before a rebuild. The Orchestrator
loop is time-driven (a 30 s poll, a nag delay, the hour); shorten intervals
in the settings tail where the setting exists, and for the hour rule wait or
age the escalation rather than assuming it works.

## Personal workflow

A day with DevHub as one person. Each item: what to look for, and what has
gone wrong before.

1. **Open a Workspace, trust.** The folder opens as a Workspace, the trust
   prompt appears once and is remembered, the terminal's tmux session starts
   in the right directory. _Look for_: the dialog clipped or behind another
   layer at 1400x900; asking again after a restart; a Workspace whose
   sidebar entry shows a stale name.
2. **Agent chat: question, permission.** Send a task to the agent; a
   question card appears; answer it with the keyboard; a permission card for
   Edit, Write and Bash; allow one, deny one. _Look for_: the answer reaching
   the agent (the fake logs what it received), the card disappearing, the
   transcript order (question, edit, result, final), `devhub:file` links
   opening the file at the line, the composer keeping focus. Typical
   failures: a card answered but still shown; a denial rendered as success;
   focus lost to the transcript after an answer.
3. **Review round-trip.** Change files, open Review, comment on a line,
   send the comments back to the agent, see the agent's follow-up, resolve.
   _Look for_: the diff matching `git diff`, comments anchored to the
   right line after the file changed, buttons reachable at narrow widths.
4. **Editor.** Open a file; language server features if a server is
   configured (hover, go to definition, diagnostics: point a settings-tail
   `[editor.language_servers.<name>]` at a real one such as pyright if
   installed, and say in the report when it was not); splits and moving
   between them by chord; a modified buffer and **hot exit** (kill the app
   with the buffer dirty and reopen: the text is back, marked modified).
   _Look for_: a diagnostic that never clears, a chord that works in the
   first window and not the second, a restored layout with the wrong
   split sizes.
5. **Sleep and wake.** Suspend the app's session as the person would (close
   the window, or `kill -STOP`/`-CONT` the app for a stretch, longer than
   its timers) and wake it. _Look for_: connections that do not come back,
   a spinner that never ends, timestamps that jump, the agent's state
   after the wake.
6. **Restart.** Quit through the app and start again on the same root; then
   a hard kill. _Look for_: the Workspaces and panes where they were, the
   agent conversation resumed (not duplicated), tmux sessions not orphaned,
   no extra windows.
7. **The phone.** Sign in through the QR code; open the Workspace list, an
   agent conversation, answer a permission from the phone and see it in the
   desktop (and the reverse); check the layout at 390 px, no horizontal
   scroll, touch targets. _Look for_: a QR that fails the second time, an
   allowlist refusal that reads as a hang, a sign-in lost on restart.

## Orchestrator week

A project's week with the Orchestrator on the fake GitHub and puppet agents
(`docs/orchestrator.md`). Set the Project's workflow tables (lanes to
states, one primary entry point, an approval state, a waiting state, a
complete state), create issues with `/_sim/issue`, and let the loop run.
Keep a timeline: the app log and `puppet.log`, merged by time.

A member the leader starts in a folder DevHub has not been told to trust
waits on the trust sheet, which only the person answers: the start does
not come up, and its task says so (`task show N`: `start: waiting for
your trust answer for <folder>`; on the board, the task's popover and
view). Answer it as the person would, on the picker page: check each row
(`.trust-review-row .trust-review-box`) and press "Trust selected". A
start that never comes up with no such line is a finding.

1. **Discovery.** Assigned issues appear as tasks; an untracked issue
   reaches the leader as a notice; an issue not assigned to the person
   stays paused. _Look for_: an issue found twice, a closed issue found
   open, the leader's inbox (`agents/<id>/inbox.log`) carrying the notice
   once.
2. **Workflow entry and lanes.** A task enters its state from its card's
   lane; the entry point moves the card and assigns; a member moving the
   card (`gh api …/items/<id> -X PATCH`) changes the state on the next poll.
   _Look for_: a task stuck in "waiting to start" (nobody moves it), a lane
   write that fails silently, the board showing a state the fake does not.
3. **Screening and decoys.** A member's report goes to a leader turn that
   screens it; the verdicts (release, send-back, answer) each reach the
   right place; the
   tempting wrong move (decoy) is offered by name and answered with
   guidance, logged as a decoy. _Look for_: a report released without being
   complete, a decoy that carries something out, a verdict nobody
   receives. Evidence: the screening turn's inbox and the escalation's
   history in `escalation show`.
4. **Approvals and done.** A member asks for an approval; the person
   answers on the board; the state moves (the "may publish" state); the
   member opens the pull request, it is reviewed and merged on the fake
   (`Fixes #n` closes the issue); the workflow reaches complete. _Look
   for_: an approval answered but the member never told, a double answer,
   completion without the merge, `task done` accepted while an Issue or a
   pull request is open (that is a decoy).
5. **Drafts, the running member, and the hour.** A member raises an
   escalation and goes on working: it is a draft (`escalation list --state
draft`), not on the board; a second raise is another draft (never
   refused), `escalation edit N` amends one; once the member stops it is shown (to
   the leader's screening, then the board). News reaches a member whose
   escalation is shown and it starts running: the escalation is withdrawn
   at once and the member told to `escalation reraise N` (as it was;
   changed words are a new `escalation new`); the re-raise is a draft again, shown once it stops. A
   permission prompt while a draft waits: DevHub's escalation is shown at
   once, answered, the leader passes it on (`agent answer`), the member
   resumes, and the draft is shown only after it stops again. A report
   left for hours stays; pressing 「一括再確認」 in the status bar
   withdraws it and tells its raiser, once, to look again (「マスターが作業を
   再開し、一括で再確認したため」); a leader's by the notice
   `report_withdrawn`; the plan review goes at once. Type into another's
   answer box and press it: that one stays. A trouble and a CLI's
   prompt stand through it. _Look for_: an escalation on
   the board while its member runs; a draft shown while its raiser still
   works; the raiser told twice, or not at all; a report withdrawn under
   the person's unsent draft; a re-raise that does not reach the board; a
   DevHub escalation raised twice for one condition, or raised again the
   moment the person answered it.
6. **Illegal waits.** A member starts a dev server in the background, or
   sleeps in the foreground, and "waits". DevHub's wait check should stop
   the wait and say not to wait. _Look for_: the check firing on an agent
   that is waiting on a permission rather than on a process; the same wait
   told off every pass; a trouble raised for what was one wait. Typical failure seen before: the wait check interrupted and
   stopped a background task of an agent that was only waiting for
   permission.
7. **No progress.** A member that does nothing is told `no_progress`
   once; still nothing when the task is quiescent again, the leader gets
   the audit (`member_ignored`), and after that the master a trouble
   blocking the task. _Look for_: the same rung told twice, a rung told
   while the task is active or an escalation is open, `no_progress` for
   a member that was working, a second member started for a task that
   has one.
8. **Events and gates.** A comment, a review thread with changes
   requested, a push, a lane change: each should reach the task's member
   (or leader) once, one event at a time, after GitHub is read again. A
   gate holds its task and is checked on time; an overdue gate is told to
   the leader once per expected time. _Look for_: a notice stuck
   in "being delivered" for a task that is waiting (seen with a comment on
   a task in a blocked lane), a notice repeated every pass, a thread
   resolved on the fake but still open on the board, an event with no
   owner.
9. **Modes: off, on.** Switch the mode to off, make events, switch it on
   (`devhub --tell orchestrator mode off|saving|full`). Off watches
   nothing and holds all but the person's words and pinned tasks. _Look
   for_: work started while off, events made while off lost or replayed
   in a burst on, a pinned task held.
10. **Restart.** Stop the app with tasks working, one escalation open and a
    delivery queued; start it on the same root (and the fake with its state
    file). _Look for_: the same session resumed twice (two Agents for one
    session: seen after a restart, where a resume with the instruction and a
    resume with the nag both started), a delivery lost or sent twice, an
    escalation re-raised as a new one, an Orchestrator that has "no session
    to fork" and so queues leader turns behind its own, an Agent closed
    because its conversation ended, a draft lost or shown by the restart.
    A tasks file of an older version (version 6: a report, a CLI's
    permission prompt and DevHub's own on the board) is converted once,
    the old file copied aside (`orchestrator-tasks.json.v6.migrated`), and
    shows one board of escalations under the same numbers.
11. **Completion and cleanup.** Tasks complete; their members stop; the
    Workspaces, worktrees, windows and tmux sessions made for them are
    cleaned up, and nothing else is. _Look for_: a cleanup that closes the
    wrong thing (one was seen), leftovers after the run, `status` listing
    finished work as live.

## Recording findings

Put everything of a run in one findings directory outside the repository
(the scratch root's parent), one file per finding, named `F<n>-<slug>`:

- **Evidence**: a screenshot (`.png`), or the log lines around it with
  timestamps (`.txt`): the app log, the `puppet.log` lines, the agent's
  `inbox.log` turn that carries what DevHub said, the `escalation show` or
  `task show` output, the fake's state. The raw lines, trimmed to the
  relevant ones, with the file and time they came from.
- **What was expected, what happened**, and the steps to see it again from a
  fresh root (the settings tail, the fake's actions, the policy).
- **Cause, DevHub versus the model**: with a puppet, an agent's behaviour is
  what you scripted, so a loop is DevHub's unless your script made it. With a
  real model, check the transcript: did DevHub tell it something wrong,
  or did it ignore something right? Write "DevHub", "the script" or "the
  model" and the evidence for it; "unclear" is allowed.
- **Severity**: _blocker_ (data lost, a session killed, a loop that spends
  money or time without end), _wrong_ (state shown differs from reality, a
  task stuck, a notice lost or doubled), _rough_ (cosmetic, a layout at a
  width, wording). Say whether it needs the person's decision.

End with a short report: what was run (and which checklist items were
skipped, and why), the findings in severity order with their files, and
what looked fine. A finding is fixed with a test where a test can see it;
list in the report which findings have one.

## Cleanup

- **Never touch the person's live tmux server or DevHub.** Everything of
  the run is under the scratch root, and the app's tmux is
  `-L devhub-harness` with `TMUX_TMPDIR` in that root. Stop things by the
  pids and groups you started (`launch.mjs` stops its app and that tmux
  server on SIGTERM); never `pkill tmux`, `pkill electron` or
  `tmux kill-server` without `-L` and the scratch `TMUX_TMPDIR`.
- Stop the app, the fake GitHub, the phone browser and any Xvfb you
  started, then **delete the scratch root** (homes, bare repos, the phone
  profile, the sign-in URL file). Keep the findings directory only while the
  change is being fixed.
- **No credentials in the repository or the findings**: the sign-in URL, a
  token, a `.claude` config from the person's home. A log pasted into a
  finding is read first.
- Leave the repository as found: a step script or a policy is not committed;
  if it turned out generally useful, make it a tool in `test/sim/`.
