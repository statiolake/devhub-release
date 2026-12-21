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

A namespace and a name are each 1 to 64 of lowercase letters, digits and
`. _ -`, starting with a letter or a digit. A namespace groups secrets as you like (`devhub://work/…`,
`devhub://personal/…`); `local` is where `secrets migrate` puts what was
stored before references.

The settings that take a reference, and only those:

| setting                         | what it is                                                     |
| ------------------------------- | -------------------------------------------------------------- |
| `[claude] api_keys`             | the Anthropic API keys, in order (`docs/claude-billing.md`)    |
| `[[agent_profiles]] secret_env` | `{ VARIABLE = "<reference>" }`: variables of the profile's CLI |
| `[orchestrator] secret_env`     | the same, for every Orchestrator session                       |
| `[extensions."o/r"] secrets`    | `{ slot = "<reference>" }`: an extension's declared slots      |
| `[secrets] for_agents`          | references an Agent may ask DevHub to use (below)              |
| `[credentials] sources`         | where logins are found (`devhub://<ns>`, `op://<vault>`)       |

`env` stays plain text: a variable there with a value whose name looks like
a key's is refused (the rule is in the README's settings example), and the
refusal says to move it to `secret_env`. A setting that is not a reference
where one is expected is refused by name (`invalid_secret_reference`), with
the form to write.

`devhub --tell secrets refs` lists every reference the settings make, each
with the settings that name it. It reads no value.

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
  whose values, once read, DevHub keeps until it quits. Any other source is
  read again at each use. `secrets set`, `secrets delete` and any change of
  the settings drop what was kept. For a 1Password vault it is what keeps
  1Password from asking at every use (below).

## DevHub's store

`devhub://` references are kept by DevHub itself
(`apps/desktop/src/main/secrets/secretStore.ts`), read, written and probed
only by DevHub's main process (on macOS, through `/usr/bin/security`, which
main runs):

- **macOS**: the login Keychain, one generic password per secret, its
  service the reference itself (`devhub://work/anthropic-api-key`), its
  account `devhub`. It goes through `/usr/bin/security`: written with the
  command on `security -i`'s stdin and the value hex-encoded, so the value
  is in no argv; read with `find-generic-password -w`; probed without `-w`
  (attributes only, no value, no prompt).
- **Elsewhere**: a file `<state>/secrets/<namespace>/<name>`, where
  `<state>` is the `devhub` directory under the app's user data. Each
  directory is 0700 and each file 0600, written to a temporary file and
  renamed into place. A file anyone else can read is refused.

Put a value in by piping it, never as an argument:

```sh
pbpaste | devhub --tell secrets set devhub://local/github-token   # macOS
devhub --tell secrets set devhub://local/github-token < token.txt
devhub --tell secrets list            # references only, never a value
devhub --tell secrets list work       # one namespace
devhub --tell secrets delete devhub://local/github-token
```

`set`, `list`, `delete`, `refs` and `migrate` are the person's alone: an
Agent that runs one is refused, and told to ask the person.

From the window, the command line (`Cmd+Q :`) has two of them:
**クリップボードをシークレットとして保存…** (`save_clipboard_as_secret`)
asks the reference and stores the clipboard's text there, as
`pbpaste | … secrets set` does (the value is neither typed nor shown), and
**シークレットを参照に移す** (`migrate_secrets`) is `secrets migrate`, its
report in a notice. Sentences DevHub shows the person (Settings, a refused
setting) name these commands, not the CLI.

## Where a value goes

The one resolver (`apps/desktop/src/main/secrets/resolver.ts`) turns a
reference into a value at the moment of use: an Agent's start (each
variable of its profile's `secret_env`), the SDK backend's start (its API
key), an extension's `secrets.get`. A reference with no value is refused,
naming the `secrets set` command that puts one in (or, for a
`devhub://local/<name>` whose item of before is still in the store,
`secrets migrate`, which moves it); an `op://` reference is read from
1Password (below), and refused with 1Password's reason when it cannot be.

The value is a `SecretValue` (`secretValue.ts`): every way of printing it
(`String`, a template, `JSON.stringify`, `util.inspect`) gives its mask, and
it crosses no IPC (structured clone copies no private field, so it arrives
as `{}`). The one read is `reveal(use)`, called only where a value leaves
for a program or an extension.

**Delivery to a program.** A program DevHub starts with a profile (an
Agent's CLI, a quick answer, a session listing, a usage reader, the SDK
backend) gets each value in a file of DevHub's own on the machine it runs
on: `~/.devhub/secrets/<slot>.<VARIABLE>`, 0600 in a 0700 directory, written
over the connection's stdin on a host. A few lines of shell in front of the
program read it into its variable and delete the file just before the
program starts. So the value is on that machine's disk only from its write
until the start reads it. A file a start never read (the start failed
before it) is removed by the next placement on that machine once it is ten
minutes old. A GUI Agent's host reads its files at the same paths at every
start of its CLI, so DevHub places them again before each start.

This `~/.devhub/secrets` directory is the delivery's, not the store's: on
Linux the store is under the app's user data (above).

**Extensions** get their declared slots through the broker
(`docs/editor-extensions.md`, "Secrets"): `secrets.get` resolves the slot's
reference; `secrets.set` writes only a `devhub://` slot.

## 1Password

`op://` references and the logins of an `op://<vault>` source are read
through **your own 1Password CLI**, `op`, with its 1Password app
integration (`apps/desktop/src/main/secrets/sources/op.ts`). DevHub does not
carry `op`: install it (`brew install 1password-cli` on macOS) and turn on
**Settings > Developer > Integrate with 1Password CLI** in the 1Password
app. DevHub finds it as it finds your git: `[runtimes] op` (default `op`,
looked up on the PATH of the login shell DevHub imports at start; an
absolute path otherwise), shown with where it was found under Settings >
詳細設定 > プログラム.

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

Its arguments are a reference, a vault's name or an item's id, never a
value; the value comes back on its stdout into main, and is masked from
then on like any other. Its stdin is closed, so `op` never waits at a
question on a terminal. One `op` runs at a time, so 1Password never asks
twice at once, and one that has not answered in two minutes (a 1Password
prompt nobody answered) is stopped and refused.

**Which account.** `op` chooses, by its own rule: `OP_ACCOUNT` in DevHub's
environment (export it in your login shell's profile and restart DevHub),
else its default account. When `op` cannot choose among several, the use is
refused, saying so.

**Logins from 1Password.** `[credentials] sources = ["op://Private"]` makes
that vault's Login items candidates: an item whose website matches the page
(as DevHub's own entries match: exact origin, then registrable domain; a
website written without a scheme is `https`). Its username is the user id,
its tags are the hints, its title is shown with them. The password is read
as `op://<vault>/<item id>/password` only after the person approves the
fill.

**One-time codes.** A 1Password item may hold one; whether it does is not
in the item list, so the approval of a 1Password login says the code is
filled with it if the item has one. `fill-login` fills it too when the page
has a code field (`autocomplete="one-time-code"`); otherwise
`fill-login --otp` fills it on the same tab and origin within two minutes,
without asking again. The code is read from 1Password each time it is
filled, never kept. An item without one is said, and the password stays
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
  it readable until reading it fails in this run, then says why until the
  settings change.
- A one-time code is never kept, so each one may ask.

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
  approval at every call, once per DevHub run, or once per some idle
  window; and that `remember_until_quit` with a vault brings a fill, an
  Agent's start and `secrets exec` down to one prompt per reference;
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
- the names of the 1Password app's settings the refusals point to (in
  English: Settings > Developer > Integrate with 1Password CLI), in the
  Japanese the refusals give them.

## Masking

Every value the resolver returns is added to main's redaction set
(`apps/desktop/src/model/redactions.ts`). Each answer and error of
`devhub --tell` is masked through it before it leaves. The extension host's
broker keeps its own set, of the values it handed out, and masks its call
log and the errors it relays with it.

The mask is `●●●● (<n> 文字)`: it says only the length. A value is matched as
it is and URL-encoded (`%20` and `+`), as a JSON string's inside, in base64
and in hex; longest first.

What it cannot find: a value the program transformed in any other way (a
part of it, a hash, another encoding, a value spread over several writes).
A value under 4 characters is not masked, and `secrets set` says so when it
stores one. A value given to an Agent's own
environment is the Agent's: its own shell can print it, and that output
does not pass through DevHub. Masking stops accidents; it does not stop a
program that means to pass a value on.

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
the reason. Your own entries are kept with the commands below: the record (origins,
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

`add` warns when the reference's namespace is not in `sources` (an Agent
would not find it), with the line to add. `edit --origin` and `--hint` replace the lists;
`--no-hints` empties them. `remove` deletes the record and its password.
None prints a password. These, `secrets approve` and `secrets log` are the
person's: an Agent is refused them.

**Matching.** A login is the page's when one of its origins is the page's
origin, or another origin of the same registrable domain (by the public
suffix list, private suffixes included: `alice.github.io` is not
`bob.github.io`). The exact origin is listed first. The same host on another
port is another site. An `https` login is never offered to an `http` page of
the same site: the Agent is told to open the page over `https`.

**The grant.** 「ログイン情報を入力する」 (`fill_logins`) is per Agent, off
by default, like the other browser grants (`docs/browser.md`, "What an Agent
may do"): the Agent's status bar item, `Toggle This Agent's Browser Access:
Fill Logins`, `devhub --tell agent-access <agent> fill_logins=on`, or
`[browser] agent_access`. Without it, `logins`, `fill-login` and `fill-secret`
are refused, each saying it is off and how it is turned on. The
phone has no such grant. Turning it off drops that Agent's remembered
approvals.

**The Agent's verbs** (`docs/browser.md`):

- `browser logins`: the current tab's logins, as user id, hints, source and
  whether the origin is exact. No secret.
- `browser fill-login [--user <id>] [--username-ref eN] [--password-ref eN]`:
  fills the top document's user name and password fields (found by DevHub,
  or the refs given). One login and no `--user`: that one; several: the
  person picks in the approval.
- `browser fill-login --otp`: the one-time code of a login approved on the
  same tab and origin within two minutes, without asking again. Only a
  1Password item can have one; DevHub's entries hold none, and for them it
  is refused, saying so.
- `browser fill-secret --ref eN <reference>`: one field, with a reference
  from `[secrets] for_agents`.
- A script's `page.fillLogin({ user, otp })`, under the same rules.

**Approval.** Each fill is a question in DevHub's window naming the Agent,
the page's origin and the login, with 「入力しない」. On a Mac with Touch ID,
Touch ID follows the choice; elsewhere the button is the approval, and the
question says it is the weaker one. `pane answer` cannot answer it (any shell
of your user could). With Touch ID, `devhub --tell secrets approve
<request> [--user <id>]` answers from a terminal and Touch ID is still asked;
`secrets approve` alone lists the requests waiting. Unanswered within two
minutes, the fill is refused. For a login whose source is in `[secrets]
remember_until_quit`, an approval holds for the same Agent, login and origin
until DevHub quits, the settings or the store change, or the Agent's grant
is turned off; a choice among several is asked each time.

**A clean document.** A fill goes only into a document no Agent has
scripted: one where it has not evaluated JavaScript, changed the DOM through
CDP, added a script for new documents or intercepted requests. Otherwise the
fill is refused, DevHub removes the scripts and interception that would
outlive the page, and the Agent is told to reload without them. Fields in a
frame are not filled. After a fill, the Agent's `evaluate`, a script's
`page.evaluate` and raw CDP commands are refused until the page goes;
DevHub's fixed verbs (snapshot, click, type, take-screenshot) keep working.
A screenshot is refused while a filled field is shown as text (a password
field switched to visible).

**Masking.** The values filled are in main's redaction set, so every answer
of the browser verbs, a script's results and errors, and every message of
the CDP endpoint is masked as `●●●● (n 文字)`.

**The log.** `<state>/credentials-audit.jsonl`: each fill and refusal, with
the Agent, page, login, how it was approved and the outcome; never a value.
`devhub --tell secrets log` shows the latest, programs' runs (below)
included. The browser's own audit
(`browser log`) records the verbs as for any other.

### Importing from Chrome or Edge

The command line's **Import Cookies and
Passwords from Chrome or Edge…** (`docs/browser.md`, "Importing cookies and
passwords from Chrome or Edge") brings a profile's saved passwords in, on
the same sheet as its cookies: each site has a box for each, so the person
brings in a site's passwords, its cookies, both or neither. It is the
person's alone:
`devhub --tell run import_from_browser` is refused, for an Agent and a
terminal alike, saying to ask the person. Each saved password becomes an
ordinary entry, as `logins add` makes one
(`apps/desktop/src/main/secrets/loginImport.ts`):

- **Where:** the namespace `devhub://web`, named `<site>-<n>` (the site the
  sheet showed it under, and the first number no entry and no stored value
  of `web` has): `devhub://web/example.com-1`. The password goes into the
  store (above) at that reference; the record holds the origin (the saved
  password's `signon_realm`, as an origin), the user id (its user name) and
  the hint `imported from Microsoft Edge（<profile>）` (or `Google Chrome`).
- **Again:** an entry of `devhub://web` already there for the same origin
  and user id — from an earlier import, or added by hand — keeps its
  reference and its other hints; its password is replaced, and the hint is
  added if it lacks it. Importing again updates and never doubles. Entries
  of other namespaces are never touched.
- **Sources:** `devhub://web` is in `[credentials] sources` by default, so
  Agents find the entries at once. When it is not, the notice says so, with
  the line to add (`sources = [..., "devhub://web"]`); the import does not
  change the settings.
- **What is said:** counts only — new, updated, left out (an app's or a
  federated sign-in, no user name, no password) and failed — never a value.
  Remembered approvals and kept values are dropped, as after `secrets set`.

On macOS, reading the browser's key makes macOS ask the person whether the
Keychain item `Microsoft Edge Safe Storage` (or `Chrome Safe Storage`) may
be used; DevHub reads it through `/usr/bin/security`, so the prompt is
expected to name `security`, and may ask for the login password. The sheet
says so before it happens. On Linux the key comes from the keyring, as for
cookies.

### What to verify on a Mac: the import

Built on the facts `docs/decisions/secrets.md` gathers, which were taken
from search summaries of Chromium's and Microsoft's pages, not read from the
pages themselves, and not yet run against a real Edge. On a Mac with Edge (and Chrome) holding saved
passwords:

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
from `-H @-`, so the second reference holds the whole line,
`Authorization: Bearer …`). Everything after `--` is the program and its
arguments, word for word. Each reference must be in `[secrets] for_agents`.

**Never in an argv.** Any process of the machine can read a program's
arguments (`ps`). An argument that holds a reference (`devhub://…`,
`op://…`) is refused, not expanded, and so is a program that takes a
secret only as an argument: there is no way to hand it one. A program that
expands a variable into another program's arguments (`sh -c 'curl -H
"Authorization: Bearer $TOKEN"'`) puts the value there all the same.

**The grant.** 「コマンドと SSH にシークレットを渡す」
(`secrets_for_programs`) is per Agent, in the same
status bar item as the browser grants, a group of its own under them:
`Toggle This Agent's Access: Pass Secrets to Commands and SSH`
(`agent_access_secrets_for_programs`), or `devhub --tell agent-access
<agent> secrets_for_programs=on`. The phone cannot set it.

Every Agent starts at `[secrets] agent_access`, as the browser grants
start at `[browser] agent_access`; both are off by default and are set in
Settings, General, 「エージェントの許可の既定」, or in the file:

```toml
[secrets]
agent_access = ["secrets_for_programs"]
```

The setting is only where an Agent starts: the person's check or uncheck
for one Agent is that Agent's for this run, kept nowhere, and from then on
a change of the setting does not move it. An Agent the person has not set
follows the setting as it is now, so changing it reaches such Agents at
once, running ones included (as `[browser] agent_access` does). Any change
of the settings drops every remembered approval. Turning the default on
does not skip anything else: each use is still approved (below). The
setting is the person's; the record of what can write it is
`docs/decisions/secrets.md`, record 8. Without it `secrets exec` is refused, saying
it is off and how it is turned on. Turning it off drops that Agent's
remembered approvals. The same grant covers an Agent's ssh ("SSH", below).

**Approval.** Every run is approved, whoever asks: a question in DevHub's
window naming the Agent, every reference, the whole command line and the
directory, with 「実行しない」; Touch ID follows on a Mac that has it, and
elsewhere the button is the approval, said as the weaker one. As for a fill,
`pane answer` cannot answer it, `devhub --tell secrets approve <request>`
can where there is Touch ID, and it is refused after two minutes. A terminal
that is not an Agent's needs no grant but is asked just the same: who a
terminal is cannot be proven. When every reference's source is in
`[secrets] remember_until_quit`, an approval holds for the same Agent,
references, command line and directory until DevHub quits; a terminal that
is not an Agent's is asked every time.

**How it runs.** On the machine the asking `devhub` runs on (an SSH host's
Agent: that host), in the directory it ran in, in that machine's login
environment, with no terminal: its output is not a TTY. Each variable is
delivered as a launch's are (above): a 0600 file of DevHub's own that a few
lines of shell read and delete just before the program starts; whatever a
start left is removed after it. The stdin value goes down the program's
stdin pipe. It is stopped after ten minutes. The answer is the program's
exit code, stdout and stderr (up to 1 MiB and 256 KiB; a cut output loses
its last characters too, where a value's beginning could stand unmasked),
masked like every answer (above). A program that ends with another code
than 0 makes `devhub` fail too, with the same output.

**What masking cannot stop.** The program has the value: it can send it
anywhere, write it to a file, or print it transformed. That is why each run
is approved with its command line in view.

Every run, and every refusal, is a line of `credentials-audit.jsonl`
(`devhub --tell secrets log`): who, the command line, the directory, the
references, how it was approved and how it ended; never a value.

## SSH

ssh's passwords, key passphrases and private keys are DevHub's to answer,
for DevHub's own SSH Workspaces and for an Agent's `ssh` (and `git` over
ssh). A key and its passphrase never leave DevHub: its own agent signs. A
password is handed to the program that asks for it, which nothing proves
is ssh, so an Agent's every password is approved on its own.

**How DevHub's own ssh gets in.** Each way in has one place, and ssh tries
them in the order the host and `~/.ssh/config` allow, as any ssh does;
nothing is chosen per host in DevHub:

| Way in                                                 | Where it is set                                                                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A password                                             | A login of origin `ssh://<host>` (below)                                                                                                       |
| A key DevHub holds                                     | `[[ssh.keys]]` (below)                                                                                                                         |
| A key in your own ssh-agent (1Password's, `ssh-add`'s) | `[ssh] agent`, or the `SSH_AUTH_SOCK` DevHub was started with (below)                                                                          |
| A key file without a passphrase                        | Nothing: ssh reads it, as ever                                                                                                                 |
| Tailscale SSH                                          | Nothing: the host decides; a `check` rule's sign-in is said by DevHub (`docs/remote-ssh.md`, "Opening a host, and Tailscale SSH's check mode") |
| Kerberos (GSSAPI)                                      | Nothing: the OS's, as `ssh_config` says (`docs/remote-ssh.md`)                                                                                 |

```toml
[ssh]
agent = "~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"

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

An entry has a `key` (a reference holding the private key's text) or a
`file` (an absolute or `~/` path), not both. `passphrase` is a reference
to the key's passphrase, for an encrypted key. A `file` with a
`passphrase` is DevHub's to hold, as a `key` is: its agent reads the file
and decrypts it with the passphrase itself, so ssh never asks for the
passphrase. A `file` without one is ssh's to read, as ever. `hosts` limits
a `key` to those hosts; it is not taken with `file` yet. Formats: OpenSSH's own (`ssh-keygen`'s default; encrypted with
bcrypt and AES-CTR, CBC or GCM), and PEM/PKCS#8 (RSA, ECDSA, Ed25519).
Ed25519, RSA (SHA-2 signatures) and ECDSA P-256/384/521. FIDO (`sk-`),
certificates and DSA are refused, saying so. No dependency was added: the
key formats, bcrypt_pbkdf and the agent protocol are DevHub's own
(`apps/desktop/src/main/secrets/ssh/`).

**DevHub's ssh-agent.** A `key` entry, and a `file` entry with a
`passphrase`, is held by DevHub's own ssh-agent, in main, read from its
reference or its file at each signature, decrypted in memory and never
written to disk. ssh uses the agent's copy of a key file it would offer
(its default names, or an `IdentityFile`) by its public half, which an
OpenSSH-format file or a `.pub` beside it gives without the passphrase.
A key DevHub cannot open (a wrong reference, a format it does not read, a
file it cannot read) is not listed, and a `failed` line of `secrets log`
(action `ssh-identities`) says why; ssh then falls back to the file and
asks for its passphrase, which the askpass refuses.
It listens on a socket per Agent and one per host DevHub's own ssh goes
to, in `<userData>/ssh-agent` (0700; `~/.devhub/ssh-agent/<profile>` when that
path is too long for a socket). Every socket passes the rest through to
your own agent (`SSH_AUTH_SOCK` as your login gave it, 1Password's SSH
agent included): its keys are listed after DevHub's and it signs for them
as ever, asking what it asks. A key with `hosts` is used only on a
connection that has told the agent its host (OpenSSH's
`session-bind@openssh.com`, sent by OpenSSH 8.9 and later): the host key
it names must be one `known_hosts` has for one of the `hosts`, as
`ssh-add -h` matches; on any other connection the key is not listed and a
signature is refused. On a forwarded agent (`ssh -A`, seen through the same
extension) DevHub's keys are never offered.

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

The connection must not be forwarded, and only that session's login is
signed. Any other connection to it is given your own agent alone, as an
Agent without the grant is: no `session-bind`, another host, a forwarded
one, or any other data. A refused line of `secrets log` (action
`ssh-identities`) says why and what to check. These fail closed this way
too, so DevHub's keys do not reach them:

- a host whose key is a certificate (`@cert-authority`): DevHub's agent
  does not read host certificates yet;
- a bastion reached by a `ProxyCommand` that runs another ssh, whose bind
  names the bastion;
- an ssh older than OpenSSH 8.9.

An approval remembered for an Agent's signature (`remember_until_quit`)
is kept only on a connection bound to its host. On an unbound one the host
is unknown, so each signature there is asked.

What this does not defend:

- **A program that logs into DevHub's own socket's host.** A program of
  yours (an Agent's included) that finds DevHub's own socket for a host
  and logs into _that_ host is signed for without a question. It can log
  in as any user there that the key is authorized for, with any of
  DevHub's keys that has no `hosts`, and for as long as DevHub runs: the
  socket stays after the Workspace is closed. While the Workspace is open,
  the host's ControlMaster socket (`<userData>/ssh/…`) already lets any of
  your programs run commands there, as your Workspace's user.
- **`known_hosts` is trusted as written.** A program that appends one line
  to it (another host's key under a Workspace's name) is signed for, for
  that other host, without a question. The same goes for `~/.ssh/config`
  (a `HostKeyAlias` or `ProxyJump` that names another host).
- **Another Agent's socket.** An Agent that uses another Agent's socket is
  that Agent there: it has that Agent's grant, and that Agent's signatures
  remembered until quit for a key and host. The question names the
  socket's Agent, not the program that connected. Nothing in the agent
  protocol says which process is asking: no peer credentials, and nothing
  a stock `ssh` sends.
- **Anything a process running as you can already do,** such as reading
  another process's memory or environment.

Your own agent's keys are passed through on every socket, as before,
under that agent's own rules (`docs/decisions/secrets.md`, records 5 and
6).

**`[ssh] agent`: your agent for DevHub's own ssh.** The agent DevHub
passes through to is, by default, the `SSH_AUTH_SOCK` it was started with.
A different one — 1Password's SSH agent above all, whose socket is not
`SSH_AUTH_SOCK` unless you made it so — is named by its socket's path
(absolute or `~/`; settings, General, SSH):

```toml
[ssh]
agent = "~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"
```

DevHub's own ssh to a host then runs on DevHub's socket for that host
(even with no `[[ssh.keys]]`), and that socket passes through to `[ssh]
agent` instead of `SSH_AUTH_SOCK`, under the rule that shows DevHub's keys
there: only on a connection `session-bind` binds to the host, and it is
asked only for a listing and that session's login's signature (nothing
else: no keys added or removed, no lock). Any other connection to the socket (no
bind, another host, a forwarded one) gets the `SSH_AUTH_SOCK` agent alone,
as before. **An Agent's socket never reaches `[ssh] agent`**, with the
grant or without: it passes through to `SSH_AUTH_SOCK` as ever. That
agent asks what it asks (1Password's approval) and sees DevHub as the
program asking. A socket that does not answer is a `failed` line of
`secrets log` (action `ssh-identities`, target `[ssh] agent`) with what to
check, and the connection goes on without it. `[ssh] agent` is not a
secret and holds none: it is a path, and the keys stay in that agent.

`IdentityAgent` in `~/.ssh/config` (1Password's setup guide writes one)
still wins over all of this: ssh then talks to that agent directly, and
DevHub's keys and `[ssh] agent` are not used for those hosts. With `[ssh]
agent` set, that line is not needed for DevHub.

**Shown only with the grant.** Listing a key means reading it (its public
half is in the reference, and reading an `op://` one can make 1Password
ask you). So an Agent's socket shows DevHub's keys only while that Agent
has the 「コマンドと SSH にシークレットを渡す」 grant, checked again at each
request: without it, every request goes to your own agent alone and no
reference is read for it. This is the one place a missing grant hides
something rather than saying it is off (the agent protocol has nowhere to
say it without listing the key): the first listing on each connection is a
refused line of `secrets log` (action `ssh-identities`) with the reason, and
the /devhub skill tells the Agent. DevHub's own ssh is not affected.

**The askpass.** ssh asks a password through `SSH_ASKPASS`, here a
program of DevHub's that runs `devhub --tell secrets askpass`, with
`SSH_ASKPASS_REQUIRE=force`, so ssh never prompts on a terminal. DevHub
answers OpenSSH's password prompts only: `<user>@<host>'s password:` and
the keyboard-interactive `(<user>@<host>) Password:`. A key's `Enter
passphrase for key '<path>':` is always refused: a key DevHub has the
passphrase for is in its agent, so ssh asking means it did not use the
agent (an `IdentityAgent`, a changed `SSH_AUTH_SOCK`, an Agent without
the grant) or the key is not in `[[ssh.keys]]`, and the refusal says
which. Anything else — a host key's `Are you sure you want to continue
connecting`, a PIN, a confirmation, a server's own question — is refused
with a sentence on ssh's stderr: accepting a host key is the person's
decision, made by connecting once themselves. The password is printed to
the askpass's stdout, which is ssh's pipe: `secrets askpass`'s answer is
the one `devhub --tell` answer not masked, and it is never logged. Nothing
proves that ssh is the one asking: an Agent that runs `secrets askpass`
itself reads the password. So a password for an Agent, or for a terminal
that is not an Agent's, is approved every time, whatever
`remember_until_quit` says, and the approval says that the password is
handed to the program that asked. Signatures have no such gap, since a key
never leaves DevHub.

**DevHub's own SSH Workspaces** use the matched password and the
configured keys without asking each time: that is what the person set up.
Their ssh keeps `BatchMode=yes` unless DevHub could answer a password
prompt for the host: a DevHub login for `ssh://<alias or HostName>`, or a
1Password vault among `sources`. A key, `file` or `key`, is DevHub's
agent's, on its own socket. Then it runs with
`BatchMode=no`, `NumberOfPasswordPrompts=1` and the askpass forced, so it
never waits at a prompt nobody sees; a refused prompt fails the opening as
a host without a key does, and the refusal's reason is in `secrets log`. Its askpass proves it is
DevHub's own with a token of the run, given on its stdin.

**An Agent's ssh** (on this machine) runs with `SSH_AUTH_SOCK` set to its
own socket and the askpass forced. Each password and signature needs the
「コマンドと SSH にシークレットを渡す」 grant (`secrets_for_programs`,
"Programs") and the person's approval, in the same question as `secrets
exec`'s (naming the Agent, what is used and for which host). `[secrets]
remember_until_quit` holds a signature's approval until DevHub quits as
there; a password's, never. Without the grant, a password prompt is refused
with how to ask for it, and the socket shows none of DevHub's keys (above).
A terminal that is not an Agent's is approved every time. An Agent's socket path outlives
DevHub's quit (its host runs on in tmux) and listens again at the next
start; while DevHub is not running, that Agent's ssh reaches no agent at
all, the person's own included.

Every answer, signature and refusal is a line of `credentials-audit.jsonl`
(`devhub --tell secrets log`, road `ssh`): who, which login, key or file,
the host, how it was approved; never a value.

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
  through `[ssh] agent` for a Workspace's opening (its prompt naming
  DevHub, a quiet opening with it, the socket path with its space); an
  `IdentityAgent` in `~/.ssh/config`, which bypasses `SSH_AUTH_SOCK` and so
  DevHub's agent;
- a `known_hosts` with hashed names and `@revoked` lines for `hosts`; a
  host reached through `ProxyJump` (each hop binds its own session);
- the macOS socket path length under `~/Library/Application Support`;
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

## Moving to references

Before references, a secret was a bare name (`cursor-api-key`): a Keychain
item `devhub.<name>` or a file `<state>/secrets/<name>`, and settings named
it by that name. Those settings are now refused, each refusal naming the
command that moves them:

```sh
devhub --tell secrets migrate
```

or, from the window, the command line's **シークレットを参照に移す**
(`migrate_secrets`).

It moves, and prints what it moved and rewrote (never a value):

- each old item of the store to `devhub://local/<name>`, writing the new one
  before deleting the old. An item whose new place already holds the same
  value is only deleted; one whose new place holds another value is left,
  and said, with where to remove each side;
- `[claude] api_key_secret = "n"` and `api_keys = ["l"]` to
  `api_keys = ["devhub://local/n", "devhub://local/anthropic-api-key.l"]`;
- `[claude] api_key_env` is removed, and said: DevHub does not read an API
  key from the environment any more; store the key and list its reference;
- a profile's and `[orchestrator]`'s `secrets = { V = "n" }` to
  `secret_env = { V = "devhub://local/n" }`;
- an extension's `secrets = { slot = "n" }` to
  `{ slot = "devhub://local/n" }`.

The settings file is rewritten in place through the settings writer, so
comments and order stay. Run again, it finds nothing and changes nothing.

An Agent an earlier DevHub started keeps its profile's keys in the state
file; those are read as `devhub://local/<name>` now, so such an Agent's
restart finds its key once `secrets migrate` has moved the store; until
then, the restart is refused naming `secrets migrate`.

## Not in this version

- **The 1Password SDK**: 1Password is read through `op` only (above).
- **Editing logins in the Settings window**: the commands above only.
- **SSH on another machine's Agents**: an Agent on an SSH host gets no
  `SSH_AUTH_SOCK` or askpass of DevHub's (no agent forwarding either); its
  ssh is that host's.
- **FIDO keys, certificates and DSA** in `[[ssh.keys]]` (`sk-*`, `*-cert-v01`,
  `ssh-dss`): refused, saying so. Keep them in your own agent, which DevHub
  passes through.
- **1Password's SSH agent as a source of `[[ssh.keys]]`**: it is reached only
  through pass-through (`[ssh] agent`, or your `SSH_AUTH_SOCK`), never read
  by DevHub.
- **`[ssh] agent` for an Agent's ssh, or per host**: one agent, for
  DevHub's own connections (`docs/decisions/secrets.md`, record 9).
- **The Keychain through Security.framework** from DevHub's process: the
  store still runs `/usr/bin/security` (above). How macOS asks about an
  item the Keychain module would write, when another program reads it, is
  not settled.
- **Delivery through a pipe** instead of a file: values are delivered in the
  file above, deleted on read, `secrets exec`'s variables included (its
  `--stdin` value goes down the program's stdin pipe).
- **Output streamed as it comes**: `secrets exec` answers once, when the
  program ends.
