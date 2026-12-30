# What you typed and did not send

Words you typed and did not send are never lost by looking elsewhere, by a page
DevHub let go of, or by a restart, in any field that writes to somebody. There
is one keeper of them, in main (`Drafts`, `main/drafts/drafts.ts`), and one way
a page tells it (`useDraftReport`, `useKeptDraft`, `shell/draftReport.ts`). The
pictures attached to them are kept with them (`shell/draftPictures.ts`).

## What a draft is for

A draft is words and what they are for (`DraftFor`, `model/draft.ts`):

| What it is for                                                       | Kept for                                                                      |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| an Agent's composer                                                  | the Agent's conversation                                                      |
| a side question to an Agent (`/btw`), a message to a subagent of its | the Agent's conversation                                                      |
| each field you write in to answer a request of an Agent's            | the request                                                                   |
| a Workspace's group chat                                             | the group, then its folder                                                    |
| the Orchestrator's board: an answer, an instruction                  | its task; when that ends, main tells the person the words (`leftUnsent.ts`)   |
| the board: a new request                                             | for good                                                                      |
| the board: the leader's memory being changed                         | for good; made on a memory that is another by now, it can only be copied from |

## What ends one

Only these three:

- **It was sent.** The draft goes once whoever it was for has the words: a
  message's stay in the draft until its conversation holds it on disk, and one
  that is refused leaves them in the field.
- **What it was for is gone.** A request that was answered, wherever, or
  withdrawn, which main reads off the conversation (`Drafts.asks`), a
  group taken back, a conversation that was deleted.
- **You cleared the field.**

Closing an Agent is none of them. Its conversation is still its CLI's, so its
drafts are kept under the CLI's session (`closed`), and the Agent that goes on
with that session is given them, each in its field: reopened
(`Cmd+Q Cmd+Shift+T`), started from the picker's earlier sessions, or put on it
by `/resume`, where they come ahead of what is already in the composer. An Agent
whose CLI never named a session (it refused to start, or has no sessions) has no
conversation to go on with, so opening it again is refused: its drafts end with
it, so closing it asks first and says so (`Agent.draftEnds`). While its
conversation has not been read since DevHub started, whether there is a session
is not known, and the question says no more than that. A group chat ends with its
Workspace; what you were writing in it is kept for the folder and is in the field
when the folder is opened again. No other close asks about a draft.

A CLI does not tell DevHub when it deletes a conversation of its own. One found
to be gone when it is reopened takes its drafts with it, and of all that were
closed the drafts of the 500 closed last are kept.

## How it is told

The page has one book of what is written on it (`shell/draftBook.ts`), by draft,
from the moment it is typed: a field drawn again at once is drawn with its words,
whether or not main has answered yet, and the phone's page asks the book alone
whether loading it again would lose any. It is a copy: the draft is main's.

The page tells main a change at once, or 400 ms after it last told it one, with
all that was typed by then; and at once when the field loses the keyboard, is
emptied by a send or goes away, or the page unloads. So when DevHub is killed, no
more than the last 400 ms of typing is lost. A field can
be typed into before main has said what it has: the answer waits for the
conversation to be read, and may never come. A field drawn empty cannot wipe its
draft then, and what is typed is not the page's alone either: it is told as words
that come after what main has (`beginDraft`, `Drafts.begin`), which are on disk
from then on, and main answers with what they come after. The window's report is taken as it comes. A phone's can come late, so it
is taken only while the draft it began from is still the one kept, and the phone
says so when it is not (`docs/web-ui.md`). A draft you went on with on a phone is
in the window's field too, in place of what you went on from
(`onDraftElsewhere`): typing there goes on from the newest words, wherever you
wrote them. Where that field holds something the phone could not know of, typed
in the same moment, both stay: the phone's words go ahead of the field's, and
main is told so at once. So the window's report never replaces words it has not
shown.

A message you send leaves its field at once, and is the draft's until the Agent's
conversation holds it on disk. The page says with the message what is left in the
field, and one write has both: the message on its way, by its id, and the rest
(`Drafts.sending`). When DevHub is killed, the next one reads which of the two
places a message is in: one the conversation holds is no draft, one it does not is
the draft's words again. It is never in both, and never in neither.

## Pictures

A picture attached in an Agent's composer or in an answer or an instruction on
the board is kept with the draft, and ends, is given back and goes on with a
closed conversation as its words do. A draft may be pictures alone. The page
tells main of each as it is attached and as it is taken away; those a message
takes along main sees in the message.

Their bytes are files of their own, in `unsent-pictures/` beside `unsent.json`,
readable by you alone. Each is named by what is in it, so a draft that moves
between an Agent and its closed conversation moves no file; the draft says which
are its own, and a file no draft names is removed at once.

All of them together take at most `PICTURES_KEPT` (`draftPictures.ts`). A
picture past that is not kept, and the composer says so under it, by name: it
can still be sent, and is lost when the field closes. One that is kept already
is never let go for a new one. The words are kept either way. A picture whose
file can no longer be read is taken off its draft, and a notice names it.

## Where they are

They are in `unsent.json` beside `state.json`, readable by you alone. They are on
this machine even when the Agent is on another.

## What is never kept

- A secret or a password, and any field a CLI or an MCP server asks you to fill
  that DevHub cannot tell from one (an MCP elicitation's text).
- A field that filters or searches.

A comment on an element of a page is kept with the comment, as long as the
browser has it (`docs/browser.md`), which is not over a restart. An extension's
own fields are its own to keep (`docs/extensions.md`). No Agent can read a draft: nothing of
`devhub --tell` answers with one (`main/drafts/drafts.guard.test.ts`), and `group show` has only what was sent.
