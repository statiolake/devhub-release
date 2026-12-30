# The domain

`apps/desktop/src/model` is DevHub's domain: what there is, what may happen to
it, and what it is called. It is pure. It knows no Electron, file, process or
screen, and nothing in it exists because of how one of them works. What is
around it (`main`, `ipc`, `shell`, `editor`) is written to fit it, never the
other way round: no conversion function, no second shape and no optional field
is added here to make a caller easier to write.

## Rules

**An id names one thing, for good.** It is a UUID, minted when the thing is
made (`mintId`), with a brand of its own (`PageId`, `PaneId`, `TaskId`). It is
never a number, a place, a name, or another thing's id; never derived, given
again or renumbered. Nothing reads a meaning out of it.

**A label is for a person.** The number of a browser tab, a task's `%12`, a
title. It is a field of the thing, may be typed by a person or an Agent, and is
turned into the id at the edge where it is typed. Nothing is stored, looked up
or compared by a label.

**A key is the world's own name for a thing.** The address of a GitHub item, the
folder of a Workspace on its machine, the repository of an extension. DevHub did
not mint it, so it is called `…Key`, never `…Id`, and has a brand too.

**A union is tagged.** Its variants are records that differ in one literal
field, always called `kind`. `string | T`, `T | U`, `"word" | T` and "one field
or the other" are not written. A set of plain words (`"row" | "column"`) is an
enumeration and is fine; one member of it that carries data makes the whole a
tagged union. Absence is `undefined`, never a word or a zero among the values.

**What may be refused answers `Result`.** `{ kind: "ok", value }` or
`{ kind: "refused", refusal }`, one type for every parser and check.

**One fact, one place.** What follows from another fact is a function of it, not
a second field. A table of what differs by kind is written once, keyed by the
kind.

**One reader.** What comes from outside (a file, a message, a command line) is
declared once as a shape, which gives its static type, its reader and its
refusal. There is one library of shapes; files, manifests, settings, commands
and messages differ in what they declare, not in how it is read.

**One name for one thing.** A thing has the same word in a type, a field, a
file, a command and the glossary. A field that holds an id is called
`<thing>Id`, whichever role it plays (`leaderId`, `parentId`); a field called
`page` holds a page. A name never says less or more than the thing is.

**References go one way.** A thing refers to another by id. The one that is
referred to does not know who does.

## Pages and panes

A **page** is something a person can look at: a terminal, an Editor window, a
browser tab, an Agent's conversation. A **pane** is a rectangle of the
arrangement. Neither is made of the other.

```ts
interface Page {
  readonly id: PageId;
  readonly content: PageContent;
}
type PageContent =
  | { readonly kind: "terminal"; readonly ptyId: PtyId }
  | { readonly kind: "agent"; readonly agentId: AgentId }
  | { readonly kind: "leader" }
  | { readonly kind: "editor" }
  | { readonly kind: "browser" }
  | { readonly kind: "extension"; readonly extension: ExtensionKey }
  | { readonly kind: "group" }
  | { readonly kind: "board" };

interface Pane {
  readonly id: PaneId;
  readonly pageId: PageId;
  /** What it was opened over, the last one first shown again. */
  readonly coveredIds: readonly PageId[];
}
```

A Workspace has `pages`, each under its id, and a `layout`. The layout is
tabs, splits and panes, and knows a page by its id alone: its operations
(`split`, `move`, `cover`, `uncover`, `close`) are the same whatever a page is.
What a kind of page implies (it is shown once, it ends with its pane, the
browser's tabs share a strip) belongs to the Workspace, which knows both, and is
one table by kind. The page that shows whoever leads is a page of its own kind:
who leads is asked of the Workspace, and no page stands for "no Agent".

The process of a terminal or an Agent is a PTY with an id of its own. A page and
a PTY end separately, so neither borrows the other's id. A terminal's page holds
its PTY's; an Agent's PTY is found by whose it is (`PtySpec.owner`). An Editor
window and a browser tab are nothing beside their page: its id is theirs, and
their number is a label.

## What the Orchestrator keeps

A task, an escalation, a trouble and a gate each have an id and a `number`. The
number is their label: it counts up in the file, is what a person and an Agent
read and type, and is looked up once where it is typed. What refers to one of
them, in a file too, refers to its id.
