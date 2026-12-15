# The group chat

A Workspace's GUI agents and the person, in one conversation. The person
writes in the Workspace's group chat, a pane of its tree; the agents they address
answer one at a time, each seeing everything said since it last spoke, and
an agent may hand the floor to another (`devhub --tell group ask`) within a
budget the person sets.

Code: the rules are pure, in `apps/desktop/src/model/group.ts` (one state,
one reducer, `groupStep`, and `catchUp`, the message a member's turn starts
with); `apps/desktop/src/main/group/groupService.ts` feeds them the agents'
facts and delivers turns; `groupStore.ts` keeps them; the page is
`apps/desktop/src/shell/pageHost/GroupPage.tsx`.

## Members

- One group per Workspace. The person adds and removes members on the tab;
  an agent is in at most one group.
- Only GUI agents join: DevHub reads a turn off the conversation, which a
  terminal (TUI) agent does not have. The Orchestrator's agents (managed
  agents, the Orchestrator, its forks) cannot join.
- Each member has a **handle**, unique in the group and without spaces
  (from its name; the person can rename it). `@handle` in the person's text
  and `group ask <handle>` name members by it.
- A member that ends, leaves its Workspace, or becomes the Orchestrator's
  leaves the group, with a note in the log. A late joiner's first turn
  carries the whole log.

## The log and delivery

- The log is the group's record: the person's messages, each member's
  **発言** (the final text of its group turn, never its tool calls or their
  output), and DevHub's notes (joined, left, held, failed, skipped,
  unknown addressee). Full text, in order, numbered from #1.
- Every member has a cursor. A member's group turn is one message, queued
  with origin `group` through the injection queue (it never interrupts: it
  waits for the member to be at its prompt and not asking), holding every
  entry after its cursor, oldest first, except its own 発言. Its header,
  `[グループ #FROM–#TO]`, is fixed by DevHub; the rest of the wording is
  the injected texts `group_header`, `group_entry`, `group_turn` and
  `group_asked`. The group's rules (`group_rules`) lead the message the
  first time a member speaks in a context (a new session is a new
  context, so they come again).
- Nothing is sent to a member just to keep it up to date: what it missed
  rides on its next turn. Once the turn is answered its cursor moves past
  everything the message held; a failed turn leaves the cursor, so the
  next turn says it again.
- A group turn's messages show in the member's pane as 「グループから
  送信」, and the member's row gets neither unread nor a "finished"
  notification for them: the group's tab carries both.

## Turns

- **One turn at a time** (the floor). The turns due wait in a queue, at
  most one per member.
- The person's message starts a **round**. With `@` mentions, the
  mentioned members answer in the order mentioned. With none, every member
  answers, in an order drawn at random once, recorded with the message in
  the log (a restart never redraws it). An `@` naming nobody in the group
  refuses the send: the log and a notice say which.
- During its own group turn (and only then) a member may `devhub --tell
group ask <handle>...` to give those members a turn after its own, in
  the order named. Each 指名 spends one of the round's **budget**
  (`[agents] group_budget`, default 2; the number field beside the tab's
  input changes it for that group). A 指名 past the budget is **held**: the
  tab shows it with 「続ける (+N)」, which continues with the field's value
  as the new budget, and 「打ち切る」, which drops the held 指名. A member
  already due this round is not queued twice; it sees the reply on its
  turn. A 指名 made after the person wrote again is held too.
  So a round runs at most its addressees plus the budget unless the person
  continues.
- The person may 飛ばす the member due before its message is written; a
  turn under way runs to its end.
- `agent send` between two members of one group is refused, naming
  `group ask`; `agent read` and `agent wait` stay allowed, and any other
  `agent send` is as before.

## Failures and restarts

- A turn fails when its message is never delivered, the turn is
  interrupted or fails, the message is dropped, or nothing takes it for
  `SILENT_TURN_MS`. The log says so, a notice appears (bottom right), the
  budget it reserved is given back, and the floor moves on.
- The groups live in the app's records (`groups.json`, the logs in
  `groups/<Workspace>.jsonl`). After a restart the turn in flight is read
  from the member's conversation by its last `group` message and the range
  its header carries: ended, its 発言 is logged once; still running, the
  group waits; still queued when DevHub stopped, it is sent once; written
  but not found, DevHub cannot tell what became of it, so it is not sent
  again and the log says so.

## Command line

```
devhub --tell group ask <handle> [<handle>...]   # during your group turn
devhub --tell group show [<workspace>]           # members, floor, round, log
```
