# How a setting is declared: decision records

Why a setting of `settings.toml` is said once, and what derives from it.
Append-only, the oldest first: a record is never edited to match a later
change; a later decision is a new record that names the one it changes.
Paths without a prefix are under `apps/desktop/src/`.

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

1. **One declaration per key.** Each `[table]` of single values is a table
   in `model/configTables/`, and each of its keys a `setting(schema, {…})`:
   the schema (the one schema language, `model/schema.ts`), the default,
   what it means and an example for the reference, and its row's words. The
   type in `Config`, the defaults, the list of keys, the reading, the check
   of a save, the writing, the reference's entry and the row are derived.

2. **Two texts, both in the declaration.** `means` is written for an Agent
   editing the file, with what it needs to choose a value; `row` is written
   for the person looking at a form, where the control says most of it. One
   text for both would be too long for a row or too thin for an Agent.

3. **A retired key stays where it was declared.** Its declaration is
   replaced by what is said of it (`removed`, `moved`), in its table, so
   taking a setting away is one edit in one place, and the parser, the
   check and `/devhub-config` all refuse it by name.

4. **What is not a declaration.** The lists of things (profiles, actions,
   Workspace sources, themes, language servers, extensions, keys) have a
   reader each, because an entry of one is not a setting. A rule between
   two keys is a function with a name, called beside the check of the
   declarations. The schema language stays without rules of its own for
   either.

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

1. **A refusal beyond the schema is part of the declaration.** `refused` is
   the code of a value of the right kind that is out of bounds or not one of
   the enumeration's; `rule` is a function, for what no schema says; `kept`
   is what is kept of a value as written. They are functions of one value,
   in TypeScript: the schema language gets no patterns, no expressions.

2. **The row asks the declaration.** What is typed in a field is held to the
   declaration (`settledSetting`) and refused with the sentence a refused save
   says, unless the row has a better one of its own. A row's bounds are the
   schema's.

3. **The file's top level is one list.** `configTables/index.ts` lists each
   declared table and each part read by hand, once, in the order they are
   written; the known names, the defaults, the reading and the writing walk
   it. A part of that list nobody writes is a type error.

## 3. That a key opens something is said in its declaration (2026-12)

Changes where record 2 of `layout.md` keeps its lists ("A default that
cannot be read gives nothing", "A permission that cannot be read is at its
strictest"), not what they decide.

### What was decided

1. **`permission` is a field of the declaration**: the strictest value and
   the sentence that says it. `PERMISSIONS` in `model/config.ts`, which
   everything that closes a key reads, is gathered from the declarations; a
   line is written there by hand only for a key read by hand. The lists of
   default grants (`agent_access`) are one builder,
   `model/configTables/agentAccess.ts`, given a table's grants.

2. **A key may be unset.** A declaration without a `default` is of a key
   whose absence means something no value says (`[web] host`). It is absent
   from the values too, not `undefined` spelled out, and is left out of the
   file.

3. **The wire extends the declared tables.** `SettingsConfigWire` is
   `TablesConfig` and the parts read by hand, so a new key of a declared
   table reaches the window and comes back by being declared.

4. **An enumeration may have `true` and `false` among its words**
   (`mac_option_is_meta`), so the schema says what the file takes and no
   module repeats it.

## 4. Tables in tables, tables not written, lists of things (2026-12)

### What was decided

1. **A key of a declared table may be a table** (`[agents.claude]`): `keys`
   in place of a schema. A setting is then known by its path in the file,
   which is what the reader, the check, the permissions and the reference
   say of it.

2. **`sparse` is a fact of the table.** The tables most files have nothing
   to say in (`[claude]`, `[secrets]`, `[credentials]`, `[ssh]`) are written
   only as far as they differ from the defaults. The others are written
   whole, as before.

3. **A list of things in a declared table is declared too** (`[[ssh.keys]]`,
   `list(schema, {…})`): its entries' schema, and how one is refused. What
   the keys of an entry mean stays a section of the reference by hand, as
   for every list of things (record 1).

4. **A rule that names another table stays beside the check** (each of
   `[claude] accounts` is a profile of kind `claude`): a declaration sees
   one value.

5. **A row takes what is typed as the declaration takes it.** An empty field
   is an unset key where the key may be unset, a list's entries are divided
   by commas, and a number that must be whole says so in the field; a row
   says only what its own field adds (`trimmed`, `least`, `placeholder`).
   What the moment adds to a row (a help that depends on another value) is
   given where the row is placed.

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

1. **The page is sent `Config` and sends it back.** What crosses is the
   settings with the keys the file gives as plain text masked (`maskConfig`),
   nothing else. A part of the file the page draws nothing for comes back as
   it was sent, so nothing has to be remembered for it to survive a save.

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

1. **The row says it, by how an entry is added** (`add`, in the words of the
   thing added): the row is then the same list as a profile's arguments. A
   list without it (`ask_before_commands`) stays one field, its entries
   divided by commas: its order says nothing, and it is read at a glance.

2. **What the page can set, its help does not send to the file.** The order
   of `[claude] api_keys` was a sentence with the key's path in it, and is a
   list. The page still never holds a key: an entry is a reference, and what
   is not one is refused in the field with the forms a reference has.

## 7. A save changes the entries that changed (2026-12)

### The problem

A list whose entries have an `id` was matched by it, and any other list
(`[[keybindings]]`, `[[ssh.keys]]`, `[[orchestrator.timers]]`, an array over
several lines) was written again whole by every save, whatever had been
changed: its blocks went to the end of the file and the comments in it were
lost. An entry that left its defaults out had them written into it.

### What was decided

1. **Every list changes entry by entry, by one rule** (`align`,
   `tomlDocument.ts`). An entry with an `id` is the one of that `id`, one
   without is the one equal to it, and where as many went as came between two
   that stay, each of them changed. An entry that did not change is not
   touched, comments and blank lines included; one that moved takes its text
   with it.

2. **Whether an entry changed is asked of what it means.** The writer is told
   what the file says in the words a save uses (`meant`), so an entry that
   leaves its defaults out, or spells a value in another way, has not changed.

3. **An array on one line is written again as one line.** It has no comment
   or layout of its own to keep.

## 8. A refusal takes its words from the declarations (2026-12)

### The problem

The sentence that says what a value should have been was written by hand for
each code, and named keys and values. Keys had gone since (`[ssh] agent`, the
budget of `[claude]`), and the sentences still told the person to set them.

### What was decided

1. **A declared setting says what it takes** (`takes`, or its schema in
   words), and the sentence of a code is what the settings refused by that
   code say (`takenSentence`). A key's bounds and words are then in the
   sentence because they are in its declaration.

2. **A key that refuses by a `rule` names its code too** (`refused`), so that
   it is found by it.

3. **A sentence that stays written by hand has the key from its declaration**
   (`pathOf`, or the type of the entry's schema): it does not typecheck once
   the key is gone.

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

1. **One rule for the whole file, tables and lists alike**
   (`documentToWrite.ts`). A key is in the file after a save when it was in it
   before or when its value was changed. A value set back to its default keeps
   its key; a key that has no value any more goes. The value of a key that did
   not change stays as it was written.

2. **What a key left out reads as is asked of the reader.** The save states
   every key and takes out the ones the file reads the same without. A
   profile's `command` hangs on its `kind`, an action's place on the ones
   before it: neither is a rule the writer has to know, and a new default is
   none it has to be told.

3. **The document of the settings states every key.** `configDocument` is
   what two settings are compared by and what a save asks, never the text of a
   file; `sparse` is gone. In the diff of a changed file a key at its default
   and a key not written are the same as before, and an empty grant is `[]`
   on both sides.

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

1. **A key is found by the path it resolves to** (`bodiesOf`,
   `tomlDocument.ts`), through headings, dots, the braces of inline tables and
   the entries of lists. What becomes of a key is decided from its path alone,
   so there is no rule for dotted keys: only the last step, which puts the
   text on a line or between brackets, asks where the key is written.

2. **A new key is written as the ones beside it**: under the heading, with the
   same dots, or between the same braces, after the last of them.

3. **Everything between brackets changes entry by entry**, elements of an
   array and keys of an inline table alike, on one line or on several. A list
   or a table that is emptied keeps the comments that are on none of its
   entries. The last entry has a comma after it when the last one there had.

4. **An entry that moved keeps its text, changed or not.** One whose `id` is
   not there any more is the one that is most alike and went, if at least half
   of what the two say is the same: the Settings page can change the `id` of a
   profile and of a source.

5. **A list written `key = [ … ]` is a key**, and stays, empty, when its last
   entry goes. One written as `[[blocks]]` is its entries, and the key is
   written, empty, only where a file without it has some.

6. **A list with one entry stays a list.** The settings state one entry as a
   string where a key takes both (`in` of a keybinding); a list the person
   wrote keeps its brackets where the reader says that means the same.

## 11. What a save writes is read back first (2026-12)

### The problem

The writer keeps the person's text and changes what is in it, so it is not
simple, and a fault in it made a text that did not parse: an entry of a list
moved, and an entry of a list in it moved and changed too. A save of
`settings.toml` read its text before it wrote it, but not whether it said what
was asked for. `editor-settings.toml` and `secrets migrate` wrote whatever the
writer had made.

### What was decided

1. **The writer reads its own text back** (`readBack`, in
   `updateTomlDocument`, so whoever writes such a file has it). It must parse
   and say what was wanted, or there is no text to write: a refusal that says
   the file is as it was and names the keys to write by hand. The log has the
   paths that differ, never the values, which can be keys.

2. **An empty table may be missing.** A table that is only the dots of its
   keys goes with the last of them (record 10), and reads the same.

3. **A lost comment is said on the log and refuses nothing.** The change the
   person asked for is worth more than the comment. It is said when what the
   comment is on is still wanted, by the line and the path of that.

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
   file** (`keptEntries.ts`). DevHub takes what it leaves out off the
   document, states what the rest is to be (record 9), and makes the
   difference of those two on the file. An entry left out is in neither, so it
   stays as it is written, one in a list after the entry it was after. It is
   still said, with its key and why, in Settings ▸ 詳細, and in a notice once
   for each such state of the file; it stops nothing.

2. **A wrong value is replaced by the one the person sets.** Setting the key
   is what puts it right; the value stands where the wrong one stood. A
   permission that cannot be read is in force at its strictest and stays in
   the file as written until it is set or deleted: a save of something else
   does not write the strictest value down as if it had been chosen. Choosing
   it does, also when the value chosen is the one in force: a control says
   nothing when it is given the value it shows, so the entry's row says the
   value in force and has a button that writes it in place of the wrong one.

   **Only a value is replaced.** Where more than a value stands (a table or a
   list with something in it: the `[keybindings]` table from before bindings
   were a list), a setting made there would lose what the person wrote. That
   write is refused; it names the entry and says to move what is wanted and
   delete the rest in 詳細. Every other write goes through. A list of values
   where the key takes a list of values is the one value of that key.

3. **An entry that is removed goes with everything written in it**: a
   profile's retired key goes with the profile.

4. **A reset of a screen takes out what is left out of its settings.** After
   a reset a screen has what DevHub comes with, and nothing of it is said to
   be wrong. The question before it names what goes, with what is written
   there where it is more than a value, and each thing the person made (a
   profile, a source, an action, an extension), which no default stands in for.
   What belongs to no screen (a table
   DevHub does not know) stays.

5. **What can be deleted is deleted in Settings**, by the write every save
   is. One key DevHub does not know, every key of one retired
   kind at once, or what stands where a key's value should, whose setting is
   then the default. A profile, a theme or an extension with something wrong
   in it is not offered: it has more in it than what is wrong. An unknown key
   in one is, and deleting the key brings the profile back.

   **It asks first where the person loses by it, and only there.** Where more
   than a value goes, the question shows what goes, a key given in plain text
   masked. Where a permission would then allow more than it does now (its
   default against the strictest value, in force while it cannot be read), it
   says what it is and what it becomes. The same is said before a reset, of
   every permission of the screen. Which value is the stricter is asked of the
   key's own declaration (its strictest value), not of a list of keys; of two
   values neither of which it is, and neither of which holds the other, the
   question is asked. A permission without a default declares what it allows
   unset.

6. **They are listed in Settings' 詳細, a row for each**, with why and
   what to do. Everywhere else one short notice says how many there are and
   leads there: the main window's at a start, the Settings window's, and what
   is said beside the language servers. It does not grow with the entries,
   can be put away, and is not said again in Settings once they were seen in
   詳細: a notice lies over the work, and over the switches at the
   page's right edge, and one that named each entry with its reason, standing
   until all were gone, would have been in the way at every start. The words
   have one source. A key DevHub does not know is no error: it has no
   effect in this version and can be deleted. A retired key says what its
   declaration says of it (record 8): where its setting is now, or why it
   went.

7. **What is asked for must itself be readable.** A write whose result has an
   entry left out that was not left out before is refused, naming it.

8. **Two things still refuse a write**: a file that does not read at all (not
   TOML, not UTF-8, a version DevHub does not know), because there is nothing
   to keep apart in it, and one that changed since it was read
   (`settings-reload.md`).

9. **The settings tree has the same rule by how it is made.** A write of
   `editor-settings.toml` (the person's or a Workspace's) names one key and
   changes that one in the document, so it never knew what the others are.
   `secrets migrate` replaces the values it moved and nothing else.

### What was not done

- **No migration, and no old names.** DevHub does not delete or rename a
  retired key by itself: the file is the person's, and the key is said until
  they delete it.
- **The old value is not kept in a comment** when a wrong one is replaced or
  deleted.

### What follows from it

- Of two entries with one `id` the first is used. When it is removed, the
  second is read from then on.
- One value where a table should be (`terminal = 5`) is one wrong value: the
  first setting made in it replaces it.

## 13. A field that is empty at its default says so in its row (2026-12)

### The problem

The rows of `[orchestrator]` were drawn one by one in the page, each with its
own words, its own rule and its own way back to the default: the field is
empty while the setting is at its default, shows it as what an empty field
stands for, and sets it when it is emptied. The rows drawn from declarations
could not say that, so the page kept a second way to draw a setting.

### What was decided

1. **`emptyAtDefault` is a word of the row.** The field of such a setting is
   one of text, whatever its value is (a number, a list).

2. **`[orchestrator]`'s single values are declared**
   (`model/configTables/orchestrator.ts`), and their rows are drawn as every
   other's. What stays drawn in the page is what is no single value (the
   purposes, the timers) and what another setting decides: the effort's first
   choice names the Agents' one, a board with a workflow is not taken away,
   the two hours of `auto_off` are not the same.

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

2. **The window sends the change, not the settings.** This key to this value,
   this entry of this list by its name (`model/settingsChange.ts`), which main
   makes to the newest settings, as it does DevHub's own writes. So a refused
   change holds up no other, and a change undoes nothing that was written
   meanwhile, by whomever.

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

1. **The whole file is one declaration** (`SETTINGS_FILE`,
   `model/configTables/index.ts`). What a key can be is one of five things: a
   setting; a table of declared keys; a table whose keys are names the person
   gives; a list of tables; a value with a reader of its own (a Project's
   workflows, whose keys hang on each other).

2. **One walk of it for each question** (`configTables/fileValues.ts`,
   `declare.ts`): what the file says (`readValue`), what of the settings a
   save would write is refused (`wrongIn`), how they are written
   (`documentOf`), what they are without the file (`defaultsOf`), which keys
   are retired and which open something. The reference of `/devhub-config` is
   a walk too (`configReference.ts`): its sections are the file's, in the
   file's order.

3. **A rule stands on what it is about.** One value's on its setting, one
   between keys on their table, one between entries on their list. It is held
   when the file is read and when it is saved. Only a rule between two parts
   of the file (a purpose names a profile) or one that is a save's alone (a
   key in plain text is kept, never added) is a function of `config.ts`.

4. **A default is said once.** The reference states it from the declaration,
   not in the sentence beside it.

### What follows from it

- A variable with a name that is none is refused under that name
  (`orchestrator.env.<name>`), not under its table: in `[orchestrator]` and in
  an extension's `secrets`, that variable is left out and the others are used.

## 16. The keyboard screen is the whole table (2026-12)

### The problem

キーボード listed DevHub's commands alone, each with its keys cut to one line
and the place of some by its name in the file (`pageHost`). The panes' keys,
the file tree's and the pickers' could be read and changed in the file only,
and a browser's key recorded there was bound everywhere.

### What was decided

1. **A row is a line of the table** (`keyLines`, `model/keybindings.ts`): a
   command with its arguments, bound or not. Every one is recorded, removed
   and put back by the same edit.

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
   neither file is opened, and `settings.set` writes neither. Trusted, both
   are read whole. Whether it is trusted not told counts as not.
2. **The lists are gone.** `personOnly` and `scope` in a manifest are
   read by nothing: an extension already published loads, and its row in
   Settings says that the key is not read;
   `person_only` in `settings.toml` is said once as no longer needed.
3. **It is said, with the way out.** That a file is not read is a fact, not
   an error: where the person sees it says which files, why, and leads to
   trusting the folder. It is the same trust as an Agent's folder has, with
   the same words, and no Agent can give it.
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

1. **Trust decides, not the server.** In a folder the person has not trusted
   no server of the Workspace's machine or container starts, whichever it
   is. A list of safe servers would be the list of keys again. The folder
   is the one the server is started for: a file of another repository, open
   in a trusted Workspace, needs that repository's trust when a server would
   start for it. One a running server led to (a library, by a jump) stays
   with that server, so nothing starts and nothing is asked.
2. **An extension's part counts when it can do the same**: it is given the
   folder and starts programs, by what its manifest declares. One that only
   reads and draws, and every `ui` part, is as before.
3. **Opening a file is not a question.** It opens and is highlighted at
   once; what waits is one quiet word in the status bar, with what is not
   read (record 17), since it is one trust and one press. No note is shown
   for servers alone: every new folder would have one. A key
   that asks a server answers with the same, and typing is never
   interrupted.
4. **Trusted, everything starts at once** for the documents that are open;
   not trusted any more, it stops.

### What was not chosen

- Starting a server with its risky features turned off: it is a list per
  server and per release, and a feature missing from it is taken in silence.
- Asking as the folder is opened: reading a file needs no answer.
