# The command line: decision records

Why the command line (`docs/keybindings.md` "The command line") and the
words of `devhub --tell` (`docs/devhub-cli.md` "Words") are as they are.
Append-only, the oldest first: a record is never edited to match a later
change; a later decision is a new record that names the one it changes. The
specifications say only what is, and name no record.

## What an argument is follows from its declared type, never from its text

2026-12-22. An argument that began with `{` or `[` was read as JSON before
anything looked at the command's declaration, so text that happened to
begin so was refused: `term type self "[ -f x ] && make"`,
`term wait self --text '[0-9]+ passed'`, `term keys self [`,
`pane tab rename "[WIP] …"`.
Arguments given apart were also read as if each were a typed line, so
`--text='\d+'` lost its backslash, `"-- comment"` lost its dashes and
`--cwd="it's"` was an unclosed quote. No command involved takes JSON at all.

**Decided: the declaration leads, the text follows.** A signature takes its
arguments one after another and says, for each, how a value of the declared
type is written: a list or an object is JSON, everything else is the text.
Two things only are still read from a word's shape, before any `--`: that
it is an option, and that it asks for help. Those are the one rule of every
verb's words (`model/argumentWords.ts`), and they are what lets a mistyped option
be refused instead of typed into a terminal; the refusal says that text goes
after `--`.

- **An option has no blank in its name**, for every verb of `--tell` and the
  browser's words, which share the rule: `"-- comment"` and
  `"--all of them"` are phrases, as `"-v is a flag"` already was. Before, a
  phrase that began with two dashes was refused as an option of that whole
  name.
- **The rule is the reader's, not a verb's.** An exception for `term type`
  would have left the same fault in every other text argument, and in the
  next command declared.
- **Where a value ends on a typed line is the declaration's too.** The line
  has to be cut into parts, and JSON has blanks in it. A first pass that
  groups brackets wherever they stand would still refuse `:term keys self [`
  as unclosed. So there is no pass of its own that cuts the line: each
  signature reads it, and one that wants a list reads to where the brackets
  balance.
- **The line's quoting is the line's.** A binding's `args` and a shell's
  words are already apart; quotes and backslashes in them are text.
- **A flag is given once.** The line used to take the last of two, as many
  shells' tools do, and `--tell` refused them. A tool's last one wins so
  that an alias can be overridden, and DevHub has no such layer: a line
  with two is a mistake, and what the first said would be lost in silence. One
  that takes several is declared so (`FlagParameter.many`) and is a list.
- **What it costs.** A command with one overload that takes a list and
  another that takes text at the same place would find `[1]` ambiguous, and
  is refused as any ambiguous line is. No command is declared so.

## After `--` a `-` is text, and a line is what it asks

2026-12-22. `term type self -- -` still read stdin, though `--` promises that
every word after it is text: whoever looked for the `-` looked at the words
once the `--` was gone. And whether a `pane` or `term` line only reads was
told by its first word, so `term --workspace w capture self` was classed as
an act.

**Decided: both are facts of the line as read, stated once.** The parameter
that may be piped in is declared so, and the reader, which is the one that
sees the `--`, says whether its `-` stood for the pipe. Whether a line only
reads is asked of the request it became. The parser, the class and the
service that runs the line ask the same reading, so none of them can take a
line for another's.

- **Keys are not piped in**, so `-` is the key either way.

## A verb of `--tell` is its card

2026-12-22. A verb of `devhub --tell` was written in seven places: its
command's type, its parser with its own list of flags, the list its noun is
refused with, `--help`'s text, its card (readers and class), the table of
which of its texts may be `-`, and the service. A flag added to one of them
and forgotten in another was found by a test, or by an Agent. `pane` and
`term` were declared once already, and read by the command line's reader.

**Decided: every verb is declared as they are, and read by the same walk.**
The card carries the signature; the reader, `--help` and the table of stdin
read the card.

- **The walk says what is wrong as data; the asker words it.** `:` stops at
  the first problem of a line, and says it as a typed line's. `--tell` names
  a wrong option before a missing positional, wherever they stand, in the
  words Agents have been told. One reader with one set of words would have
  changed either's.
- **`browser`'s verbs are verbs.** They had a parser, a usage and a stdin
  rule of their own behind one card, so none could say who runs it or what it
  takes where the others do. Each has its card, and a line whose second word
  makes it another act (`browser tabs new`) is another verb.
- **One signature per verb.** The `:` line resolves a line among several
  signatures and refuses with the nearest one's error. A verb of `--tell`
  with two forms (`agent goal <a> pause`, `agent goal <a> --text …`) says
  what it wants in a sentence of its own, so its forms are a rule of its
  function, not signatures to choose from.
- **An argument's type is a function that reads its text or refuses it**,
  not only a schema: `t12`, `%12` and `12` are one task, and each refusal
  has its own words. The schemas stay for what is typed as a value.
- **Rules between arguments stay code.** A notation for "this wants that"
  would be a small language with one user each. They are functions in
  `main/`, since some of them name what only `main/` has; the cards are in
  `model/`, which imports nothing above it.
- **A synopsis is made from the signature** (`model/verbForms.ts`). It was
  text on the card, since `--help` shows what a signature does not say: names
  a person knows (`<t>`, `<node>,...`) and what goes with what
  (`--primary | --secondary`). Two texts of one fact came apart all the same:
  words an argument may be stood in the synopsis alone, or in both and
  different. So an argument says what its value is called and which words it
  may be, and an entry says only how its arguments stand together (`form`),
  naming them: a name the verb does not take is an error, and nothing of an
  argument is spelled there but where one form shows it otherwise. It is typed
  functions of one printer, read by nobody but it: the rules between arguments
  are still the verb's code. A flag taken and not shown is declared so, with
  why (`unsaid`), as one that is gone and is answered with where it went; a
  test holds every other one to be in a form.
- **What a noun is refused with is made from the cards.** Its verbs were a
  sentence of their own, and three nouns offered verbs that were gone or left
  out ones that were there. The refusal lists them and gives each its
  synopsis: the whole `--help` is some hundred thousand characters, too much
  to be sent to for one form.
- **A word DevHub has no use for is refused, not ignored.** The caller, most
  often an Agent, takes "done" to mean all it said was done; a text left out
  in silence is found much later, or never.
- **Text is a flag's value, in the browser's words too.** `browser ask` alone
  took its text as bare words; it is `--text`, and bare words are refused
  with the line to write.
- **The compiler holds a card and its command together.** Where a verb's
  arguments by name are not its command, leaving out its function is an
  error. The commands' types are still written out, for what the service
  adds to them and for what each field means.
