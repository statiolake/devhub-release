# The group chat

A Workspace's GUI agents and the person, in one conversation. The person
writes in the Workspace's group chat, a pane of its tree; the agents they mention
answer one at a time, each seeing everything said since it last spoke, and
an agent may hand the floor to another by mentioning it, within a
budget the person sets.

Code: the rules are pure, in `apps/desktop/src/model/group.ts` (one state,
one reducer, `groupStep`, and `catchUp`, the message a member's turn starts
with); `apps/desktop/src/main/group/groupService.ts` feeds them the agents'
facts and delivers turns; `groupStore.ts` keeps them; the page is
`apps/desktop/src/shell/pageHost/GroupPage.tsx`.

## Opening it

- **グループを開く** (`show_group`): on the command line (`Cmd+Q :`), with no
  default key (`[[keybindings]]` binds one), and in the menu of the
  Workspace's row in the Sidebar, for that row's Workspace. It shows the
  Workspace's group with the keys: at the pane that shows it, in whichever
  tab that is, else in a tab of its own, as its row (グループ) of the picker
  behind the tab strip's "+" opens it. Scratch's row has no menu: there it is
  the command or the picker.
- On the Orchestrator's row the command opens none and says why, and where one
  is opened: its agents cannot join a group (Members, below). The row's menu
  has no such entry.
- The phone draws no group, so its rows' menus have no such entry, nor
  グループにする… (`docs/web-ui.md`, "Row menus").
- Closing its pane leaves the group as it is: opened again, it is all there.
- The page follows the Workspace's Agents, whether anyone is in the group
  yet or not: one that starts, ends or changes what it may join is shown so
  in 「メンバーを追加…」 at once.
- An empty group says what it is for and how to begin: add members with
  「メンバーを追加…」 (or put Agents together, below), then write; only this
  Workspace's GUI agents can join.

## Making a group of Agents

A group is made of Agents that exist, by putting one on another:

- **Drag** an Agent's pane by its handle's grip, its tab, or its row of the
  Sidebar onto the middle of another Agent's pane (a row: anywhere on it).
  While it is dragged, the words beside the pointer say what letting go does
  — 「グループにする: reviewer と writer」, or, with a group there,
  「グループに入れる: writer」 and who is in it — or that it does nothing
  and why. Dropped on the group's own page, it joins. Escape gives the drag
  up. A pane's sides, and the middle with the copy modifier (Option on the
  Mac, Control elsewhere), are the layout's as before
  (`docs/design-language.md`, "Dragging a pane").
- **グループにする…**, in the menu of the Agent's row and of its pane's
  handle, and the command `group_agent` for the selected Agent (no default
  key), asks which other one, and says of one that cannot be picked why.

All of them do one thing (`main/group/grouping.ts`): who joins, and what is
said before and after, is worked out in one place (`model/grouping.ts`) from
who is in the group and who may join (`joinRefusal`, which 「メンバーを
追加…」 asks too). With nobody in the Workspace's group, both join it; with
somebody in it, the one (or both) not yet there: a Workspace has one group.
All join or none do. The group's page is then shown as グループを開く shows
it. The Agents' panes stay where they are.

Nothing is told to an Agent by joining: it learns of the group with its
first turn there (below). So the notice that says it is done offers
**取り消す**, which leaves no trace: the group as it was, its log without a
line of it, and what was on screen as it was, the tab and the keyboard's
place included. Where the person has moved on since, only the page it opened
is taken away. The notice stands for as long as that can be done: gone from
the screen, it is in the notification history with 取り消す, which does the
same there. Once anything else has happened in the group (a message, a
member more or fewer), the button is gone from both; the notice's words,
kept in the history, say how a member leaves: the × on it, in the group's
page.

What is refused, and how it reads:

| Refused                                       | Why, as said                                                                                                         |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| An Agent in a terminal, or the Orchestrator's | Its name, and what 「メンバーを追加…」 says of it                                                                    |
| Two already in the group                      | 「reviewer と writer は、もう同じグループにいます。」                                                                |
| A member dropped on the group's page          | 「writer は、もうこのグループにいます。」                                                                            |
| Another Workspace's                           | 「このワークスペースのエージェントではありません。グループに入れるのは、同じワークスペースのエージェントだけです。」 |

## Members

- One group per Workspace. The person adds and removes members on the tab;
  an agent is in at most one group.
- Only GUI agents join: DevHub reads a turn off the conversation, which a
  `custom` profile's command, in a terminal, does not have. The
  Orchestrator's agents (`orchestratorOwns`: every one in its Workspace, and
  the managed ones) cannot join.
- Each member has a **handle**, unique in the group and without spaces
  (from its name; the person can rename it; 「全員」 is nobody's). `@handle` in the person's text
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
- **Only who is mentioned answers.** The person's message with `@` mentions
  starts a **round**: the mentioned members answer in the order mentioned.
  `@全員` mentions every member, in an order drawn at random once, recorded
  with the message in the log (a restart never redraws it). With no mention
  it is said and no more: nobody is given a turn, what is going on goes on,
  and each member reads it with its next turn; the field says so before it is
  sent. An `@` naming nobody in the group refuses the send: the log and a
  notice say which.
- A member hands the floor on the same way: whom its 発言 mentions gets a
  turn after its own, in the order named (**指名**; an `@` that names no
  member is only text there). `devhub --tell group ask <handle>...`, during
  its own group turn (and only then), does the same and answers at once what
  comes of it. Each 指名 spends one of the round's **budget**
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
  `group ask`; `agent read` and `agent wait` stay allowed, and so does any
  other `agent send`.

## Failures and restarts

- A turn fails when its message is never delivered, the turn is
  interrupted or fails, the message is dropped, or nothing takes it for
  `SILENT_TURN_MS`, counted from the network's return where it was away. The log says so, a notice appears, the
  budget it reserved is given back, and the floor moves on.
- The groups live in the app's records (`groups.json`, the logs in
  `groups/<Workspace>.jsonl`). After a restart the turn in flight is read
  from the member's conversation by its last `group` message and the range
  its header carries: ended, its 発言 is logged once; still running, the
  group waits; still queued when DevHub stopped, it is sent once; written
  but not found, DevHub cannot tell what became of it, so it is not sent
  again and the log says so.
- What the person has typed in the tab's field and not sent is the group's
  **draft** (`docs/drafts.md`): kept over another tab and a restart, cleared
  once the message is in the log, back in the field with the reason when it is
  refused, gone with a group taken back. Its Workspace closed, it is in the
  field again when the folder is opened again. It is kept apart from the group:
  writing is no change of the group, so one just made can still be taken back,
  and `group show`, which Agents read, never has words the person has not sent.

## Command line

```
devhub --tell group ask <handle> [<handle>...]   # during your group turn
devhub --tell group show [<workspace>]           # members, floor, round, log
```
