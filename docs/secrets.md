# Secrets

A secret's value (an API key, a token) is never written in a setting. A
setting names it by a **secret reference**, and DevHub reads the value at the
moment it is used, in its own process, and hands it on without putting it on
a command line, in a log or on a page. The decisions behind this are in
`docs/decisions/secrets.md`; this page says what DevHub does now.

## References

A reference is one of two forms, parsed in one place
(`apps/desktop/src/model/secretRef.ts`):

| form                                      | where the value is                       |
| ----------------------------------------- | ---------------------------------------- |
| `devhub://<namespace>/<name>`             | DevHub's own store (below)               |
| `op://<vault>/<item>[/<section>]/<field>` | 1Password, through your `op` CLI (below) |

What a namespace and a name may be is `SECRET_NAME`'s
(`apps/desktop/src/model/secretRef.ts`). A namespace groups secrets as you like
(`devhub://work/…`, `devhub://personal/…`); `local` is where `secrets migrate`
puts what was stored before references.

The settings that take a reference, and only those:

| setting                         | what it is                                                     |
| ------------------------------- | -------------------------------------------------------------- |
| `[claude] api_keys`             | the Anthropic API keys, in order (`docs/claude-billing.md`)    |
| `[[agent_profiles]] secret_env` | `{ VARIABLE = "<reference>" }`: variables of the profile's CLI |
| `[orchestrator] secret_env`     | the same, for every Orchestrator session                       |
| `[extensions."o/r"] secrets`    | `{ slot = "<reference>" }`: an extension's declared slots      |
| `[secrets] for_agents`          | references an Agent may ask DevHub to use (below)              |
| `[secrets] remember_until_quit` | sources whose values are kept in memory until DevHub quits     |
| `[credentials] sources`         | where logins are found (`devhub://<ns>`, `op://<vault>`)       |
| `[[ssh.keys]] key`              | a private key's contents ("SSH", below)                        |
| `[[ssh.keys]] passphrase`       | a private key's passphrase                                     |

`env` and `args` stay plain text, and no key goes in them (["A key in plain
text"](#a-key-in-plain-text)). A setting that is not a reference where one is
expected is refused by name (`invalid_secret_reference`), with the form to
write. So is a variable that is in both `env` and `secret_env`
(`model/configTables/names.ts`).

`devhub --tell secrets refs` lists every reference the settings make, each
with the settings that name it. It reads no value.

### A key in plain text

A profile's `env` and `args`, and `[orchestrator] env`, are plain text in
`settings.toml` and on every launch's command line, so a key there is refused.
DevHub takes for a key a variable with a value whose name, in any letter case,
ends in `_KEY`, `_APIKEY`, `_TOKEN`, `_SECRET`, `_PASSWORD`, `_PASSWD`,
`_CREDENTIAL` or `_CREDENTIALS` (but not `CACHE_KEY`, `FOREIGN_KEY`, `HOT_KEY`,
`IDEMPOTENCY_KEY`, `PARTITION_KEY`, `PUBLIC_KEY`, `SORT_KEY`, `BOS_TOKEN`,
`CLS_TOKEN`, `CONTINUATION_TOKEN`, `END_TOKEN`, `EOS_TOKEN`, `MASK_TOKEN`,
`MAX_TOKEN`, `NEXT_TOKEN`, `PAD_TOKEN`, `PAGE_TOKEN`, `SEP_TOKEN`, `SKIP_TOKEN`,
`START_TOKEN`, `UNK_TOKEN`, `NO_SECRET` or `APPLICATION_CREDENTIALS`), is one of
those words alone (such as `KEY`), or is `AWS_BEARER_TOKEN_BEDROCK` or
`GITHUB_PAT`; and the argument `--api-key` or `--token`. A name in camelCase or
run together (`openaiApiKey`, `MYAPIKEY`) is not seen as a key's, so keep every
key in `secret_env`. An empty value is fine: it takes away a key the CLI would
inherit.

Settings does not save such a value. A profile the file already gives one is not
started, and a notice says which and to move it to `secret_env`; the rest of the
settings work. Settings shows the value as `（settings.toml に書いたまま）`, never
sends it to its window, keeps it as written when left alone, and refuses anything
typed in its place.

## `[secrets]`

```toml
[secrets]
for_agents = ["devhub://local/github-token"]
remember_until_quit = ["devhub://work"]
```

- `for_agents`: the references an Agent may ask DevHub to use on its own
  request: `browser fill-secret` and `secrets exec` (below) use only these.
  What you configured yourself (an API key, a profile's `secret_env`, an
  extension's slot) needs no entry. A login needs none either:
  `[credentials]` finds it.
- `remember_until_quit`: sources (`devhub://<namespace>` or `op://<vault>`)
  whose values, once read, DevHub keeps until it quits; any other source is
  read again at each use. An approval of a use of one can be remembered too
  ("The questions"). A change of the store or of the settings drops both. For a
  1Password vault it is what keeps 1Password from asking at every use (below).

## DevHub's store

`devhub://` references are kept by DevHub itself
(`apps/desktop/src/main/secrets/secretStore.ts`), read, written and probed
only by DevHub's main process (on macOS, through `/usr/bin/security`, which
main runs):

- **macOS**: the login Keychain, one generic password per secret, its service
  the reference itself (`devhub://work/anthropic-api-key`), its account
  `devhub`. It goes through `/usr/bin/security`: written with the command on
  `security -i`'s stdin and the value hex-encoded, so the value is in no argv;
  read with `find-generic-password -g`; probed without `-g` (attributes only, no
  value, no prompt). `-g` prints a value of printable ASCII as `password:
"<text>"` and any other, one in Japanese or of several lines, as `password:
0x<hex>`, so what is read is what was stored, one that is itself hex digits
  too (`-w` prints the hex with nothing to tell it by). A value that is not
  UTF-8 text, or printed in a form DevHub does not know, is refused. How long a
  value may be is `COMMAND_BYTES`' (`security -i` cuts off a longer line and
  would store its beginning): a longer one is refused, and the one that is there
  stays. DevHub waits `PROMPT_WAIT_MS` for `security`, since macOS may be asking
  you meanwhile.
- **Elsewhere**: a file `<state>/secrets/<namespace>/<name>`, where
  `<state>` is the `devhub` directory under the app's user data. Each
  directory is 0700 and each file 0600, written as every file of DevHub's own
  is ([state-files.md](state-files.md)). A file anyone else can read is
  refused.

The store keeps a value from other accounts and out of what DevHub shows. It
does not hold off a program that runs as you: an Agent's own shell, where no
sandbox of its CLI's stops it, can read what your account can, past DevHub's
grants and questions. An Agent that must not reach a secret runs on a machine
without it.

Put a value in on the Settings window's シークレット page (below), or from a
terminal by piping it, never as an argument:

```sh
pbpaste | devhub --tell secrets set devhub://local/github-token   # macOS
devhub --tell secrets set devhub://local/github-token < token.txt
devhub --tell secrets list            # references only, never a value
devhub --tell secrets list work       # one namespace
devhub --tell secrets delete devhub://local/github-token
```

`set`, `list`, `delete`, `refs`, `migrate`, `logins`, `approve` and `log` are the
person's alone: an Agent that runs one is refused, and told to ask the person.

From the window, **シークレットを登録…** (`register_secret`) in the command line (`Cmd+Q
:`) opens the シークレット page at its form for a new one. Sentences DevHub shows the
person (Settings, a refused setting) name the page and the commands, not the
CLI.

### A file that cannot be read

What DevHub keeps of your secrets is never begun again empty, and never moved
or written over, when it is there and cannot be read. It stays as it is, and
what needs it is refused, saying which file, why, what does not work until it
can be read, and what to do.

- **A value's file** (not a regular file of your own, or one others can read):
  the secret is listed as registered, a use of it is refused, and so is a new
  value for it. Repair the file (0600), or remove the secret on the シークレット
  page and register it again.
- **`logins.json`, `ssh-passphrases.json`** (not JSON, or not their shape, a
  record whose reference is none of DevHub's store's among it), which say what
  the values are for: a notice says so when one is first met, and the
  シークレット page for as long as it is so. No login or remembered passphrase
  is used, added or removed meanwhile (an Agent's `logins` and its refusal give
  the reason), no record of one is changed, and the values stay in the store.
  ssh asks you for a passphrase it would have been given. Without `logins.json`
  the page removes no other value either, since it cannot tell which are logins'
  passwords; `devhub --tell secrets delete` still does. Everything else goes on.
  Both files are read at each use, so one repaired by hand is used from then on.

`secret-uses.json`, below, holds only times: one that cannot be read is set
aside to `secret-uses.json.corrupt`, said, and begun again.

A secret is removed value first, its record after: one the store does not take
away keeps the record of what it is for.

### What the Keychain does not tell

Only "there is no such item" is none. When the Keychain is locked, you cancel
what macOS asks, or it refuses, the secret may well be there: DevHub says that
it could not be read and why, in the Keychain's own words with `security`'s exit
code, never that it is not registered, and never offers to register it. Whether
a key can be read is kept `KEY_PROBE_TTL_MS` at most
(`main/agent/apiKeySource.ts`), so once the Keychain is unlocked the next use
reads it.

`security` ends with the low byte of the Keychain's status (its `main` returns
what the command did, `SecurityTool/macOS/security.c` in Apple's open-source
`Security`; the man page does not say so). The statuses are in `SecBase.h`, and
`security error <status>` prints what one means. Which of them
DevHub goes by, and its own words for those that `find-generic-password -g`
ends with in silence, are in
`apps/desktop/src/main/secrets/keychainStatus.ts`.

`security` ends with the code of "there is no such item" too when a search could
not be begun (no default keychain): the line it prints tells that apart. A
search that failed on its way ends with it and nothing to tell it by, and counts
as none.

## The Settings page

**シークレット** in the Settings window lists what DevHub remembers for you,
and is where you register, replace and remove it
(`apps/desktop/src/main/secrets/secretDesk.ts`,
`apps/desktop/src/settings/SecretsSection.tsx`). It lists, in this order:

- **未登録**: a reference the settings name, or an Agent was opened with, that
  has no value; and Claude's API key while `[claude] api_keys` names none.
- **API キーなど**: every other value of DevHub's store.
- **ログイン**: a password for a site or an ssh host ("Logins in the browser",
  "SSH").
- **SSH の鍵のパスフレーズ**: the remembered ones ("SSH").
- **1Password**: each `op://` reference the settings name, and each vault of
  `[credentials] sources`. They are shown and not edited: 1Password is where
  they change. A vault's logins are not listed, since reading them would make
  1Password ask you to unlock it.

The list names each by what it is called and whose it is (a variable and its
profile, a site and its user ID, a key file). Selected, it says each place
that uses it, or why nothing does, and when it was last used, where that is
known: the one resolver (below) writes the time of each use to
`<state>/secret-uses.json`, by reference. It never says a value, nor how long
one is. What is chosen for a place that uses a secret (which references
`api_keys` names, say: Settings ▸ 一般) is not edited here, but for one case:
Claude's API key, registered here while `api_keys` is empty, is named there
too, because nothing would use it otherwise.

- **Registering and replacing** is one masked field. A value of several lines
  (a private key) is pasted, and held as it is.
- **Removing** asks first, saying what stops working. The settings keep the
  reference, so registering a value again brings it back.
- **There is no way to show a value**, and the page says why: DevHub gives a
  stored value back to no page, so a shared screen, an extension or an Agent
  that reads the screen gets none. A value nobody remembers is made again where
  it was issued, and replaced.

The value goes from the field to main once, over the Settings window's own
IPC (another page that asks is refused), and is not kept in the page: the
field is outside the page's state and is emptied once main has it. What main
sends the page has no value in it (`ipc/secrets.ts`). The phone has none of
this.

**When something needs a value that is not registered**, one notice says
which, by what it is for, and what stands still until it is there, with
**シークレットを登録…**: it opens the page at that row, the keyboard in its
field. Saved, what you had asked for (opening an Agent, going on with the API)
goes on by itself, and a window opened for this closes. Every such place is
this one way (`SecretDesk`): the resolver says a missing reference to it, and
a surface with a button of its own (the Usage popup's API bar, the 5-hour
limit's question, Claude's API key in 一般) opens the page through it. There
is one notice per reference for as long as it is missing, whoever met it. Put
away, or the page left without saving, nothing is waiting any more. An Agent
that meets it reads the same in words, and to ask you to register it on that
page: it is told not to ask for the value.

## Where a value goes

The one resolver (`apps/desktop/src/main/secrets/resolver.ts`) turns a
reference into a value at the moment of use: an Agent's start (each
variable of its profile's `secret_env`, and a Claude Agent's API key while it
is on the key), an extension's `secrets.get`. A reference with no value is refused,
naming the page it is registered on (above; or, for a
`devhub://local/<name>` whose item is still in the store under its bare name,
`secrets migrate`, which moves it); an `op://` reference is read from
1Password (below), and refused with 1Password's reason when it cannot be.

The value is a `SecretValue` (`secretValue.ts`): every way of printing it
(`String`, a template, `JSON.stringify`, `util.inspect`) gives its mask, and
it crosses no IPC (structured clone copies no private field, so it arrives
as `{}`). The one read is `reveal(use)`, called only where a value leaves
for a program, an extension, a page's field, ssh or DevHub's store. What the
person types, pipes in or imports is one too, from where main is given it.

**Delivery to a program.** A program DevHub starts with a profile (an Agent's
CLI, a quick answer, a session listing, a usage reader) gets each value, and a
Claude Agent's CLI its API key, in a file of DevHub's own on the machine it runs
on: `~/.devhub/secrets/<slot>.<VARIABLE>`, 0600 in a 0700 directory, written
over the connection's stdin on a host. A few lines of shell in front of the
program read it into its variable and delete the file just before the program
starts. So the value is on that machine's disk only from its write until the
start reads it. A file a start never read (the start failed before it) is
removed by the next placement on that machine once it is `SWEEP_MINUTES` old. A
GUI Agent's host reads its files at the same paths at every start of its CLI, so
DevHub places them again before each start.

This `~/.devhub/secrets` directory is the delivery's, not the store's: on
Linux the store is under the app's user data (above).

**Extensions** get their declared slots through the broker
(`docs/extensions.md`, "Secrets"): `secrets.get` resolves the slot's
reference; `secrets.set` writes only a `devhub://` slot.

## 1Password

`op://` references and the logins of an `op://<vault>` source are read through
**your own 1Password CLI**, `op`, with its 1Password app integration
(`apps/desktop/src/main/secrets/sources/op.ts`). DevHub does not carry `op`:
install it (`brew install 1password-cli` on macOS) and turn on **Settings >
Developer > Integrate with 1Password CLI** in the 1Password app. DevHub finds it
as it finds your git: `[runtimes] op` (a name is looked up on the PATH of the
login shell DevHub imports at start; an absolute path otherwise), shown with
where it was found under Settings > 詳細 > プログラム.

```toml
[runtimes]
op = "/opt/homebrew/bin/op"   # only when it is not on the login PATH
```

What DevHub runs, and nothing else:

| for                     | `op` is run as                                                  |
| ----------------------- | --------------------------------------------------------------- |
| a value                 | `op read --no-newline <reference>`                              |
| the logins of a vault   | `op item list --categories Login --vault=<vault> --format json` |
| a login's one-time code | `op item get <item id> --vault=<vault> --otp`                   |

Its arguments are a reference, a vault's name or an item's id, never a value;
the value comes back on its stdout into main. Its stdin is closed, so `op` never
waits at a question on a terminal. One `op` runs at a time, so 1Password never
asks twice at once, and one that has not answered in `PROMPT_WAIT_MS` (a
1Password prompt nobody answered) is stopped and refused.

**Which account.** `op` chooses, by its own rule: `OP_ACCOUNT` in DevHub's
environment (export it in your login shell's profile and restart DevHub),
else its default account. When `op` cannot choose among several, the use is
refused, saying so.

**Logins from 1Password.** `[credentials] sources = ["op://Private"]` makes
that vault's Login items candidates: an item whose website matches the page
("Matching", below; a website
written without a scheme is `https`). Its username is the user id,
its tags are the hints, its title is shown with them. The password is read
as `op://<vault>/<item id>/password` only after the person approves the
fill.

**One-time codes.** A 1Password item may hold one; whether it does is not in the
item list, so the approval of a 1Password login says the code is filled with it
if the item has one. `fill-login` fills it too when the page has a code field
(`autocomplete="one-time-code"`); otherwise `fill-login --otp` does ("The
Agent's verbs", below). The code is read from 1Password each time it is filled,
never kept, so each may ask. An item without one is said, and the password stays
filled.

**How often 1Password asks.** 1Password decides when it asks you (Touch
ID): its CLI integration authorizes a terminal session, and DevHub's main
process has no terminal, so each `op` it runs may ask. DevHub reduces how
often it runs `op`:

- A source in `[secrets] remember_until_quit` keeps each value, once read,
  until DevHub quits, and a vault's item list too: one prompt per reference
  and one per vault per run. Any other source runs `op` at every use: an
  Agent's start, a fill, a `secrets exec`, and every start of a program
  DevHub runs with a profile's `secret_env` in the background (a usage
  reader, a session listing, a GUI Agent's CLI at each of its starts), so a
  profile whose `secret_env` names `op://` without its vault in
  `remember_until_quit` makes 1Password ask again and again.
- Whether an `op://` reference can be read is never asked of `op` (it would
  prompt): the API key's "can it be read" (`docs/claude-billing.md`) counts
  it readable until reading it fails in this run. From then on it is one that
  could not be read, with 1Password's reason, as a locked Keychain's is: never
  one that is not registered. That stands until the person presses **再試行**
  where it is said, which reads it once more, or a secret or the settings
  change; DevHub never asks 1Password for it again by itself.

A fill or a program run with a 1Password value is therefore approved twice
when 1Password asks: in DevHub's question (the Agent, the page or command)
and in 1Password's own.

**Refusals**, each complete on its own, in the words an Agent passes on:
`op` not found (what to install, the integration to turn on, `[runtimes]
op`); not signed in or the integration off (open and unlock the 1Password
app, turn the integration on); item, vault or field not found (fix the
reference or the item; retrying changes nothing); 1Password's prompt
declined or not answered (do not repeat it); several accounts
(`OP_ACCOUNT`); anything else, with what `op` said. `op`'s words are matched
loosely and always quoted, so a form DevHub does not know still says what
happened.

### What to verify on a Mac

None of this has been run against a real 1Password yet. On a Mac with the
1Password app and `op`:

- whether `op` run from DevHub's main process (no terminal) asks 1Password's
  approval at every call, once per DevHub run, or once per some idle window, and
  whether it still would run by the process host, which gives each program a
  session of its own (until that is known, `op` alone of such programs is
  started by main); and that `remember_until_quit` with a vault brings a fill,
  an Agent's start and `secrets exec` down to one prompt per reference;
- the JSON of `op item list --categories Login --format json`: that `urls[].href`,
  `additional_information` (the username) and `tags` are there, without
  `--long` or another flag;
- that `op read op://<vault>/<item id>/password` reads a Login item's
  password, and that a vault named with spaces works as `--vault=<name>`;
- `op item get <id> --vault=<vault> --otp`: its output, and what it says for
  an item with no one-time password;
- the stderr words for: not signed in, the app locked, the integration
  off, the app not running, a prompt dismissed or timed out, an item, vault
  or field not found, several accounts (and that `OP_ACCOUNT` from the
  imported login environment chooses one);
- that `op` never waits on a closed stdin (a sign-in question), and how long
  a prompt waits before `op` gives up on its own;
- the names of the 1Password app's settings the refusals point to (above, in
  English), in the Japanese the refusals give them.

## Masking

Every value read for use, typed, piped in, set by an extension or imported
(those DevHub's are compared with too) is added to main's one set
(`apps/desktop/src/main/secrets/handedOut.ts`) as it becomes a `SecretValue`,
a login's one-time code as any other, and stays in it until DevHub quits.
Whatever leaves main for a reader goes through its `masked`
(`model/redactions.ts`) as a whole, never field by field, so a field added to
an answer or an error cannot be forgotten:

- each answer and refusal of `devhub --tell`, and a failure of any other
  request of the `devhub` command;
- the browser: what a script reads, each message of the CDP endpoint, each
  line of the logs of what Agents did (`browser-audit.jsonl`,
  `credentials-audit.jsonl`);
- a failed request's words on their way to a page;
- a notice: on the screen, in the history, in the journal and in what
  詳細をコピー copies;
- each line of main's console and log file, and the box DevHub ends on.

One answer is not masked: `secrets askpass`'s, which is the value (below,
"SSH"). The extension host's broker keeps its own set, of the values it
handed out, and masks its call log and the errors it relays with it.

The mask is `●●●● (<n> 文字)`: it says only the length. A value is matched as
it is and URL-encoded (`%20` and `+`), as a JSON string's inside, in base64
and in hex; longest first.

What it cannot find: a value the program transformed in any other way (a part of
it, a hash, another encoding, a value spread over several writes). A value
shorter than `MIN_MASKED` is not masked, so DevHub's store takes none that
short, whoever gives it (the シークレット page, `secrets set`, an extension's
`secrets.set`), but for a login's password, whose length is its site's. A value
given to an Agent's own environment is the Agent's: its own shell can print it,
and that output does not pass through DevHub. Masking stops accidents; it does
not stop a program that means to pass a value on.

## Logins in the browser

An Agent signs in to a page without ever holding the password: it chooses a
login by its user id, DevHub fills the page's fields from main, and the
person approves each fill.

```toml
[credentials]
sources = ["devhub://web"]   # the default
```

`sources` lists where logins are found, in order: `devhub://<namespace>` is
DevHub's own entries whose reference is in that namespace, `op://<vault>` is
that vault's Login items in 1Password ("1Password", above). A source that
cannot be read is said in the Agent's `logins` and in its refusal, with
the reason. Your own entries are added, given another password and removed on
the シークレット page (above), or with the commands below, which also change an
entry's origins, user id and hints: the record (origins,
user id, hints) in `<state>/logins.json` (0600), the password in DevHub's
store at the entry's reference. User ids and hints are not secret: they are
what an Agent chooses by.

```sh
devhub --tell secrets logins add devhub://web/example-admin \
  --origin https://console.example.com --user alice@example.com \
  --hint "admin, for the staging console" < password.txt
devhub --tell secrets logins edit devhub://web/example-admin --user bob@example.com
devhub --tell secrets logins edit devhub://web/example-admin --password < new.txt
devhub --tell secrets logins list [--origin https://console.example.com]
devhub --tell secrets logins remove devhub://web/example-admin
```

None of these prints a password. `add` never writes over a value that is there:
a secret at that reference with no login's record is refused, and stays. It
warns when the reference's namespace is not in `sources` (an Agent would not
find it), with the line to add. `edit --origin` and `--hint` replace the lists;
`--no-hints` empties them. `remove` deletes the record and its password.

**Matching.** A login is the page's when one of its origins is the page's
origin, or another origin of the same registrable domain (by the public
suffix list, private suffixes included: `alice.github.io` is not
`bob.github.io`). The exact origin is listed first. The same host on another
port is another site. An `https` login is never offered to an `http` page of
the same site: the Agent is told to open the page over `https`.

**The grant.** 「ログイン情報を入力する」 (`fill_logins`) is one of an Agent's
browser grants (`docs/browser.md`, "What an Agent may do"), off by default.
Without it, `logins`, `fill-login` and `fill-secret` are refused, each saying it
is off and how it is turned on.

**The Agent's verbs** (`docs/browser.md`):

- `browser logins`: the current tab's logins, as user id, hints, source and
  whether the origin is exact. No secret.
- `browser fill-login [--user <id>] [--username-ref eN] [--password-ref eN]`:
  fills the top document's user name and password fields (found by DevHub, or
  the refs given). A password goes only into an `input[type=password]`, whoever
  named the field: in any other it would stand as text. One login and no
  `--user`: that one; several: the person picks in the approval.
- `browser fill-login --otp`: the one-time code of a login approved on the same
  tab and origin within `LOGIN_CODE_MS`, without asking again. Only a 1Password
  item can have one; DevHub's entries hold none, and for them it is refused,
  saying so.
- `browser fill-secret --ref eN <reference>`: one field, with a reference
  from `[secrets] for_agents`.
- A script's `page.fillLogin({ user, otp })`, under the same rules.

**Approval.** Each fill is a question naming the Agent, the page's origin
and the login, with 「入力しない」 ("The questions", below).

**A clean document.** A fill goes only into a document nothing of an Agent's
is in. What each command does to a document is one table (`MethodEffect`,
`pageMethods.ts`), and a command nobody has read counts as writing:

- It **writes** (JavaScript evaluated, the DOM or CSS changed, a cookie or
  storage written or cleared): the fill is refused until the document goes. A
  document that starts before such a command is answered counts too: it may be
  the one it runs in.
- It **stays on** in the tab (a script for new documents, interception,
  headers, a bypassed CSP, a certificate left unchecked, a breakpoint): so is
  each document while it is on. The refused fill takes it off, and the Agent
  is told to reload without it. A script for new documents with nothing in it,
  which Playwright adds to every page, runs nothing and is not counted.

**A site an Agent touched.** What an Agent did in one document may outlive it
with the site: a service worker, a cache one serves from, a cookie, storage the
site turns into markup. No reload takes that away, and nothing says whether it
is there. So the site (the registrable domain, `model/site.ts`: the same as for
a login) of every document either kind of command reached, and of every cookie
or storage it named, is remembered for the whole profile (`SiteTouches`,
`documentGuard.ts`): a secret container's while it is there, the full session's
in `browser.json`, across restarts, as long as that profile keeps what sites
store. It ends when the person has the site's data cleared (below). A clean
document of such a site is not refused and not filled unasked: **the person is
asked at each fill**, whatever was approved before and remembered, in DevHub's
window only. The question says what the Agent did and when, and that it may be
able to read what is filled in; its first answer is 自分で入力する, and a new secret
tab, whose profile has none of it, is named as the place to do so. The Agent is
told that the person was asked, why, and what they chose. The approval of a
login asked so covers its one-time code. DevHub's fixed verbs (a snapshot, a
click, `type`) touch no site.

**このサイトのデータを消す** is the way out: in that question, last of its
answers, and in the browser's **+** menu for the page in front, where it is
asked first. It is the person's alone; no verb, script or CDP command does it.
It clears the site's cookies, storage, caches and service workers in that
profile (`siteData.ts`), so the sign-in there ends. The site's pages open in any
Workspace could write it all again: they are left first and loaded anew after,
without their Back and Forward. The site's touch ends only once the clearing is
known to have worked: it answered so twice with no page of the site there, no
cookie of the site is left, and no Agent touched the site meanwhile. Otherwise
the person and the Agent are told why, and the person is asked as before.

A record of touched sites that does not read (`browser.json`, set aside) says of
no site that it is clean: from then on the person is asked at every fill in that
profile. The way out is the same question's last answer, which then clears every
site's data (**すべてのサイトのデータを消す**) and with it that the record did not read; so
does it for a cookie an Agent set for a whole public suffix, which one site's
clearing does not reach. The record of touched sites and the lock below hold
against what an Agent does through the browser, and against an Agent in a
sandbox. A program that runs as the person without one can change the profile's
files themselves: it is trusted as the person's own shell is.

A page that opened another, or was opened by it, may hold the other's window and
read what is in it. So whether a document is clean, and the lock below, are of
the tab's **group** (`PageGroup`, `documentGuard.ts`): the tab, the page that
opened it as a popup, and every popup opened from any of them, while each is
there. A tab a link opened is DevHub's own and holds no window of the page with
the link, so it is in no group but its own. A document
that goes leaves what touched it to those there beside it, which it may have
reached. Once each of those has been loaded anew too, nothing of an Agent's is
known to be in any, and that none was handed on cannot be told: the person is
asked, as for a site an Agent touched, for as long as the tabs are together. A
fill refused for another tab of the group names it, and says to load both anew,
or to open the sign-in page by its address in a tab of its own; a sign-in in a
popup goes on as ever where no Agent has touched the group.

Fields in a frame are not filled. After a fill, the Agent's `evaluate`, a script's
`page.evaluate` and raw CDP commands are refused until the page goes, one that
was under way as the value went in answers nothing, and no CDP connection is
told what the page says: only that documents, frames and targets go and come
(an allow list, `documentGuard.ts`), whatever it had turned on before. What was
held back is not told later, and the request a filled form makes is told
without its body then too.
DevHub's fixed verbs (snapshot, click, type, take-screenshot) keep working, and
answer nothing of what the fields hold (`filledPage.ts`, where each verb and
each call of a script is classed; one that is not is refused): a snapshot shows
no field's value; of the keys and the mouse only what types, moves, sends or
clicks once goes, so nothing is selected, copied, cut or dragged; a script's
reads of the contents are refused, its `waitFor` asks once the page has gone,
and its locators compare a name whole. Each refusal says why and until when.
All of it holds in every tab of the group until the filled document has gone, and the
body of a form sent into another's window is not told there either.
What the person presses is not asked. A filled field is set not to be kept with
the tab's history (`autocomplete="off"`), so it is empty when the page is loaded
again or come back to.
No picture of the page is taken, for an Agent or beside the person's comment on
an element, while a filled field is shown as text (a password field switched to
visible) or the value is seen anywhere else on the page or in its iframes.
A page shown again as it was kept, whose fields are not known, is not pictured
at all. The page's own copy button gives an Agent nothing either: while an Agent
has the page, `navigator.clipboard` is refused to it, and what a press of the
Agent's lets it copy is stopped before it is on the clipboard
(`clipboardKept.ts`). A page that itself listens for copies on its window, and
writes there, may be heard before DevHub: then the value is taken off the
clipboard within a moment, which is put back as it was, and a program that
reads the clipboard all the time, or keeps its history, may have seen it. What
the person copies stays: their own key or pointer on that page ends all of it.

**What is not masked.** What the page holds that DevHub did not fill — a cookie,
a session token, a value the site shows — reaches the Agent as it is. An Agent
with the full-session grant can read the session's cookies, the ones
`import_from_browser` brought in included (`docs/browser.md`).

**The log.** Every fill, run, answer to ssh and signature, and every refusal of
one, is a line of `<state>/credentials-audit.jsonl`: who asked; the page, the
command line and its directory, or the host; which login, reference, key or
file; how it was approved and how it ended; never a value. `devhub --tell
secrets log` shows the latest. Lines are kept `KEEP_DAYS`
(`main/browser/audit.ts`). The browser's own audit (`browser log`) records the
verbs as for any other.

### Importing from Chrome or Edge

**Chrome / Edge から Cookie とパスワードを取り込む…** (`import_from_browser`), on the シークレット
page, in the menu bar's ファイル menu and in the command line brings a profile's
saved passwords in, on the same sheet as its cookies: who may run it, what it
reads, the key macOS asks the person about and the sheet are in
`docs/browser.md`, "Importing cookies and passwords from Chrome or Edge". Each
saved password becomes an ordinary entry, as `logins add` makes one
(`apps/desktop/src/main/secrets/loginImport.ts`):

- **Where:** the namespace `devhub://web`, named `<site>-<n>` (the site the
  sheet showed it under, and the first number no entry and no stored value
  of `web` has): `devhub://web/example.com-1`. The password goes into the
  store (above) at that reference; the record holds the origin (the saved
  password's `signon_realm`, as an origin), the user id (its user name) and
  the hint `imported from Microsoft Edge（<profile>）` (or `Google Chrome`).
- **Again:** an entry of `devhub://web` already there for the same origin and
  user id — from an earlier import, or added by hand — is compared with the
  browser's before anything is asked, in main. The same password: there is
  nothing to do. Another, or one that cannot be read: DevHub's may be the newer
  one, and is gone once replaced, so it is replaced only where the person says
  so on the sheet. The replaced entry keeps its reference and its other hints,
  and gets the hint if it lacks it. Importing again never doubles. Entries of
  other namespaces are never touched.
- **While DevHub's logins cannot be read** (`logins.json`, above), nothing is
  known of what an import would double or replace, so no password is offered
  and nothing is written. The sheet lists the cookies alone, and it and the
  notice after it say how many passwords stayed out, why, and what to do (the
  record's own words, `SecretRecords.look`); with no cookies either, the notice
  is all. Passwords the store refuses as they are saved are said the same way
  after the cookies that came in.
- **Sources:** `devhub://web` is in `[credentials] sources` by default, so
  Agents find the entries at once. When it is not, the notice says so, with
  the line to add; the import does not change the settings.

### What to verify on a Mac: the import

Built on the facts `docs/decisions/secrets.md` gathers, which were taken from
search summaries of Chromium's and Microsoft's pages, not read from the pages
themselves, and not yet run against a real Edge. On a Mac with Edge (and Chrome)
holding saved passwords:

- that Edge's `Login Data` and `Login Data For Account` are where this
  reads them (the profile folder), and that both have `origin_url`,
  `signon_realm`, `username_value`, `password_value` and
  `blacklisted_by_user`;
- that their passwords are encrypted with the same `Microsoft Edge Safe
Storage` key as the cookies (`v10`, AES-128-CBC, 1003 PBKDF2 rounds), with
  no hash before the value, and decrypt to UTF-8 text;
- that macOS asks once per import for the Keychain item, the exact words
  of its dialog (that it names `security`, and whether it asks for the
  login password), so the sheet's sentence can match it; that denying it
  gives the refusal the notice words, and that "Always Allow" stops later
  asks;
- that a profile signed in to a Microsoft account syncs passwords into
  `Login Data For Account` (and whether Edge keeps any elsewhere, such as a
  wallet store, that this does not read);
- that copying the stores while Edge runs gives what Edge shows in
  `edge://wallet/passwords`, the `-wal` journal included;
- `signon_realm` forms in use: forms (`https://host/`), HTTP auth
  (`https://host/realm`), apps (`android://`), federation;
- that the imported entries fill on their sites (`browser fill-login`), and
  that importing twice reports updates and no new entries;
- the Keychain items DevHub writes for an import of many entries: that writing
  them through `/usr/bin/security` is fast enough and asks nothing.

## Programs

An Agent (or you) runs a program that needs a secret, an API token say,
without the value ever being in its hands or on a command line:

```sh
devhub --tell secrets exec --env GITHUB_TOKEN=devhub://local/github-token -- gh api user
devhub --tell secrets exec --stdin devhub://local/api-header -- curl -sS -H @- https://api.example.com/
```

`--env VAR=<reference>` (any number) gives the program a variable;
`--stdin <reference>` writes the value to its stdin (curl reads a header
from `-H @-` since 7.55.0, so the second reference holds the whole line,
`Authorization: Bearer …`). Everything after `--` is the program and its
arguments, word for word. Each reference must be in `[secrets] for_agents`.

**Never in an argv.** Any process of the machine can read a program's
arguments (`ps`). An argument that holds a reference (`devhub://…`,
`op://…`) is refused, not expanded, and so is a program that takes a
secret only as an argument: there is no way to hand it one. A program that
expands a variable into another program's arguments (`sh -c 'curl -H
"Authorization: Bearer $TOKEN"'`) puts the value there all the same.

**The grant.** 「コマンドにシークレットを渡す」
(`secrets_for_programs`) is per Agent, in the same
status bar item as the browser grants, in a group of its own under them
(コマンドと SSH, with ssh's grant: "SSH" below):
`Toggle This Agent's Access: Pass Secrets to Commands`
(`agent_access_secrets_for_programs`), or `devhub --tell agent-access
<agent> secrets_for_programs=on`. Without it `secrets exec` is refused, saying
it is off and how it is turned on.

What every Agent has is `[secrets] agent_access`, none by default, set in
Settings, General, 「エージェントの許可の既定」, or in the file:

```toml
[secrets]
agent_access = ["secrets_for_programs"]
```

How an Agent follows it, and what your check on one Agent is, are every
grant's (`docs/browser.md`, "Whose word each is, and how long it lasts").
A grant skips no question: each use is still approved (below).

**Approval.** Every run is approved, whoever asks: a question naming the
Agent, every reference, the whole command line and the directory, with
「実行しない」 ("The questions", below).

**The questions.** Every question DevHub asks about a secret (a fill, a run, a
use of ssh) stands in the one register of DevHub's questions
(`main/questions/questions.ts`), drawn wherever the person can see it and owned
by none of those places. `pane asks` lists it with the rest, saying where it is
answered:

- **A card in the asking Agent's conversation**, for a GUI Agent, with the
  answers as its buttons, drawn as the Agent's own requests are. It is not
  one of them: the Agent cannot read or answer it (`agent requests`,
  `agent answer`), nor can a leader or `pane answer`.
- **A standing notice**, for an asker with no conversation (a Workspace's
  own ssh, a terminal that is not an Agent's, an Agent in a terminal),
  with the same answers, and the field to type into when it asks for
  something typed.
- For an Agent on an Orchestrator's task, an escalation as well, that says
  who asks and what for and draws the same form on its task. What is typed
  there goes the card's way, never into the escalation's answer, which can
  only refuse (「断る」; `docs/orchestrator.md`, "A question about a secret").

A question stands until you answer it or its asker goes away: there is no
time limit, since you may not have been there to see it. Two questions
are two cards; one never takes another's place. A question whose asker
went away is withdrawn, and the asker is told that, never that you
refused. The answer is given in DevHub's window: the phone draws the
card and cannot answer it.

On a Mac with Touch ID, Touch ID follows an approval; elsewhere the button is
the approval, and the question says it is the weaker one. What you type
yourself, and a host key you accept, is your own act: Touch ID does not follow.
Where there is Touch ID, `devhub --tell secrets approve <request> [--user <id>]`
answers a question with nothing to type in it from a terminal of DevHub's ("What
only you give", below), and Touch ID is still asked; without Touch ID it is
refused, since an Agent's own shell could type it. `secrets approve` alone lists
the requests waiting.

**What an approval holds for.** One use, but where every source used is in
`[secrets] remember_until_quit`: then until DevHub quits, the store or the
settings change or the grant is turned off, for the same Agent and the same use
(a fill: that login on that origin; a run: those references, command line and
directory). A choice among several logins is asked each time, and so is a fill
into a site an Agent touched ("Logins in the browser"); ssh has a rule
of its own ("Remembering", below). A terminal that is not an Agent's needs no
grant and is asked every time; which it is, is read from the process that asks
("Who asks", below).

**Who asks.** An Agent is known by its process, not by what its environment
says: a `devhub` started in an Agent's PTY on this machine, or in a terminal an
Agent opened, is that Agent's (`main/cli/whoConnected.ts`). The same is read for
every verb that is yours alone, held to a grant, answers for you or starts an
Agent (`callerDecides`). A caller found in no terminal of DevHub's here (another
terminal app, a program outside DevHub, a host or a container) is who it says it
is; when it names no Agent the question calls it 「エージェントのものか確かめられない呼び出し元」, so do
not approve one you did not start. If the process cannot be read, a caller that
names no Agent is refused.

**What only you give.** A permission, and an answer of yours, is taken from
DevHub's window or from a terminal of DevHub's on this machine that only you
have used: turning a grant on or putting them back to the settings, which may
give one (`agent-access`, `pane access`), `pane share`,
`secrets approve`, answering a question (`pane answer`, and `agent
answer` when no Agent runs it), and the arguments for the CLI in `devhub
--agent <profile> -- …`. A terminal has been used by another once an
Agent, an extension or any other caller ran a command in it or typed into
it. From anywhere else these are refused, saying why and where to do it
instead; open a new terminal, or use the window. Turning a grant off, and
refusing, work from anywhere that names no Agent.

This tells the callers of `devhub` apart. It does not hold a program that
runs as you away from what your own programs reach, DevHub's files and
terminals among them.

**How it runs.** On the machine the asking `devhub` runs on (an SSH host's
Agent: that host), in the directory it ran in, in that machine's login
environment, with no terminal: its output is not a TTY. Each variable is
delivered as a launch's are ("Where a value goes"), and whatever a start left is
removed after it. The stdin value goes down the program's stdin pipe. It is
stopped after `EXEC_TIMEOUT_MS`. The answer is the program's exit code, stdout
and stderr (up to `EXEC_STDOUT_BYTES` and `EXEC_STDERR_BYTES`,
`main/secrets/exec.ts`; a cut output loses its last characters too, where a
value's beginning could stand unmasked), masked like every answer (above). A
program that ends with another code than 0 makes `devhub` fail too, with the
same output.

**What masking cannot stop.** The program has the value: it can send it
anywhere, write it to a file, or print it transformed. That is why each run
is approved with its command line in view.

## SSH

ssh's passwords, key passphrases, private keys and questions are DevHub's
to answer, for DevHub's own SSH Workspaces and for an Agent's `ssh` (and
`git` over ssh), and what DevHub does not hold it asks the person, inside
DevHub. A key and its passphrase never leave DevHub: its own agent signs.

**How DevHub's own ssh gets in.** Each way in has one place, and ssh tries
them in the order the host and `~/.ssh/config` allow, as any ssh does;
nothing is chosen per host in DevHub:

| Way in                                                 | Where it is set                                                                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A password                                             | A login of origin `ssh://<host>` (below)                                                                                                       |
| A key DevHub holds                                     | `[[ssh.keys]]`, or a passphrase you had it remember (below)                                                                                    |
| A key in your own ssh-agent (1Password's, `ssh-add`'s) | The host's `IdentityAgent` in `~/.ssh/config`, or the `SSH_AUTH_SOCK` DevHub was started with (below)                                          |
| A key file without a passphrase                        | Nothing: ssh reads it, as ever                                                                                                                 |
| Tailscale SSH                                          | Nothing: the host decides; a `check` rule's sign-in is said by DevHub (`docs/remote-ssh.md`, "Opening a host, and Tailscale SSH's check mode") |
| Kerberos (GSSAPI)                                      | Nothing: the OS's, as `ssh_config` says (`docs/remote-ssh.md`)                                                                                 |

```toml
[[ssh.keys]]
key = "devhub://ssh/deploy"
```

**Passwords** are logins whose origin is `ssh://<host>` (a host name, no
user, port or path), found in `[credentials] sources` as the browser's are
("Logins in the browser"): DevHub's own entries, or a 1Password Login item
whose website is `ssh://<host>`.

```sh
devhub --tell secrets logins add devhub://web/build-box \
  --origin ssh://build.example.com --user alice < password.txt
```

The host is matched exactly, as ssh's prompt names it: the `HostName` ssh
connects to, not the alias of `~/.ssh/config` (`alice@build.example.com's
password:`). The user must be the prompt's.

**Keys** are typed settings, one table each:

```toml
[[ssh.keys]]
key = "devhub://ssh/deploy"          # the private key itself, in DevHub's store or op://
hosts = ["build.example.com"]        # optional: only for these hosts

[[ssh.keys]]
file = "~/.ssh/id_ed25519"           # a key file on this machine, held by DevHub's agent
passphrase = "op://Private/ssh-key/password"
```

An entry has a `key` (a reference holding the private key's text) or a `file`
(an absolute or `~/` path), not both. `passphrase` is a reference to the key's
passphrase, for an encrypted key. A `file` with a `passphrase` is DevHub's to
hold, as a `key` is: its agent reads the file and decrypts it with the
passphrase itself, so ssh never asks for the passphrase. A `file` without one is
ssh's to read, as ever. `hosts` limits a `key` to those hosts; it is not taken
with `file` yet. Formats: OpenSSH's own (`ssh-keygen`'s default; encrypted with
bcrypt and AES-CTR, CBC or GCM), and PEM/PKCS#8 (RSA, ECDSA, Ed25519). Ed25519,
RSA (SHA-2 signatures) and ECDSA P-256/384/521. FIDO keys, certificates and DSA
(`sk-*`, `*-cert-v01`, `ssh-dss`) are refused, saying so: keep them in your own
agent, which DevHub passes through. The key formats, bcrypt_pbkdf and the agent
protocol are DevHub's own (`apps/desktop/src/main/secrets/ssh/`).

**Remembered passphrases.** When ssh asks for a key file's passphrase, the
question has a tick that has DevHub remember what you type; the シークレット
page takes one for a file too. It is kept in DevHub's store under the key's
identity, `devhub://ssh-passphrases/<SHA-256 of the public key>`, only once it
has opened the key. Which file it opens (the path and the key's fingerprint)
is in `<state>/ssh-passphrases.json` (0600); nothing is written in the
settings. From then on the file is DevHub's agent's to hold, exactly as a
`file` with a `passphrase` is. When the file
has become another key, or the passphrase opens it no more, ssh's question
comes back, saying so. The namespace `ssh-passphrases` is DevHub's own: no
setting and no command may name a reference in it, so its values reach no
Agent, program or extension.

**DevHub's ssh-agent.** A `key` entry, a `file` entry with a `passphrase`, and a
file with a remembered passphrase, is held by DevHub's own ssh-agent, in main,
read from its reference or its file at each signature, decrypted in memory and
never written to disk. ssh uses the agent's copy of a key file it would offer
(its default names, or an `IdentityFile`) by its public half, which an
OpenSSH-format file or a `.pub` beside it gives without the passphrase. A key
DevHub cannot open (a wrong reference, a format it does not read, a file it
cannot read) is not listed, and a `failed` line of `secrets log` (action
`ssh-identities`) says why; ssh then falls back to the file and asks for its
passphrase, which the askpass never answers (below). Such a key is tried once
for each connection to the agent, which is once for each ssh, and again for the
next one: a failure is never kept. It listens on a socket per Agent and one per
host DevHub's own ssh goes to, in `<userData>/ssh-agent` (0700;
`~/.devhub/ssh-agent/<profile>` when that path is too long for a socket). When
both are too long (a home folder with a very long path), no socket is made: an
Agent's `SSH_AUTH_SOCK` is empty, so its ssh has neither DevHub's keys nor
yours, a notice says so with both paths and how much shorter one must be, and
`secrets log` has a `refused` line for each Agent. The askpass still answers.
Behind every socket stands your own agent (`SSH_AUTH_SOCK` as your login gave
it, 1Password's SSH agent included): its keys are listed after DevHub's, and it
signs for them, asking what it asks; for an Agent, only once the grant and your
approval allow it (below). A key with `hosts` is used only on a connection that
has told the agent its host (OpenSSH's `session-bind@openssh.com`, sent by
OpenSSH 8.9 and later): the host key it names must be one `known_hosts` has for
one of the `hosts`, as `ssh-add -h` matches (the files ssh reads for the host on
DevHub's own socket, below, and ssh's default ones on an Agent's; a key that any
line marks `@revoked` has no name); on any other connection the key is not
listed and a signature is refused. On a forwarded agent (`ssh -A`, seen through
the same extension) DevHub's keys are never offered.

**A socket's owner is checked, not taken from its path.** Every socket is
in one directory of yours, which any program you run (an Agent's
included) can list and connect to. So the socket a connection comes in on
does not prove who connected. DevHub's own socket for a host shows and
signs with DevHub's keys only on a connection that `session-bind` binds to
that host. The host key it names must be one that the `known_hosts` files
ssh reads for the host (its `UserKnownHostsFile` and
`GlobalKnownHostsFile`, from `ssh -G`) have under one of these names:

- the host's alias or `HostName`, as `[name]:port` too off port 22;
- its `HostKeyAlias`, if it has one;
- each `ProxyJump` hop's, asked of `ssh -G` in the same way (one level: a
  hop's own hops are not followed).

The connection must not be forwarded. Any other (no `session-bind`, another
host, a forwarded one) gets the agent of your `SSH_AUTH_SOCK` alone. A refused
line of `secrets log` (action `ssh-identities`) says why and what to check.
These fail closed this way too, so DevHub's keys do not reach them:

- a host whose key is a certificate (`@cert-authority`): DevHub's agent
  does not read host certificates yet;
- a bastion reached by a `ProxyCommand` that runs another ssh, whose bind
  names the bastion;
- an ssh older than OpenSSH 8.9.

**And so is who connected.** Before it answers a connection, the agent asks
the kernel which process connected (`SO_PEERCRED` on Linux, `LOCAL_PEERPID`
on macOS, through `devhub __peer`) and walks that process's parents in one
`ps` listing. It must descend from the socket's owner:

- an Agent's socket: the program of that Agent's PTY (its host, or a `custom`
  Agent's own command), as tmux names it now;
- DevHub's own socket for a host: an ssh process DevHub itself started to
  that host and that still runs (the master as it opens, commands, the hub,
  the pty host's terminals), from the list DevHub keeps of them
  (`main/terminal/ownSsh.ts`). Another program DevHub started is none of
  them.

The process is also checked to still be the one that connected (its start, as
`processTree.ts` reads it), so a pid handed to another process is not taken for
it. On an Agent's socket, a connection from any other process is refused whole:
every request is `SSH_AGENT_FAILURE` (ssh says "agent refused operation"), and
nothing is passed through, not even to your own agent. On DevHub's own socket it
is taken as a connection not bound to the host, whatever it binds (a
`ControlPersist` master that has gone to the background, asking for a forwarded
agent, is one). A `refused` line of `secrets log` (action
`ssh-agent-connection`, the socket's path) says whose socket it was, which
process (pid and command) and what to do. A process detached from the Agent
(`nohup`, a double fork: its parent is init; a background `ControlPersist`
master too, so agent forwarding from it does not reach DevHub) is not the
Agent's any more, and an Agent whose PTY is not running has no processes. When
the check cannot be made (the `devhub` command missing, `ps` or tmux not
answering), the connection goes on unproven and a `failed` line says why: an
Agent's signatures there are asked every time, never remembered. DevHub's own
socket, where nobody is asked, takes it as one not bound to the host.

**What a signature is for** is one rule on every socket and for every key,
DevHub's or your agent's (`main/secrets/ssh/binding.ts`): the login of the
ssh session the connection is bound to, with that key, to the host whose key
it was bound with. With a key that has `hosts`, and on DevHub's own socket with a
key of DevHub's or of the host's `IdentityAgent`, nothing else is signed; there
the agent of your `SSH_AUTH_SOCK` signs what else it is asked by its own rules.
On an Agent's socket anything else (an ssh that
does not say its host, a forwarded agent, a signature of a file or a git
commit) is asked of you each time, and the question says that the host
cannot be told and why. What you let an Agent do until DevHub quits is held
by the key and by the host's own key, not by the names shown: it covers
logins to that host, asked by that Agent's processes, and nothing else.

What this does not defend:

- **What your `~/.ssh/config` has DevHub's own ssh run** (a
  `ProxyCommand`, say) was started by that ssh, and is taken for it: on
  DevHub's own socket (the binding rule still applies) and by the askpass.
  An Agent can edit that file. On that socket such a program can log in to
  that host as any user that a DevHub key without `hosts` is authorized for:
  the user a login names is not checked. While a Workspace is
  open, its host's ControlMaster socket (`<userData>/mux/…`) also lets any
  of your programs run commands there, as your Workspace's user.
- **`known_hosts` is trusted as written.** A program that appends one line
  to it (another host's key under a Workspace's name) is signed for, for
  that other host, without a question. The same goes for `~/.ssh/config`
  (a `HostKeyAlias` or `ProxyJump` that names another host).
- **Making another Agent run it.** A process of yours can type into
  another Agent's pane (`tmux send-keys`), write to its host's input, or
  start a process inside its PTY (`tmux split-window`, `respawn-pane`).
  What then runs is that Agent's process, and has that Agent's grant and
  remembered approvals. The check proves where a process started, not who
  asked it to start.
- **Anything a process running as you can already do,** such as reading
  another process's memory (`ptrace`) or environment, or handing a
  connection it was let in on to another process (`SCM_RIGHTS`).
- **A pid handed on in the moment between connecting and the check.** A
  process that connects and exits at once leaves its pid free; for another
  process to be given it before DevHub reads it, the system would have to
  go round every pid in those milliseconds.

**Which agent: ssh_config's `IdentityAgent`.** Which of your agents a
host's keys come from is described where the connection is: in
`~/.ssh/config`, as for any ssh. DevHub has no setting for it (`[ssh]
agent` is refused, saying this).

```
Host build
  IdentityAgent "~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"
```

DevHub reads it with the rest of the host's configuration (`ssh -G`). For
DevHub's own ssh to that host, ssh is then pointed at DevHub's socket for the
host (`-o IdentityAgent=…`, which the command line lets override the file), and
that socket passes through to the agent the file names where it shows DevHub's
keys (above), asking it only for a listing and for that session's login's
signature: no keys are added or removed, and it is not locked. `IdentityAgent
SSH_AUTH_SOCK` and no `IdentityAgent` are the agent DevHub was started with;
`none` is no agent of yours; `$NAME` is that variable as DevHub was started.
That agent asks what it asks (1Password's approval) and sees DevHub as the
program asking. A socket that does not answer is a `failed` line of `secrets
log` (action `ssh-identities`) with what to check, and the connection goes on
without it. A `ProxyJump` hop's ssh is ssh's own process and reads its own
host's configuration.

**The 「SSH を使う」 grant, and DevHub as the gate.** An Agent's ssh may ask DevHub
for anything only with the grant `ssh`, per Agent, in the same status bar item
as the others (`Toggle This Agent's Access: Use SSH`, `agent_access_ssh`, or
`devhub --tell agent-access <agent> ssh=on`), off by default (`[ssh]
agent_access`), and followed and taken back as every grant is ("Programs", "The
grant"). Without it a signature, and whatever its ssh asks the askpass, is
refused, saying how the grant is asked for.

On an Agent's socket DevHub answers three things and refuses the rest
(adding or removing keys, locking, other extensions):

- **A listing** is free: DevHub's keys and those of the agent DevHub was
  started with. Without the grant the same keys are listed, each under a
  comment that says the grant is off and what to ask the person. ssh
  prints a key's comment when its signature is refused, so that is where
  the Agent reads it; `secrets log` has the same line. An `op://` key is
  not read for such a listing (1Password would ask you for nothing).
- **A signature** needs the grant and your approval each time, for a key DevHub
  holds and for one in your own agent alike. The question names the Agent, the
  key (your agent's by its fingerprint, with that agent's name for it in
  quotation marks: the name is not DevHub's word) and the host. Your agent's own
  prompt (1Password's) comes after DevHub's and sees only DevHub, not the Agent.
- **Remembering** is your choice at the question, a second button, offered
  only for the login of a connection bound to its host ("What a signature is
  for", above) and proven to come from that Agent's processes: until DevHub
  quits, for that Agent, key and host, or until the settings or DevHub's store
  change or the Agent's `ssh` grant is taken away. `[secrets]
remember_until_quit` does not decide it.

**What this does not reach.** An `IdentityAgent` line applies to an
Agent's own `ssh` too, and ssh then talks to that agent directly, past
DevHub's socket: for those hosts the only gate on an Agent's ssh is that
agent's own prompt (which names the program, not the Agent). DevHub does
not put its own `ssh` in front of the Agent's to change that. An Agent that
connects to your agent's socket by its path is the same case. If you need
DevHub's gate for a host, give its key to DevHub (`[[ssh.keys]]`) or leave
the agent in `SSH_AUTH_SOCK` rather than in `IdentityAgent`.

**The askpass.** ssh asks through `SSH_ASKPASS`, here a program of
DevHub's that runs `devhub --tell secrets askpass`, with
`SSH_ASKPASS_REQUIRE=force`, so ssh never prompts on a terminal. What ssh
asks is read by OpenSSH's own forms (`main/secrets/ssh/askpassPrompt.ts`),
and what DevHub does not hold is put to the person ("The questions", above):

- **A password** (`<user>@<host>'s password:`, `(<user>@<host>)
Password:`): the person picks one of the remembered logins of
  `ssh://<host>` for that user, or types one. Several matches are listed
  and the person picks: never the first by itself. A typed one is
  remembered when the person ticks so (a DevHub login of that origin and
  user, in the first `devhub://` source). The tick is offered only where
  no login matches yet: a second one would leave DevHub's own ssh, which
  uses the one match unasked, with two to choose from.
- **A server's own question** (`(<user>@<host>) <anything else>`): the
  person types the answer. The question shows the server's text in
  quotation marks, as the server's words, beside the host that asks.
  Never remembered.
- **A new host's key** (`The authenticity of host … can't be
established`): the person is shown the host, the key's type and its
  fingerprint, and accepts or not; ssh is answered `yes` only then. Read
  only when ssh's question is whole.
- **A key's passphrase** (`Enter passphrase for key '<path>':`): never
  answered. The person types it, DevHub opens the key with it and its
  agent holds the key until DevHub quits; the passphrase is kept nowhere unless
  ticked ("Remembered passphrases", above). The prompt is refused, saying to run
  ssh again, which the agent then signs for. A path ssh cut short (at
  `PROMPT_PATH_LIMIT`) or one that is not absolute names no file DevHub can
  open, and is refused saying so.
- **A host key that changed**: refused. Never a button, and never called
  a new host: the refusal says what it may mean (the host was rebuilt, or
  something sits in between) and what to do (ask the administrator, then
  `ssh-keygen -R` and connect from a terminal).
- **git's `Username for 'https://…':` and `Password for 'https://…':`**:
  refused as not ssh's, naming the credential helper and the SSH remote.
- **Anything else** (a PIN, a confirmation): refused, saying so.

The prompt's text is not trusted: a server writes a keyboard-interactive prompt,
and a program that is not ssh can hand the askpass any text. What is shown of it
is quoted, on one line, cut short, with control and direction characters
removed, and every question says who asks. An answer is printed to the askpass's
stdout, which is ssh's pipe: `secrets askpass`'s answer is the one `devhub
--tell` answer not masked, and it is never logged (a typed value is in no
transcript, notice history, log, argv or setting). Nothing proves that ssh is
the one asking: an Agent that runs `secrets askpass` itself reads the answer. So
for an Agent, or a terminal that is not an Agent's, every password is the
person's answer each time, whatever `remember_until_quit` says, and the question
says that the value goes to the program that asked. Handing over a remembered
login is an approval, so Touch ID follows it where there is one. Signatures have
no such gap, since a key never leaves DevHub.

**DevHub's own SSH Workspaces** use the one matched password and the configured
keys without asking each time. Their ssh always runs with `BatchMode=no`,
`NumberOfPasswordPrompts=1` and the askpass forced, so every prompt comes to
DevHub and none waits where nobody sees it. Anything else ssh asks (no login or
several, a server's question, a passphrase, a new host's key), and a key whose
reading may be 1Password's or the Keychain's question, is put to the person only
while they wait on that host's opening. An opening DevHub runs for itself (in
the background, or because a connection was lost), and a command on a connection
already open, never ask: the prompt is refused at once and the opening fails
saying why. A host refused so, or by the person, is not tried again by itself:
its Workspaces say that it needs an answer, and their 「接続する」 opens it and asks.
No notice says what the person has just refused. While a question stands, the
opening's time budget does not run (ssh's own limits, the server's
`LoginGraceTime` above all, still do). After a typed passphrase the opening runs
its ssh once more, which the agent signs for. A host key that changed fails the
opening in its own words (`hostKeyChangedFailure`), never as an unknown host.
The askpass is one program for every ssh, and that DevHub's own ssh is the one
asking is read from the process that connected: it was started by one of the ssh
processes DevHub itself started, and is answered for the host that one goes to.
Where that cannot be read, it is not answered.

**An Agent's ssh** (on this machine) runs with `SSH_AUTH_SOCK` set to its
own socket and the askpass forced. The socket's path outlives
DevHub's quit (its host runs on in tmux) and listens again at the next
start; while DevHub is not running, that Agent's ssh reaches no agent at
all, the person's own included.

### What to verify on a Mac and on Linux

Checked on Linux against DevHub's OpenSSH 10.6p2 and a local sshd: the key
formats (against `ssh-keygen`'s fingerprints and signatures), the agent's
listing and signatures, `hosts` through `session-bind` and `known_hosts`,
pass-through to another agent, and the askpass's prompts (a password, a
passphrase, a host key refused, `BatchMode=yes` silencing it). Not yet run:

- an Agent's `ssh` and `git push` over ssh end to end, with the approval
  question, on both platforms;
- a DevHub SSH Workspace opened with a password, and with a `file` key
  that has a passphrase (signed by DevHub's agent, no prompt);
- that ssh uses the agent's copy of an encrypted `IdentityFile` without
  asking for its passphrase: an OpenSSH-format file, a PEM one with and
  without a `.pub` beside it, and with `IdentitiesOnly yes`;
- a quiet opening (`docs/remote-ssh.md`) with a 1Password
  source, which can bring 1Password's own prompt;
- the macOS Keychain store and Touch ID for a signature; 1Password's SSH
  agent through pass-through (its approval prompt per Agent process), and
  through a host's `IdentityAgent` for a Workspace's opening (its prompt
  naming DevHub, a quiet opening with it, the socket path with its space
  in `-o IdentityAgent="…"`; with 1Password locked, and not running, that
  opening should fail as a host without a key does and the log say why; what
  the approval 1Password remembers for DevHub then covers); an Agent's
  signature with a key of your
  agent's (DevHub's question first, then that agent's own); the comment
  ssh prints for an Agent without the grant;
- a `known_hosts` with hashed names and `@revoked` lines for `hosts`; a
  host reached through `ProxyJump` (each hop binds its own session);
- the macOS socket path length under `~/Library/Application Support`;
- the askpass's prompts from the older ssh clients an Agent may run: their
  words for a password and a passphrase, and that one before OpenSSH 8.4, which
  does not know `SSH_ASKPASS_REQUIRE`, asks on its own terminal;
- who connected, on macOS: `LOCAL_PEERPID` through `devhub __peer` (built,
  not run there), the command `ps -o comm=` gives, an Agent's ssh let in and another's refused, and DevHub's
  own ssh (from main, from the pty host's utility process, a master under
  `ControlPersist`, a `ProxyJump` hop) let in on its own socket. On Linux
  the helper and the check were run against a scratch socket (a grandchild
  of the root let in, another root refused, a missing helper unknown), not
  in the app;
- DevHub's own socket against DevHub's OpenSSH on both platforms: a
  Workspace's opening, a command that becomes the master, a `ProxyJump`
  hop, a host on another port with hashed `known_hosts` names, and a
  `HostKeyAlias`. Checked on Linux with OpenSSH 9.6 and scratch sshds,
  through the agent and `ssh -G` alone (not DevHub's ssh runtime):
  `session-bind` comes before the listing; a bound login is signed; a
  `ProxyJump` hop that is an alias with its own `HostName` and port, with
  a distinct host key, a hashed `known_hosts` and a `UserKnownHostsFile`,
  is signed for; without the hop's `-G` it is not; a connection bound to
  another host and an unbound `ssh-add -l` see no key.

## What the settings permit

A key of `settings.toml` may let someone other than you do more: an Agent's
grants, the mode a CLI starts in, a host reading this Mac's clipboard. Two
rules keep that your word.

**A permission that cannot be read is at its strictest.** DevHub's default is
for a file that does not have the key. One that is there and cannot be read may
have asked for less than the default, so it gives the least it can mean, until
it is rewritten:

- **the key**, or something in it: an `agent_access` that is not a list, or has
  one name that is not a grant of it, gives no grants at all, not even those of
  its names that do read;
- **a table that holds some** (`terminal = 5`): each permission in it is at its
  strictest;
- **the file** (not TOML, or not readable) when DevHub starts: DevHub runs on
  its defaults with every permission at its strictest, until the file is fixed
  and saved, which is read at once. A file that stops reading later leaves
  DevHub on the settings it last accepted.

The notice names each key that was closed, with the value in force, and a save
leaves the unreadable entry in the file as it was written. Which keys are
permissions, and the strictest value of each, are said where each is declared
(`permission`, `model/configTables/`; `model/configPermissions.ts` applies them).

**A settings file changed outside DevHub is asked about.** An Agent runs as you
and can edit the file. So `settings.toml`, `editor-settings.toml` and
`commands.ts`, changed while DevHub runs by anything but DevHub's own write, are
not applied: DevHub runs on what it has and asks you whether to reload, with the
diff (`main/shell/settingsFilePending.ts`): from what DevHub runs on to the file
as it is now, a TOML file's by key (`model/settingsDiff.ts`; a key given in
plain text is named, never its value), `commands.ts`'s by line. It is asked of
every change that changes a setting, not of a list of sensitive ones, which the
next grant could be missing from. 「再読み込み」 is offered only beside the
whole diff, and applies only the bytes whose diff was shown: a file that changed
again is asked about again. 「今の設定のまま」 puts the notice away, and the
question stays in the notification history until it is answered or the file is
put back. A change that changes no setting (a comment, the order) is taken
unasked, and a file that is not TOML is said as that. DevHub's own writes (the
Settings window, `:set --persist`, `secrets migrate`, …) apply at once and leave
a link a link (`model/personFile.ts`); while a change waits they are refused,
saying so, so none carries along a change you were not shown. No verb of an
Agent's writes these files, and the phone is not asked and cannot answer. At
launch the file is read as it is, since DevHub keeps no copy to compare it with:
a change you did not accept is in force from the next start.

## Moving to references

Before references, a secret was a bare name (`cursor-api-key`): a Keychain
item `devhub.<name>` or a file `<state>/secrets/<name>`, and settings named
it by that name. Those settings are now refused, each refusal naming the
command that moves them:

```sh
devhub --tell secrets migrate
```

or, from the window, the command line's **シークレットを参照に移す**
(`migrate_secrets`), its report in a notice.

It moves, and prints what it moved and rewrote (never a value):

- each old item of the store to `devhub://local/<name>`, writing the new one
  before deleting the old (a file named `local` stands where the new
  ones' folder goes: its value waits at `devhub://local.moving/local`
  meanwhile, and a run that was cut off is gone on with by the next). An
  item whose new place already holds the same
  value is only deleted; one whose new place holds another value is left,
  and said, with where to remove each side;
- `[claude] api_key_secret = "n"` and `api_keys = ["l"]` to
  `api_keys = ["devhub://local/n", "devhub://local/anthropic-api-key.l"]`;
- `[claude] api_key_env` is removed, and said: DevHub reads no API
  key from the environment; store the key and list its reference;
- a profile's and `[orchestrator]`'s `secrets = { V = "n" }` to
  `secret_env = { V = "devhub://local/n" }`; a variable `secret_env` gives
  another reference already, and a value that is no name, stay in `secrets`
  and are said;
- a name `n` of the store wherever else a reference is taken (an
  extension's slot, `for_agents`, a `secret_env`) to `devhub://local/n`.
  What is neither a reference nor a name of the store is left, and said
  without its text: it may be the key itself.

The settings file is rewritten in place through the settings writer, so
comments and order stay. Run again, it finds nothing and changes nothing.

An Agent an earlier DevHub started keeps its profile's keys in the state
file; those are read as `devhub://local/<name>` now, so such an Agent's
restart finds its key once `secrets migrate` has moved the store; until
then, the restart is refused naming `secrets migrate`.

**A key an earlier DevHub kept with an Agent as plain text**
(`model/snapshotKeys.ts`). The Agent keeps running: at the next start DevHub
moves the key into its store as `devhub://local/agent-<id>.<variable>`, takes it
out of the state file and its backup, and says so once. One given as an argument
is taken out of the arguments: where the CLI documents a variable for it (Cursor's
`--api-key` is `CURSOR_API_KEY`) and the Agent does not set that variable already,
the Agent's restarts read it from there; any other is kept as
`devhub://local/agent-<id>.arg-<flag>`, which nothing reads, so a restart starts
without it, and a standing notice says so until you name it in a profile's
`secret_env` or delete it (`devhub --tell secrets delete <reference>`). DevHub
removes an `agent-<id>` key no Agent or profile names any more. If the store will
not take a key, the Agent is not brought back and the key stays in the file;
DevHub says why, standing, and tries again at each start. Its session is not
closed by DevHub's sweep, but a socket change ends it, and closing its Workspace
discards the Agent and the record of its key.

## Not in this version

- **Changing a login's site, user id or hints in the Settings window**: the
  page replaces its password; `secrets logins edit` changes the rest, or remove
  the entry and register it again.
- **SSH on another machine's Agents**: an Agent on an SSH host gets no
  `SSH_AUTH_SOCK` or askpass of DevHub's (no agent forwarding either); its
  ssh is that host's, and none of its questions reaches DevHub.

- **The Keychain through Security.framework** from DevHub's process: the
  store still runs `/usr/bin/security` (above). How macOS asks about an
  item the Keychain module would write, when another program reads it, is
  not settled.

- **Output streamed as it comes**: `secrets exec` answers once, when the
  program ends.
