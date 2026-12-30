# How a setting is declared: decision records

Why a setting of `settings.toml` is said once, and why a save changes the file
as it does. How it works is said at the top of the modules named here, under
`apps/desktop/src/model/`. How a record is kept:
[README](../README.md#decision-records).

## 1. A setting is one declaration (2026-12)

### The problem

One key of `settings.toml` was written in about a dozen places: its type,
its default (twice), its name in the parser's list of keys, its reading, its
bounds, its writing, its entry in `/devhub-config`, its name and its mapping
there and back in the Settings window's wire, its row, and the row's bounds.
Each was right only as long as someone remembered the others. A test held
the reference to the parser; nothing held the row's bounds, the label or the
wire. The Editor's settings (`model/editorSettings.ts`) had shown the other
way: one declaration, and a new setting is a line.

### What was decided

1. **One declaration per key** (`configTables/declare.ts`), and everything else
   derived from it.

2. **Two texts, both in the declaration.** `means` is written for an Agent
   editing the file, with what it needs to choose a value; `row` is written
   for the person looking at a form, where the control says most of it. One
   text for both would be too long for a row or too thin for an Agent.

3. **A retired key stays where it was declared**, replaced by what is said of
   it, so taking a setting away is one edit in one place.

4. **What is not a declaration.** The lists of things (profiles, actions, …) had
   a reader each. _Overturned by record 15._ The schema language stays without
   rules of its own: a rule between two keys is a function with a name.

5. **The window's wire carries the table as it is.** The Settings page and
   the parser use one set of names, the file's. A second spelling of each
   key was two mappings to keep and nothing gained.

## 2. What a declaration says beside its schema (2026-12)

### The problem

`[general]` is switches and numbers with a least. `[appearance]` has what a
schema cannot say: a font family with its own grammar, a theme that is one
name or two, a code of its own for a value out of bounds, a value kept
trimmed. Its bounds were written in the parser, in the row, in the reference
and once more where the appearance goes to the panes, and the default margin
in two modules.

### What was decided

1. **A refusal beyond the schema is part of the declaration**, as functions of
   one value, in TypeScript: the schema language gets no patterns, no
   expressions.

2. **The row asks the declaration**: what is typed in a field is held to it, and
   refused with the sentence a refused save says.

3. **The file's top level is one list**, `configTables/index.ts`, which every
   walk uses. A part of it nobody writes is a type error.

## 3. That a key opens something is said in its declaration (2026-12)

Changes where record 2 of `layout.md` keeps its lists ("A default that
cannot be read gives nothing", "A permission that cannot be read is at its
strictest"), not what they decide.

### What was decided

1. **`permission` is a field of the declaration**, and the list everything that
   closes a key reads is gathered from it (`configPermissions.ts`).

2. **A key may be unset.** A declaration without a `default` is of a key whose
   absence means something no value says (`[web] host`).

3. **The wire extends the declared tables.** _Overturned by record 5._

4. **An enumeration may have `true` and `false` among its words**
   (`mac_option_is_meta`), so the schema says what the file takes and no
   module repeats it.

## 4. Tables in tables, tables not written, lists of things (2026-12)

### What was decided

1. **A key of a declared table may be a table** (`[agents.claude]`), so a
   setting is known by its path in the file.

2. **Some tables are written only as far as they differ** (`sparse`).
   _Overturned by record 9._

3. **A list of things in a declared table is declared too** (`[[ssh.keys]]`).

4. **A rule that names another table stays beside the check** (each of
   `[claude] accounts` is a profile of kind `claude`): a declaration sees
   one value.

5. **A row takes what is typed as the declaration takes it.** A row says only
   what its own field adds; what the moment adds to it is given where it is
   placed.

## 5. The Settings page edits the settings themselves (2026-12)

Changes record 3, point 3.

### The problem

With the tables declared, what was left of the wire was a copy of the lists
of things (profiles, actions, Workspace sources, themes, language servers,
extensions, `[orchestrator]`), member by member, in both directions. A member
someone forgot was lost at the next save from the page, whatever the page
had changed: `[[orchestrator.github.workflows…]]` and `default_workflow` were
deleted from the file that way.

### What was decided

1. **The page is sent `Config`**, with the keys the file gives as plain text
   masked, and nothing else, so nothing has to be remembered for a part it draws
   nothing for to survive a save. _What it sends back is a change (record 14)._

2. **The page edits the settings in their own terms.** A profile's
   description it empties is unset, not an empty string another module turns
   into unset.

3. **An action's place in the list is its order.** `order` is the file's way
   to say it and is read away: a member that repeats the position had to be
   renumbered wherever the list was changed.

4. **A board with a workflow is not taken away in the page.** The workflows
   are the file's; the field says that the board's comes out of the file
   first, where before the save took it out.

## 6. A list whose order is its meaning has a field for each entry (2026-12)

### What was decided

1. **The row says it, by how an entry is added** (`add`): it is then a list of
   fields. One whose order says nothing (`ask_before_commands`) stays one field,
   read at a glance.

2. **What the page can set, its help does not send to the file.** The order of
   `[claude] api_keys` was a sentence with the key's path in it, and is a list.
   The page still never holds a key: an entry is a reference.

## 7. A save changes the entries that changed (2026-12)

### The problem

A list whose entries have an `id` was matched by it, and any other list
(`[[keybindings]]`, `[[ssh.keys]]`, `[[orchestrator.timers]]`, an array over
several lines) was written again whole by every save, whatever had been
changed: its blocks went to the end of the file and the comments in it were
lost. An entry that left its defaults out had them written into it.

### What was decided

1. **Every list changes entry by entry, by one rule** (`tomlDocument.ts`): an
   entry that did not change is not touched, and one that moved takes its text
   with it.

2. **Whether an entry changed is asked of what it means**, so one that leaves
   its defaults out, or spells a value in another way, has not.

3. **An array on one line is written again as one line.** _Overturned by record 10._

## 8. A refusal takes its words from the declarations (2026-12)

### The problem

The sentence that says what a value should have been was written by hand for
each code, and named keys and values. Keys had gone since (`[ssh] agent`, the
budget of `[claude]`), and the sentences still told the person to set them.

### What was decided

1. **A declared setting says what it takes**, and the sentence of a code is made
   from what the settings refused by that code say.

2. **A sentence that stays written by hand has the key from its declaration**:
   it does not typecheck once the key is gone.

## 9. What the person left out stays left out (2026-12)

Changes record 4, point 2 (`sparse`), and record 7, point 2 (`meant`), and
what `settings-reload.md` says of the document two settings are compared by.

### The problem

A save wrote some tables whole, defaults included, and others (`sparse`) only
as far as they differed; an entry of a list was left as it was unless it
changed, and then got its defaults too. So what a save added to a file
depended on where the key was, and a file said values nobody had chosen: when
DevHub's default changed, it stayed the old one there. The first start wrote
every default for the same reason.

### What was decided

1. **One rule for the whole file, tables and lists alike**: what the person left
   out stays left out (`documentToWrite.ts`).

2. **What a key left out reads as is asked of the reader.** A profile's
   `command` hangs on its `kind`, an action's place on the ones before it:
   neither is a rule the writer has to know, and a new default is none it has to
   be told.

3. **The document of the settings states every key**: it is what two settings
   are compared by and what a save asks, never the text of a file.

4. **A list with defaults of its own is written whole once it changes.** With
   no `[[agent_profiles]]` in the file DevHub has its own four; an entry added
   in Settings has to name them, or they would be gone. Each is written with
   no more than it needs.

5. **The version is not a setting.** It says which DevHub's words the file is
   in, so the first save of a file of an earlier version writes this one's,
   whatever was changed.

6. **The first file has no setting in it**: the version, and a comment with
   what a person who opens it needs (what a key that is not there means, where
   the list of keys and defaults is, that `[[agent_profiles]]` takes the place
   of the defaults). It is written at all so that there is a file to open and
   to watch.

7. **A file with the defaults written out is left as it is.** Nothing tells a
   default DevHub wrote from one the person chose.

## 10. A save changes a value where it stands, however its key is written (2026-12)

Changes record 7, point 1 (which entry one whose `id` changed is) and point 3
(an array on one line), and what record 9 leaves of a list that is emptied.

### The problem

A key written with dots (`claude.model = "opus" # mine`) was found only by a
save that left it alone. One that changed it, or another key of its table,
took the line out and wrote a `[claude]` at the end of the file; its comment
was lost. An inline table and an array on one line were written again whole,
an empty inline table became a heading, and an entry of a list that had both
moved and changed, or got another `id`, was written anew, all without their
comments.

### What was decided

1. **A key is found by the path it resolves to**, however it is spelled, so
   there is no rule for dotted keys. The rules are at the top of
   `tomlDocument.ts`.

2. **Everything between brackets changes entry by entry too**, on one line or on
   several, and a list or a table that is emptied keeps the comments that are on
   none of its entries.

3. **An entry that moved keeps its text, changed or not.** One whose `id` is not
   there any more is the one that is most alike and went, since the Settings
   page can change the `id` of a profile and of a source.

4. **The spelling the person chose stays**: a list written `key = [ … ]` stays a
   key when it is emptied, and one with one entry stays a list.

## 11. What a save writes is read back first (2026-12)

### The problem

The writer keeps the person's text and changes what is in it, so it is not
simple, and a fault in it made a text that did not parse: an entry of a list
moved, and an entry of a list in it moved and changed too. A save of
`settings.toml` read its text before it wrote it, but not whether it said what
was asked for. `editor-settings.toml` and `secrets migrate` wrote whatever the
writer had made.

### What was decided

1. **The writer reads its own text back**, so whoever writes such a file has the
   check. It must parse and say what was wanted, or there is no text to write: a
   refusal that names the keys to write by hand. The log has the paths that
   differ, never the values, which can be keys.

2. **An empty table may be missing.** A table that is only the dots of its
   keys goes with the last of them (record 10), and reads the same.

3. **A lost comment is said on the log and refuses nothing.** The change the
   person asked for is worth more than the comment.

4. **It costs one more parse of the file**, about half a millisecond for a
   file with every default written out, of the 10 to 20 a save of the settings
   takes.

## 12. A write touches only what it changes: what DevHub does not use stays, and stops nothing (2026-12)

Adds to records 7, 9 and 10 what becomes of the entries DevHub leaves out
when it reads the file. Changes the last point of "A default that cannot be
read gives nothing" (`layout.md`, record 2): a save was refused while an entry
could not be read, so that the nothing in force was never written over what
the person wrote. It still never is (point 2), and the save is made.

### The problem

`settings.toml` is read entry by entry: one DevHub does not know, or whose
value it cannot read, is left out and said, and the rest is used. A write
compared the whole file with the settings DevHub ran on, which do not have
that entry, so it would have taken it for one that was removed. To lose
nothing, every write was refused until the person had edited the file by hand.

One old key was enough. DevHub's own Settings window had written such keys
(`appearance.sidebar_density`, since removed; `terminal.agent_access = "full"`,
since a list), so a person who updated could change no setting at all, for an
entry that had no effect.

### What was decided

1. **The change is what was asked for against what is used, never against the
   file** (`keptEntries.ts`). An entry left out is in neither, so it stays as it
   is written, and it stops nothing.

2. **A wrong value is replaced by the one the person sets.** Setting the key
   is what puts it right; the value stands where the wrong one stood. A
   permission that cannot be read is in force at its strictest and stays in
   the file as written until it is set or deleted: a save of something else
   does not write the strictest value down as if it had been chosen. Choosing
   it does, also when the value chosen is the one in force: a control says
   nothing when it is given the value it shows, so the entry's row says the
   value in force and has a button that writes it in place of the wrong one.

   **Only a value is replaced.** Where more than a value stands (the
   `[keybindings]` table from before bindings were a list), a setting made there
   would lose what the person wrote, so that write alone is refused, naming the
   entry.

3. **An entry that is removed goes with everything written in it**: a
   profile's retired key goes with the profile.

4. **A reset of a screen takes out what is left out of its settings**, or it
   would still be said to be wrong. The question before it names what goes, and
   each thing the person made, which no default stands in for
   (`settingsGone.ts`). What belongs to no screen stays.

5. **What can be deleted is deleted in Settings.** A profile, a theme or an
   extension with something wrong in it is not offered: it has more in it than
   what is wrong. An unknown key in one is, and deleting the key brings the
   profile back.

   **It asks first where the person loses by it, and only there**: where more
   than a value goes, and where a permission would then allow more than it does
   now, its default against the strictest value in force. Which value is the
   stricter is asked of the key's own declaration, not of a list of keys, and
   where nothing says, the question is asked (`loosenedBy`,
   `configPermissions.ts`).

6. **They are listed in Settings' 詳細, a row for each.** Everywhere else one
   short notice says how many there are and leads there, and it is not said
   again once they were seen: a notice lies over the work, and one that named
   each entry with its reason, standing until all were gone, would have been in
   the way at every start. A key DevHub does not know is no error: it has no
   effect.

7. **What is asked for must itself be readable.** A write whose result has an
   entry left out that was not left out before is refused, naming it.

8. **Two things still refuse a write**: a file that does not read at all (not
   TOML, not UTF-8, a version DevHub does not know), because there is nothing
   to keep apart in it, and one that changed since it was read
   (`settings-reload.md`).

9. **The settings tree has the same rule by how it is made**: a write of
   `editor-settings.toml` names one key and changes that one.

### What was not done

- **No migration, and no old names.** DevHub does not delete or rename a
  retired key by itself: the file is the person's, and the key is said until
  they delete it.
- **The old value is not kept in a comment** when a wrong one is replaced or
  deleted.

## 13. A field that is empty at its default says so in its row (2026-12)

### The problem

The rows of `[orchestrator]` were drawn one by one in the page, each with its
own words, its own rule and its own way back to the default: the field is
empty while the setting is at its default, shows it as what an empty field
stands for, and sets it when it is emptied. The rows drawn from declarations
could not say that, so the page kept a second way to draw a setting.

### What was decided

1. **`emptyAtDefault` is a word of the row.**

2. **`[orchestrator]`'s single values are declared**, and their rows are drawn
   as every other's. What stays drawn in the page is what is no single value and
   what another setting decides.

## 14. A refused change is put back, and holds up no other (2026-12)

### The problem

A change made in the Settings window is saved as it is made, and what was sent
was the whole of the settings. One that main refused stayed on the screen and
in what was sent, so every later change, on every page, was refused with it:
each control showed its new value and none reached the file.

### What was decided

1. **What a control shows is what is in force.** A refused change is put
   back, whatever it was refused for, and says why in its row and in the
   page's notice.

2. **The window sends the change, not the settings** (`settingsChange.ts`), and
   main makes it to the newest settings, as it does DevHub's own writes. So a
   refused change holds up no other, and a change undoes nothing that was
   written meanwhile, by whomever.

### What was not chosen

- Sending the whole settings over the revision they were drafted from, and
  merging in the window what changed meanwhile: each case missed there was a
  change lost without a word.
- Keeping the refused value on the screen: the later changes would be sent
  without what the screen shows, and the screen would say something no part
  of DevHub does.

## 15. Every key of the file is declared, and one walk reads, checks, writes and lists them (2026-12)

### The problem

The tables whose keys are single values were declared (record 1). The parts
with names, lists or an order of their own (the themes, `[editor]`, the
extensions, the key bindings, the workspace sources, `[orchestrator]`, the
actions, the profiles) had a reader, a check, a writer, a list of their keys,
their defaults and an entry in the reference, each written by hand in another
place. A key added to one of the six and not to the others was found by a test
or by the person.

### What was decided

1. **The whole file is one declaration** (`configTables/index.ts`), of five
   kinds of key: a setting; a table of declared keys; a table whose keys are
   names the person gives; a list of tables; a value with a reader of its own (a
   Project's workflows, whose keys hang on each other).

2. **One walk of it for each question** (`configTables/fileValues.ts`,
   `declare.ts`), the reference of `/devhub-config` among them
   (`configReference.ts`).

3. **A rule stands on what it is about.** One value's on its setting, one
   between keys on their table, one between entries on their list, held when the
   file is read and when it is saved. Only a rule between two parts of the file,
   or one that is a save's alone, is a function of `config.ts`.

4. **A default is said once.** The reference states it from the declaration,
   not in the sentence beside it.

## 16. The keyboard screen is the whole table (2026-12)

### The problem

キーボード listed DevHub's commands alone, each with its keys cut to one line
and the place of some by its name in the file (`pageHost`). The panes' keys,
the file tree's and the pickers' could be read and changed in the file only,
and a browser's key recorded there was bound everywhere.

### What was decided

1. **A row is a line of the table** ([keybindings.md](../keybindings.md)): a
   command with its arguments, bound or not.

2. **A line's keys are recorded where its own are**, and it stands under that
   place's name in Japanese. A key bound elsewhere says where.

3. **What the Editor's modes ship is not listed.** Those keys are its
   registry's, which the Settings window does not have; the screen says so and
   where they are written.

## 17. A repository's settings are read only in a trusted folder (2026-12)

### The problem

A Workspace's own files (`.vscode/settings.json`,
`.devhub/editor-settings.toml`) were read in every folder, and lists said
which keys an untrusted one could not set: DevHub's, each extension's
(`personOnly`, `scope: "person"`), and the person's own (`person_only`).
What a key does is a server's to decide and changes with its releases, so
such a list is never whole, and a key missing from it is taken in silence. It
also asked the person and every extension's author to know each server.

### What was decided

1. **Trust decides, not the key.** In a folder the person has not trusted,
   neither file is opened or written; trusted, both are read whole
   ([language-servers.md](../language-servers.md), "The settings tree"). Whether
   it is trusted not told counts as not.
2. **The lists are gone**, `personOnly` and `scope` in a manifest and
   `person_only` in `settings.toml`: they are read by nothing, which is said.
3. **It is said, with the way out**, as a fact and not an error. It is the same
   trust as an Agent's folder has, with the same words, and no Agent can give
   it.
4. **A change of trust takes effect at once, both ways**, and starts the
   Workspace's servers again, since some settings are taken only as a server
   starts.

### What was not chosen

- Reading an untrusted folder's files for the keys known to be harmless
  (a list again, turned round): it is as incomplete, and the person would
  not know which half of a file is in force.
- Asking at once as a folder is opened: a folder with no such file has
  nothing to ask about, and a question before the first line is read is
  answered without reading it.

### What this does not decide

A language server can run a project's own code with no setting at all (its
build scripts, its plugins). Whether servers start in an untrusted folder is
another question.

A repository's git configuration follows the same rule by its own means
(`docs/agent-gui.md`, "DevHub's own git in a folder not trusted"): git has to
read the file to work at all, so what is left out is the programs it names.

## 18. No language server starts in a folder that is not trusted (2026-12)

### The problem

Record 17 kept a folder's own files from saying how a server runs. It left
open what a server does by itself: many run code of the project they are
started in, with no setting at all. Which do, and when, is theirs to decide
and changes with their releases.

### What was decided

1. **Trust decides, not the server.** In a folder the person has not trusted no
   server of the Workspace's machine or container starts, whichever it is. A
   list of safe servers would be the list of keys again. A file of another
   repository, open in a trusted Workspace, needs that repository's trust when a
   server would start for it ([language-servers.md](../language-servers.md),
   "The settings tree").
2. **An extension's part counts when it can do the same**
   ([extensions.md](../extensions.md), "Activation and processes").
3. **Opening a file is not a question.** What waits is one quiet word in the
   status bar, with what is not read (record 17), since it is one trust and one
   press. No note is shown for servers alone: every new folder would have one.
4. **Trusted, everything starts at once** for the documents that are open;
   not trusted any more, it stops.

### What was not chosen

- Starting a server with its risky features turned off: it is a list per
  server and per release, and a feature missing from it is taken in silence.
- Asking as the folder is opened: reading a file needs no answer.
