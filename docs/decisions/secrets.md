# Secrets and credentials: decision records

Why DevHub's secrets and site credentials are as they are. Append-only, the
oldest first: a record is never edited to match a later change; a later
decision is a new record that names the one it changes.

Record 1 was written before any of it was built: there is no specification
yet. It is the design; `docs/secrets.md` is written with its first step
(see "The steps") and says only what is. Paths without a prefix are under
`apps/desktop/src/`. Facts from outside this repository are cited by URL
in "Sources". None of those pages was read in full: each fact was taken
from a search engine's summary of it, so every one is to be checked before
it is built on; the ones the design leans on are listed again under "What
to verify on a Mac".

## 1. One kind of reference, resolved where it is used (2026-12)

### The requirements

As given:

- 「宣言するシークレットよく考えたらいらない気がする。設定でdevhub.anthropic-api-keys = ["devhub://xxx", "op://xxx"]みたいに直接書けばよい。暗黙で呼ばなきゃいいだけで」
  (A table that declares the secrets is not needed after all: write the
  references straight into the setting, such as an API-key list of
  `devhub://…` and `op://…`. It is enough that nothing is ever substituted
  implicitly.)
- 「あとパスワード入れていいかとかはエージェントのブラウザに対するアクセス許可のなかに入れて。face idとは別で。」
  (Whether an Agent may enter passwords goes among its browser grants,
  separate from the biometric approval.)
- 「これらの権限がなくて使えない場合は、ツールを見せないのでなく、オフにされてる旨を伝えてね。全体としてエラーは、それだけを見て次に何を求められてるのかエージェントが分かるようにしてほしい」
  (When a grant is missing, do not hide the tool: say that it is turned
  off. Every error, read alone, tells the Agent what is asked of it next.)

Standing, in summary (not quoted):

- No central declaration table and no implicit substitution syntax. A
  secret is named only in a settings field whose type is "secret
  reference", as a URI: `devhub://<namespace>/<name>` (DevHub's store) or
  `op://<vault>/<item>/<field>` (1Password). An `op://…` string in an
  ordinary text field stays text. Code never builds a name. A value is
  resolved only where it is used, into a type that cannot be turned into
  text or logged. DevHub can say, per reference, which fields use it.
  `api_key_secret`, `api_keys`, a profile's `secrets` and an extension's
  `secrets` become this one mechanism, at once; Keychain items already
  there move with a command.
- Remembering an approval until DevHub quits is a value per source, not
  per reference.
- Site credentials are not declared: they are matched by the page's origin
  in the configured sources. An Agent asks to fill a login; DevHub finds
  the matching items; when several match, one is chosen by user id (the
  Agent may name it, or the person picks at approval); the person
  approves each fill with Touch ID; DevHub fills the fields itself; the
  Agent learns only that it was filled and how long the value was. DevHub's
  own entries carry the id, the password and free hints the Agent may read.
  Every fill is logged.
- A per-Agent browser grant 「ログイン情報を入力する」 in the status bar's
  popup.
- Every value from a source is masked wherever an Agent can see it; on a
  tab where a secret was filled, the Agent's own JavaScript and raw CDP are
  blocked for that page, while DevHub's fixed actions still work. Decide
  whether a store of non-secret parameters is still needed.
- Usable by commands DevHub runs for an Agent, not only by the browser,
  with output masking and its limits stated.
- Sources: 1Password for the person's own credentials; Edge's saved
  passwords, imported together with its cookies, for work.
- Every refusal complete on its own; the phone gains no capability.

### Where it starts

What the code does now, which this record replaces.

**One store, named by flat names.** `main/secrets/secretStore.ts` is the
login Keychain on macOS — one generic password per secret, service
`devhub.<name>`, account `devhub`, written through `security -i` with the
value hex-encoded on stdin (`secretStore.ts:7-10`, `214-227`) — and 0600
files in `<state>/secrets/` elsewhere (`secretStore.ts:11-13`, `64-122`). A
name is `SECRET_NAME`, lower case, digits, `.`, `_`, `-`, at most 64
(`model/secretRef.ts`); it has no `/`. The store is the person's alone
from the CLI: `devhub --tell secrets set|list|delete`
(`main/cli/tell/command.ts:512-523`, `main/cli/tell/service.ts:7732-7780`),
refused to an Agent (`service.ts:1977-1982`).

**Four ways settings name a secret, each its own.**

| Where                        | Today                                                                                                                                                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[claude] api_key_secret`    | a store name (`model/config.ts:736-737`), checked by `claudeProblem` (`config.ts:2841-2844`); `api_key_env` names a variable instead (`config.ts:738-739`)                                                                 |
| `[claude] api_keys`          | labels; code **builds** the name `anthropic-api-key.<label>` (`config.ts:755-768`, `main/agent/apiKeyPool.ts:11-15`, `67-69`)                                                                                              |
| `[[agent_profiles]] secrets` | `{ VAR = "<store name>" }` (`config.ts:378-385`, parsed at `3171-3195`, checked at `2551-2560`)                                                                                                                            |
| `[extensions."o/r"] secrets` | `{ slot = "<store name>" }` (`config.ts:891-892`, `2021-2028`, `2093-2095`; `ipc/extensionBroker.ts:90-91`); read and written by `main/extensions/secrets.ts:13-38`; the spec's section is `docs/extensions.md`, "Secrets" |

**Main never holds a launch's value.** A profile's secrets reach a program
as `SecretLocation`s — where each one is — and a few lines of shell read
them just before the program starts (`main/secrets/secretLaunch.ts:1-16`,
`56-93`; the terminal launch script at `main/terminal/launchScripts.ts`).
The SDK backend is told `--devhub-key keychain <service>` and reads the key
itself (`main/agent/conversation/claude/sdkBridgeMain.ts:8`, `93-110`). On a
remote host, main reads the value and writes it into a 0600 file there over
the connection's stdin (`placeSecret`, `secretLaunch.ts:137-213`).

**Whether a key is there is asked without reading it.** `KeyProbe` asks the
Keychain for the item's attributes only (no `-w`, so no prompt and no
value) and keeps the answer 30 s (`main/agent/apiKeySource.ts:45-57`,
`72-96`, `99`, `109-173`); the billing switch and the key pool choose only
a key that can be read (`apiKeyPool.ts:71-79`; `docs/claude-billing.md`,
"Where the key is").

**Plain keys are refused by a name rule.** A profile variable whose name
says it holds a key, or a `--api-key`/`--token` argument, is refused at
start (`model/profileSecrets.ts`), and the
Settings window is sent a mark in its place (`PLAINTEXT_KEPT`,
the same file).

**Redaction exists twice.** The extension broker replaces every value it
handed out by exact match (`extensionHost/broker/callLog.ts:141-157`); the
LSP trace has its own rule by key name and shape (`docs/language-servers.md`, "The LSP trace").
The browser's audit log keeps typed text by length only
(`main/browser/audit.ts:1-11`, `driver.ts:646-649`).

**Cookies already come in from Chrome and Edge.** The person picks a
profile and sites; the store is read from a copy deleted at once; the
Safe Storage key comes from the Keychain (`<name> Safe Storage`, account
`<name>`) on macOS and from `peanuts` or the keyring on Linux; values are
decrypted in main and set into the kept profile
(`main/browser/cookieImport.ts:1-18`, `chromiumStore.ts:37-54`, `166-182`,
`227-251`, `cookieKeys.ts:79-119`, `cookieCrypto.ts:1-19`, `58-93`;
`docs/browser.md:1220-1269`).

**Browser grants are per Agent.** `full_session`, `private`, `send_files`,
`receive_files` (`model/grants.ts:31-37`); the phone sets only the
two container grants (`grants.ts:40-49`); a refusal names the
grant and where it is checked (`docs/browser.md:634-736`).

**The Keychain knows DevHub by its bundle identifier.** An ad-hoc
signature's designated requirement is the code hash, so each build would
be a stranger to items the last one wrote; the bundle is re-signed with a
requirement naming the identifier instead (`scripts/darwin_bundle.py:236-272`).
DevHub's own secrets do not rely on it: they are written and read by
`/usr/bin/security` (`secretStore.ts:142-147`), so the item's access list
names `security`, not DevHub.

**The prior request** is one line with no
comments: browser passwords and SSH keys could be managed, but managing
them oneself is risky. It records the worry, not a design.

### What was decided

#### A reference, and the fields that take one

A **secret reference** is a URI of one of two schemes:

- `devhub://<namespace>/<name>`: DevHub's own store. `<namespace>` and
  `<name>` are each a `SECRET_NAME`. Nothing else (no query, no
  fragment, no third segment).
- `op://<vault>/<item>[/<section>]/<field>`: a 1Password field, in
  1Password's own secret-reference syntax, parsed as 1Password documents
  it (the 1Password docs, "Secret reference syntax"). DevHub does not
  re-specify it: it is handed to the source as written.

It is a type, `SecretRef` in a new `model/secretRef.ts`, made only by its
parser. A field is of that type because its declaration says so, never
because its text looks like one: `[claude]`, the profiles and the
extensions' tables are parsed by hand in `model/config.ts` (not through
`model/schema.ts`, whose own header excludes formats: `schema.ts:14-17`),
so each of those fields calls the one parser, and the settings reference
(`model/configReference.ts`) gives its type as `secret reference`. Where a
schema-driven setting needs one later, `schema.ts` gains one leaf type,
`secret`, parsed by the same function; it adds no pattern language.

**The fields** (the big-bang replacement):

| Field                                 | Was                           | Becomes                                                                                            |
| ------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------- |
| `[claude] api_keys`                   | labels, names built from them | a list of references, used in order; one key is a list of one                                      |
| `[claude] api_key_secret`             | a store name                  | removed (one key is `api_keys = ["…"]`)                                                            |
| `[claude] api_key_env`                | a variable's name             | open question 1 (it is neither scheme)                                                             |
| `[[agent_profiles]] secrets`          | `{ VAR = "<name>" }`          | removed; the reference is the variable's value in `env`                                            |
| `[[agent_profiles]] env`              | text                          | each value is text **or** a reference (below)                                                      |
| `[orchestrator] env`                  | text                          | as a profile's `env`                                                                               |
| `[extensions."o/r"] secrets`          | `{ slot = "<name>" }`         | `{ slot = <reference> }`                                                                           |
| `[credentials] sources` (new)         | —                             | a list of _source_ prefixes, for logins (below)                                                    |
| `[secrets] for_agents` (new)          | —                             | the references an Agent may ask to use at run time (a command, a field that is not a login; below) |
| `[secrets] remember_until_quit` (new) | —                             | a list of source prefixes whose approvals and values last until DevHub quits                       |

**An environment's values.** `env` is the one place a value may be text or
a reference, because a variable is exactly what a program reads a key
from. The rule is 1Password's own for `op run` — a variable whose value is
a secret reference is resolved, any other is passed as it is (the
1Password docs, `op run`) — narrowed to a whole value: a value that
begins with `devhub://` or `op://` is a reference and must parse as one,
or the profile is refused with the reason (it is never quietly passed as
text). Nothing inside a longer value is ever substituted
(`Bearer op://…` is refused, not expanded: a program that needs a prefix
gets the bare value and adds it). The plain-key rule stays as it is
(`plaintextSecrets`): a variable named like a key with a value that is not
a reference is refused at start, and its message now says to write a
reference (`GITHUB_TOKEN = "devhub://local/github-token"`). The Settings
window shows references as they are: a reference is not a secret.

**Code never builds a name.** `apiKeyPoolSecret`, `isApiKeyLabel`
(`config.ts:765-773`) and the label column of `docs/multi-account.md`
go. The pool's "label" in its notices and log lines is the reference
itself.

**Who uses what.** One walker over the parsed settings,
`secretReferencesOf(config): { ref, path }[]` beside the parsers, is the
only list: `devhub --tell secrets refs` prints each reference with the
settings paths that name it (`devhub://work/anthropic-api-key
claude.api_keys[0]`), the Settings window shows the same beside each
reference field, and the migration (below) reads it. It never resolves
anything.

#### DevHub's store, addressed by reference

`devhub://<namespace>/<name>` is stored where `devhub.<name>` is today,
with the URI as the key:

- **macOS**: a generic password, service `devhub://<namespace>/<name>`,
  account `devhub`, written and read exactly as now (`security -i`, `-X`
  hex on stdin; `find-generic-password -w`). `list` reads `dump-keychain`'s
  attributes as now, matching `"svce"<blob>="devhub://…"`.
- **Linux**: `<state>/secrets/<namespace>/<name>`, each directory 0700,
  each file 0600, by `FileSecretStore`'s rules (a file others can read is
  refused).

`SecretStore`'s methods take a `DevhubRef` instead of a name; `locate`
goes (main resolves, below). The CLI's verbs take references:
`devhub --tell secrets set devhub://work/anthropic-api-key` (value on
stdin, as now), `list [<namespace>]`, `delete <ref>`, `refs`, `migrate`,
`logins …` (below). They stay the person's (`VerbCard.by`).

#### Resolved where used, into a value that cannot be printed

**`SecretValue`** (`main/secrets/secretValue.ts`): a class whose only
state is a `#private` field. `toString`, `toJSON`, `util.inspect.custom`
and `Symbol.toPrimitive` all give the mask (`●●●● (12 文字)`), so a value
passed to a log line, a JSON answer, an error or a template literal by
mistake is masked, not leaked. It crosses no IPC: structured clone copies
own properties only, and a `#private` field is not one (MDN, "The
structured clone algorithm"), so a `SecretValue` sent by mistake arrives as
`{}`. It is read by one method, `reveal(use)`, whose `use` names the
consumer for the usage log; the code that calls `reveal` is a short list
the tests hold (a guard test, as `pageIpc.test.ts` holds IPC handlers to
one guard): the delivery to a program, the browser's fill, the extension
broker's `secrets.get`.

**One resolver** (`main/secrets/resolver.ts`): `resolve(ref, why) →
SecretValue`, in main, at the moment of use: an Agent's launch, an SDK
bridge's start, a fill, a command's start, an extension's `secrets.get`.
Each source is an adapter behind it (`devhub`, `op`). Every value it
returns is added to the one redaction set (below) before it is returned.

This **changes "main never holds a value"**, deliberately, for three
reasons the code shows:

1. Masking needs the value. What an Agent sees through DevHub — a CLI
   answer, a snapshot, a relayed CDP event — can be masked only by
   something that knows what to mask, and only main is on all those roads.
2. A remote launch already has main read the value (`placeSecret`); the
   local launch reading the Keychain itself is the exception, not the rule.
3. 1Password's desktop-app integration authorizes a process tree or
   terminal session (the 1Password docs, "app integration security"); a
   reader in each launch shell would ask the person again for each start.
   One resolver in main is asked once per policy.

**Delivery to a program** keeps the reader lines and their refusals
(`secretReaderLines`), with one new place a value can be: a pipe. Where
DevHub spawns the program itself (the GUI Agent's host, the SDK bridge, an
MCP sign-in, a usage reader, a command run for an Agent), the values go on
an inherited descriptor, each length-prefixed as `placeSecret` already
sends one on stdin, and the reader lines read them from it before
`exec`; nothing touches a disk or an argv. Where DevHub cannot hand a
descriptor over (a tmux launch; a remote host), the value goes through
`placeSecret` as today, into a file of DevHub's own directory, removed when
the program's Agent ends and swept at DevHub's start. The SDK bridge's
`--devhub-key` takes `pipe <fd>` and `file <path>`; `keychain` goes, and
`env` with `api_key_env` if open question 1 removes it.

**Approval and remembering, per source.** A _source_ is a prefix:
`devhub://<namespace>` or `op://<vault>`. `[secrets] remember_until_quit`
lists sources; empty by default.

- For a source in it, a value once resolved is kept in main (as a
  `SecretValue`) until DevHub quits, and an approval the person gave (a
  fill, a command; below) holds for the same Agent and the same item and
  site (or command) until DevHub quits.
- For any other source, each use resolves again and each fill or command
  asks again. Resolving `devhub://` never asks the person: DevHub reads
  through `/usr/bin/security`, which wrote the item and so is in its
  access list, as `KeyProbe` and the launch shells read today. Resolving
  `op://` asks as 1Password decides (below).

A use the person configured in settings (an API key, a profile's
variable, an extension's slot) is not approved per use: writing the
reference was the approval. Only what an Agent asks for at run time — a
fill, a command with a secret — is.

**"No key, no switch" for a reference DevHub cannot probe.** `KeyProbe`
stays for `devhub://` (the item's attributes: no prompt, no value). An
`op://` reference cannot be probed without 1Password's authorization, so
it counts as readable until a resolution in this run fails; a failure
takes it out of the pool as a refusal for credit does now (with the
reason, one notice), and the bridge's existing fallback to the CLI
(`docs/claude-billing.md`, "Where the key is") covers a resolution that
fails at the bridge's start. With `op://` in `remember_until_quit`, the
person is asked once, at the first use.

#### Logins in the browser

**Where logins come from.** `[credentials] sources` lists sources, e.g.
`["op://Private", "devhub://web"]`. Nothing is declared per site: a login
is any item of a listed source whose website matches the page.

- **DevHub's entries** live in namespace `devhub://web` (any namespace
  listed works; `web` is the import's). An entry is the password in the
  store under its reference, and a record in `<state>/logins.json` (0600):
  the reference, the origins it is for, the **user id**, and free
  **hints** (`"admin test user"`, `"unverified email"`). The record holds
  nothing secret. `devhub --tell secrets logins add|edit|remove|list` is
  the person's; the Settings window lists and edits them.
- **1Password** items of category Login in the listed vault, matched by
  their website fields as 1Password's own autofill matches them — the
  registrable domain (eTLD+1, Public Suffix List; the 1Password support
  article "autofill behavior"), with an exact origin preferred. The item
  list with URLs and the username comes from the source without the
  password (`op item list --categories Login --vault … --format json`
  through the CLI, or the SDK's item overviews; which fields each returns
  is in "What to verify").

**Matching.** The page's top frame's origin. A login fills only the top
frame, or a frame of the same origin: a cross-origin frame (the classic
phishing frame) is refused, said. `http:` pages are refused for an
`https:` item. Matching is exact origin first, then registrable domain; a
login is never filled on an origin no item names.

**The verbs** (CLI, and the same as script and `browser_*` tool calls,
through the one driver):

    devhub --tell browser logins                 # candidates for the page in front
    devhub --tell browser fill-login [--user <id>] [--username-ref e3] [--password-ref e5]

`logins` answers each matching login's user id, source (`op://Private` or
`devhub://web`), title and hints — never a value — so an Agent chooses by
hint among many test ids. `fill-login` without `--user` and with several
candidates leaves the choice to the person at approval. The fields are
found as a password manager finds them (`input[type=password]`, the
`autocomplete="username"`/`email` field before it), or named by ref when
the page is unusual; a password goes only into an `input[type=password]`,
whoever named it, so an Agent cannot have it written into a field the page
shows or sends elsewhere (a comment box on the same site). The answer: `ログイン情報を入力しました: user alice@example.test、パスワード ●●●● (12 文字)。`
— the user id, since the Agent may name it anyway, and the password's
length.

**Approval.** Each fill asks the person, on the Mac, in a DevHub dialog
naming the Agent, the page's origin, the item (title, source, user id,
hints) and, when several match, a list to pick from; then Touch ID
(Electron's `systemPreferences.promptTouchID`, guarded by
`canPromptTouchID`). The standing rule that any prompt is answerable from
the CLI (`docs/decisions/layout.md`, record 1) is kept: `devhub --tell
secrets approve <request>` answers it — and still raises Touch ID, because
a CLI caller is identified by what its environment carries
(`DEVHUB_ORIGIN`, `main/cli/route.ts:26-29`, `main/terminal/tmux.ts`),
which any same-user shell can set. Without Touch ID (Linux, a Mac
without the sensor, a closed lid) the dialog's own button is the approval,
said in the dialog as the weaker one, and `secrets approve` is refused
there (it would be an Agent's shell approving itself): the refusal says to
answer in DevHub's window. A fill waits for the person at most
two minutes; then it is refused, said.

**The fill itself** is DevHub's, in main, through the tab's
`DebuggerMux` under DevHub's own identity (not an Agent client): focus the
field (`DOM.focus`), `Input.insertText` the value (keys and text take no
window focus: `docs/browser.md`, "Never in the person's way"), the same
for the user field. The value goes in one CDP command that no client is
relayed; it is never in a snapshot DevHub takes for the answer.

**A fill only into a clean document.** A secret written into a page the
Agent has already scripted could be copied anywhere by that script. So a
document is _touched_ once an Agent has, in it: evaluated or called a
function (`Runtime.evaluate`, `callFunctionOn`, `browser evaluate`, a
script's `evaluate`), added a script for new documents
(`Page.addScriptToEvaluateOnNewDocument`, which also touches every later
document of the tab), intercepted requests (`Fetch.enable`), or changed
the DOM through `DOM.*` setters. `fill-login` into a touched document is
refused, naming what touched it and to reload it first
(`devhub --tell browser navigate <url>`); an Agent's new-document scripts
on that tab are removed by DevHub before the reload counts as clean.

**After a fill, the page is locked.** From the fill until the document
goes (a main-frame navigation to a new document, or the tab closing): every
Agent's free JavaScript (`browser evaluate`, a script's
`evaluate`/`$eval`) and every raw CDP command an Agent client sends for
that target are refused; DevHub's fixed verbs (snapshot, click, type,
press, navigate, screenshot, wait) still work. A screenshot is refused
while a field DevHub filled is no longer `type=password` (a "show
password" toggle), since an image cannot be masked; the snapshot and every
answer are masked as everywhere.

**The log.** `<profile>/credentials-audit.jsonl`, beside
`browser-audit.jsonl` and by its rules (kept 30 days): time, Agent, tab,
origin, source and item (reference or 1Password item id and title), user
id, outcome (filled, refused and why, approved by Touch ID or by the
dialog, remembered approval). Never a value or a length beyond the one the
Agent was told. `devhub --tell secrets log` is the person's; the Agent's
`browser log` shows its own fills as `fill-login`.

**Scripts.** A script calls `await page.fillLogin({ user })` and gets
`{ user, filled: true, passwordLength }`. `docs/browser.md:1035`'s example
fills a `secret` variable no script API gives; it becomes `fillLogin`.

#### The grant

A fifth browser grant, `fill_logins`, label 「ログイン情報を入力する」,
short `ログイン`, in `BROWSER_GRANTS` and the status bar's popup
(`grants.ts:31-37`, `65-93`): the Agent may ask for fills at all.
Each fill still needs the person's approval; the grant is only whether the
Agent may ask. Off by default, kept nowhere, as the others are. It is
**not** in `PHONE_BROWSER_GRANTS` (`grants.ts:46-49`). It needs a
container grant too (`usesBrowser`).

Without it, `logins` and `fill-login` are still there and say so:

> このエージェント (`<agent>`) には「ログイン情報を入力する」の許可がないため、ログイン情報を入力しませんでした。マスターに、このエージェントのページのステータスバーにあるブラウザの項目で「ログイン情報を入力する」にチェックを入れてもらうよう頼んでください (そのまま伝えられる文: 「`<agent>` にログイン情報の入力を許可してください。ステータスバーのブラウザの項目にあります」)。許可を待つあいだ、何度も試さないでください。ほかのブラウザで代わりにログインしようとしないでください。

#### Masking

**One redaction set in main** (`main/secrets/handedOut.ts`), the
broker's `Redactions` (`callLog.ts:141-157`) moved there and made the only
one: every value the resolver returns and every password filled is
added, with its forms below; the extension broker's log uses it too.

**What it applies to — every road a value can reach an Agent through
DevHub:**

- the CLI's answers and errors (`TellAnswer.message` and `data`, one
  place in `service.ts` after the verb runs);
- the browser driver's answers: snapshots, `evaluate` results, page text,
  console lines, `browser log` (`main/browser/driver.ts`);
- a script's result, console and error (`main/browser/script.ts`);
- every CDP result and event relayed to an Agent client
  (`main/browser/cdpEndpoint.ts`, the one place both roads pass:
  `debuggerMux.ts`), including `Network` request bodies
  (`requestWillBeSent.postData`, `getRequestPostData`), where a submitted
  form carries the password;
- a command's output run for an Agent (below);
- the audit and notice lines.

**The mask** is `●●●● (<n> 文字)`. It says the length, as the audit log
already does for typed text.

**Forms matched**: the value as is, and its URL-encoded,
`application/x-www-form-urlencoded`, JSON-string-escaped, base64 and hex
forms; longest first (as `Redactions.masked` does). A streamed output keeps
the last `n - 1` characters back until the next chunk or the end, so a
value cut by a chunk boundary is still found.

**Its limits, said in the spec and here.** Exact matching cannot find a
value the program or page transformed (a substring, a hash, another
encoding, a value spread over several writes with other text between).
Values shorter than 4 characters are not masked (masking every `"1"` would
mask the page); such a value is said to be unmaskable when it is stored. A
value given to an Agent's own environment (a profile's variable) is the
Agent's: its own shell can print it, and no output passes DevHub on that
road. Masking stops accidents; the approvals and the locked page are what
stop an Agent that means to take a value.

#### No store of non-secret parameters

The earlier wish was a key–value store the CLI fills into an input box, with
some values marked secret and masked. With record 1 it is not needed:

- A non-secret value needs no store: a setting holds it as plain text, and
  an Agent types it (`browser type`).
- A login's non-secret part — the user id and the hints — is in the login
  record, readable by the Agent through `browser logins`.
- A secret value of a page that is not a login (a PIN, an API key typed
  into a console form) is filled with the same approval:
  `devhub --tell browser fill-secret --ref e7 <reference>`, with the same
  grant, approval, clean-document rule, lock and log as a login. The
  reference must be one the person wrote in `[secrets] for_agents`: an
  Agent names a reference, it never introduces one, so every reference in
  use is in a settings field and `secrets refs` lists it. A value has no
  site, so nothing binds it to an origin: the approval, which names the
  page's origin and the field, is its only control, and the log keeps the
  origin.

So there is one kind of thing — a reference — and every value from it is
secret. A `secret = false` flag is not added.

#### Commands that need a secret

    devhub --tell secrets exec --env GITHUB_TOKEN=op://Private/GitHub/token -- curl -H @- https://api.example.com/

Each reference must be in `[secrets] for_agents` (refused otherwise,
naming the field to add it to). DevHub resolves each `--env` reference
after the person approves, starts
the program with those variables (by the pipe delivery above), and gives
the Agent its stdout and stderr masked. `--stdin <reference>` puts a value
on the program's stdin instead (curl reads headers from `-H @-` since
7.55.0: the curl manual).

- **Approval**: the dialog names the Agent, each reference, the whole argv
  and the directory; then Touch ID, as for a fill; remembered by
  `remember_until_quit` for the same Agent, references and argv.
- **No argv expansion.** A value in an argv is readable by every process
  of the machine (`ps`), which is why DevHub already refuses
  `--api-key`/`--token` arguments (`model/profileSecrets.ts`). A program that
  only takes it in an argv is out of reach of this verb, said in its
  refusal.
- **Output**: through the masking above, with no TTY (as `op run`'s
  masking makes its output not a terminal: 1Password docs, `op run`).
  The program itself can send the value anywhere — a file, the network,
  an encoding the mask does not know — which is why each run is approved
  with its argv in view.

#### Sources

**1Password** is read through the **1Password SDK for JavaScript with
desktop-app authentication** (`DesktopAuth`), in main. Compared:

| Way in                        | Authentication                                                                                                      | Prompts                                                                             | Logins by URL                                          | Terms                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------- |
| `op` CLI, desktop integration | the 1Password app authorizes the calling terminal session (by tty on macOS)                                         | Touch ID per session; reported to prompt on every call from a process without a tty | `op item list --categories Login --format json` (URLs) | the CLI is 1Password's binary; needs a subscription                   |
| SDK, desktop-app auth (beta)  | the 1Password app authorizes the integration as it unlocks; access ends after 10 minutes idle or when the app locks | the app's own prompt, biometric                                                     | item overviews (websites: to verify)                   | MIT-licensed package, 1Password's API/SDK terms; needs a subscription |
| SDK, service account          | a token                                                                                                             | none                                                                                | yes                                                    | cannot read Personal, Private or Employee vaults; hourly rate limits  |
| Connect server                | a self-hosted server and token                                                                                      | none                                                                                | REST                                                   | no access to personal vaults; a server to run                         |

The person's own logins are in Private: service accounts and Connect cannot
reach them, and a token stored on the Mac would be one more secret
unlocking all the others. The CLI's per-terminal authorization fits a
person in a terminal, not a main process without a tty. The SDK's
desktop authentication is the one designed for a local app acting for the
signed-in person, and its 10-minute idle window is what
`remember_until_quit` sits on. Its beta status is an open question; the
adapter is one file, so the CLI can stand in behind the same interface.

**"Muse".** The integration that was mentioned is most likely **Muse**,
the personal agent listed on 1Password's partner page "Meta Muse", one of
the agents of **1Password for Agents** (announced October 2026: an agent
asks 1Password to sign in, the person approves in 1Password, and
1Password's browser extension fills the form outside the agent's view;
Login items of the Personal or Private vault only; approvals expire). It
is the same pattern as this record's, run by 1Password's extension in a
browser DevHub does not have. No public API for a self-built app to use it
was found (the related Secure Agentic Autofill is offered through
Browserbase). So DevHub does the fill itself, with the SDK reading the
item, and the identification stays an open question.

**Edge: passwords with the cookies.** The import becomes **Import Cookies
and Passwords from Chrome or Edge…**, one command, one profile, one site
sheet. Feasible from the existing code:

- The store is the profile's `Login Data` (and `Login Data For Account`,
  the account store), SQLite, read from a deleted copy exactly as
  `readCookieStore` reads `Cookies` (`chromiumStore.ts:227-251`); the rows
  are `logins` (`origin_url`, `signon_realm`, `username_value`,
  `password_value`; `blacklisted_by_user` rows are "never save" entries,
  skipped). Chromium's `login_database.cc` declares them.
- The values are encrypted by the same `os_crypt` as cookies — `v10`/`v11`,
  AES-128-CBC, the Safe Storage key from the Keychain (`Microsoft Edge Safe
Storage`, account `Microsoft Edge`, already in `CHROMIUM_BROWSERS`)
  — so `cookieKeys` gives the key unchanged and the person is asked by
  macOS once for both. `decryptCookieValue` checks a SHA-256 of the host
  before the value (`cookieCrypto.ts:72-85`), which is the cookie
  database's and not the password database's: the decryption splits into
  `openWith` (shared) and two callers.
- The site sheet (`model/cookieSites.ts`) lists each site once with its
  cookie and password counts; banking, mail and sign-in sites start
  unchecked as now.
- Each chosen password becomes an entry in `devhub://web`: the value into
  the store under `devhub://web/<site>-<n>`, the record with origin
  (`signon_realm`), user id (`username_value`) and a hint `imported from
Microsoft Edge（<profile>）`. An entry already there for the same origin
  and user id is replaced, said.
- The notice counts passwords as it counts cookies, with failures by
  reason.

#### Refusals, and the phone

Every refusal says what happened, why, and what to do next, in Japanese as
the Agents' other refusals do, and is final in itself. Examples:

- No source matches: 「`https://console.example.test` に合うログイン情報は、[credentials] sources (op://Private, devhub://web) のどれにもありませんでした。マスターに、このサイトのログイン情報を DevHub か 1Password に登録してもらうよう頼んでください。再試行しても結果は変わりません。」
- Several match, no `--user`, and the person closed the dialog: 「マスターが選ばずに閉じたため入力していません。候補は `devhub --tell browser logins` で見られます。使う ID が分かっているなら `--user <id>` を付けてもう一度頼んでください。」
- Touch ID refused: 「マスターが Touch ID で承認しなかったため入力していません。理由を聞かずに繰り返さないでください。必要ならエスカレーションで、何のためにどのサイトに入りたいかを伝えてください。」
- Touched document: 「このページではエージェントがスクリプトを実行したため (Runtime.evaluate, 14:02)、ログイン情報を入力しません。`devhub --tell browser navigate <url>` で読み込み直してから、もう一度 fill-login してください。」
- Locked page: 「このタブにはシークレットを入力したため、このページが変わるまで evaluate と CDP の直接の命令は使えません。snapshot、click、type、take-screenshot は使えます。」
- 1Password locked or not running: 「1Password が応答しなかったため (アプリがロックされているか起動していません) op://Private の項目を読めませんでした。マスターに 1Password を開いてもらってから、もう一度試してください。」

**The phone gains nothing.** No secret listing, no login list, no fill, no
approval, no exec from the phone or the web surface; the new grant is not
in its sheet; a phone request for any of them is refused saying it is the
Mac's only.

### Threat model

The trust boundary is the user account, as for the control socket and the
CDP endpoint (`docs/browser.md`, "Security"). An Agent runs as the person,
on the person's machine.

- **Same-user processes can read the stores.** An Agent's own shell can
  run `security find-generic-password -s devhub://… -w` (the item's access
  list admits `/usr/bin/security`, which DevHub itself reads through), read a
  0600 file, or run `op read` and meet 1Password's own prompt. DevHub does
  not stop that and does not claim to; the person's protection there is
  macOS's and 1Password's prompts. What this record guarantees is that
  DevHub hands no value to an Agent and shows none on its own roads. An
  Agent profile that must not reach a source runs on a host without it.
- **DOM readback.** After a fill the value is in the page's DOM. An Agent
  reads the page only through DevHub: snapshots and text are masked; its
  own JavaScript and raw CDP are refused on that page until it goes; a
  screenshot is refused while the filled field shows its text. Before a
  fill, the clean-document rule keeps an Agent's script from waiting for
  the value.
- **Eval and CDP.** Both roads pass `DebuggerMux` (`debuggerMux.ts:1-31`,
  `policy.ts:24`, `95-100`), where the lock and the touch tracking sit; the
  relayed events are masked, `Network` bodies included. `Fetch` interception
  touches the document, so an Agent cannot rewrite the page's scripts in
  flight before a fill.
- **A child process printing it.** Masked on output, by exact forms; a
  transformed value passes. Each command with a secret is approved with
  its argv in view.
- **Logs, IPC, settings.** Settings hold references only. A `SecretValue`
  prints as its mask and arrives as `{}` through IPC. The usage and
  credentials logs name references and items, never values. The audit
  log's typed text stays length-only. `reveal` has a short, tested list of
  callers.
- **The Keychain's access control.** Items are written by `security`, so
  their access list names `security`: any process of the person's that
  runs `security find-generic-password -w` reads them without a prompt,
  which is the first bullet's hole. Writing the items from DevHub's own
  process (Security.framework, through a small native module) would make
  the list name DevHub, so `security` from an Agent's shell would make
  macOS ask the person. That identity is DevHub's designated requirement,
  pinned to its bundle identifier (`darwin_bundle.py:244-257`) so that an
  update is not a stranger; while DevHub is signed ad hoc, anything signed
  ad hoc with that identifier claims the same requirement, and only a
  Developer ID signature makes it a real identity (open questions).
- **Remote hosts.** A value placed on a host is in a 0600 file of DevHub's
  directory there for the Agent's life; whoever is root there can read it,
  as today.
- **The phone.** Gains nothing (above); it can switch the container grants
  off, which only takes reach away.
- **Look-alike sites.** A login fills only on an origin its item names, in
  the top frame or a same-origin frame, on `https` for an `https` item; an
  Agent that navigates to a look-alike origin gets "no login matches".

### The steps

Each step is pushed on its own, with its tests; the spec is written in
step 1 and grows with each.

1. **References and the store.** `model/secretRef.ts` (parser,
   `SecretRef`, `DevhubRef`, `OpRef`); `model/config.ts` (the fields of the
   table above, `secretReferencesOf`, refusals of the old keys naming
   `secrets migrate`); `model/configReference.ts`; `model/profileSecrets.ts`
   (`plaintextSecretsProblem`'s words); `main/secrets/secretStore.ts`
   (keyed by `DevhubRef`, the nested file layout); `secretValue.ts`,
   `resolver.ts`, `redactions.ts` (the broker's moved in);
   `secretLaunch.ts` (the pipe location, delivery from the resolver);
   `main/agent/apiKeyPool.ts`, `apiKeySource.ts`,
   `claudeBilling.ts`, `sdkBridgeMain.ts`; `main/extensions/secrets.ts`,
   `ipc/extensionBroker.ts`, `main/extensions/checks.ts`; the CLI's
   `secrets` verbs (`command.ts`, `request.ts`, `service.ts`) with `refs`
   and `migrate` (below: the old keys are refused from this step, so the
   command that moves them ships with it).
   Tests: the parser (every malformed form refused, `op://` handed over as
   written), the config round trip and refusals, the store against the
   Keychain fake and a temp directory, `SecretValue` (every stringifying
   road masks; structured clone gives `{}`), the `reveal` callers guard,
   the reader lines with a pipe, the pool with references, the extension
   slot. Docs: `docs/secrets.md`, and `claude-billing.md`,
   `multi-account.md`, `extensions.md` rewritten to it.

   **The migration**, in the same push. `devhub --tell secrets migrate`: lists every Keychain
   item (or file) `devhub.<name>`, moves each to `devhub://local/<name>`
   (written new, then the old one deleted), and rewrites `settings.toml`
   — `api_key_secret = "n"` and `api_keys = ["l"]` to
   `api_keys = ["devhub://local/n", "devhub://local/anthropic-api-key.l"]`,
   a profile's `secrets = { V = "n" }` into `env.V`, an extension's slot —
   through the settings writer, so comments survive. It prints what it
   moved and what it rewrote, and is idempotent. Tests: a fixture
   settings file and a fake Keychain, before and after, and a second run
   that changes nothing.

2. **Logins in the browser.** `model/grants.ts` (`fill_logins`);
   `main/secrets/logins.ts` (records, matching by origin and registrable
   domain); the driver's `logins`, `fill-login`, `fill-secret`
   (`main/browser/driver.ts`, `model/browserVerbCards.ts`), the script's `fillLogin`
   (`script.ts`); touch tracking and the lock in `debuggerMux.ts` /
   `cdpEndpoint.ts`; masking at the driver, script and relay; the
   approval dialog and Touch ID (`main/shell/`), `secrets approve`;
   `credentials-audit.jsonl`. Tests: matching (exact, eTLD+1, frames,
   `http`), the clean-document rule for each touching method, the lock
   for each road (CLI evaluate, script evaluate, raw CDP) and the fixed
   verbs still working, the screenshot rule, masking of a relayed
   `Network.requestWillBeSent` with a form body, every refusal's text, the
   grant's absence on the phone; `test/browser` fills a local login page
   end to end with a fake approver.
3. **Commands.** `secrets exec` (`command.ts`, `service.ts`, a runner in
   `main/secrets/exec.ts`): approval, pipe delivery, streamed masking with
   the held tail. Tests: masking across chunk boundaries and in each
   encoded form, no TTY, argv refused when it holds a reference, the
   remembered approval.
4. **1Password.** `main/secrets/sources/op.ts` behind the resolver and the
   login matcher, with the SDK's desktop authentication; refusals for a
   missing app, a locked app, an item not found, a denied prompt. Tests:
   against a fake of the SDK's interface; a manual check on a Mac.
5. **Edge passwords.** `chromiumStore.ts` (`Login Data`, `Login Data For
Account`), `cookieCrypto.ts` (`openWith` shared, a password decryptor
   without the host hash), `cookieImport.ts` (one flow, both stores),
   `model/cookieSites.ts` (counts of both). Tests: a fixture `Login Data`
   encrypted with a known key, both prefixes, the skipped "never save"
   rows, the merged sheet; a manual check with a real Edge profile.

### What to verify on a Mac

Every external fact here was taken from a search engine's summary, not
read from the page itself. Those the design leans on:

- that 1Password's CLI desktop integration authorizes per terminal session
  (by tty on macOS) and prompts again for a process without a tty;
- the SDK's desktop authentication: still beta, its 10-minute idle window,
  whether item overviews carry websites and the username;
- the JSON fields of `op item list`/`op item get` for a Login (`urls`,
  `primary`, the username without `--reveal`);
- that Chromium encrypts `Login Data` with the same Safe Storage key as
  `Cookies` on macOS, without the host hash, and that Edge keeps the same
  layout;
- that `promptTouchID` is biometrics only (no password fallback) and how
  it behaves with the lid closed or an Apple Watch;
- `op://` syntax as 1Password documents it, and `op run`'s rule that a
  variable whose whole value is a reference is resolved;
- that service accounts and Connect cannot read Personal or Private vaults,
  and their limits;
- `Login Data For Account`, the `logins` columns named above and
  `blacklisted_by_user`, in the Chromium and Edge builds in use;
- that a `#private` field does not survive structured clone (a class
  instance arrives as a plain object without it);
- curl's `-H @-` and `-H @file`;
- what macOS asks when `security -w` reads an item that DevHub's own
  process wrote through Security.framework (open question 11).

### Open questions

1. **`api_key_env`.** Only two schemes are allowed, and an environment
   variable is neither. Remove it (store the key with `secrets set`), or
   allow a third scheme?
2. **User ids are not masked.** The rule masks every
   source-resolved value; the Agent must name a user id to choose among
   test accounts, so this record treats a login's user id (and its hints)
   as not secret and the password (and any filled field) as secret. Agree?
3. **Delivery through a file.** Where DevHub cannot hand a descriptor
   over (tmux launches, remote hosts), a value lives in a 0600 file for the
   Agent's life. Accept, or refuse `op://` there?
4. **The SDK's beta.** Build on the SDK's desktop authentication now, or
   start with the `op` CLI behind the same adapter?
5. **"Muse".** Is it the Muse of 1Password for Agents (1Password's
   partner page "Meta Muse")? If another product was meant, name it.
6. **A grant for commands.** `secrets exec` needs the person's approval
   each time but no grant. Add a per-Agent grant like
   「ログイン情報を入力する」 for it, or is the approval enough?
7. **Linux approval.** Without Touch ID, the dialog's button approves. Is
   that acceptable, or should Linux refuse fills and commands?
8. **The migration's namespace.** Old items move to `devhub://local/<name>`.
   Another namespace, or one per use (`devhub://claude/…`)?
9. **Remember until quit.** It covers both the value kept in memory and
   the approval. Should they be two settings?
10. **SSH keys.** The prior request names SSH. Out of scope here (1Password's own SSH
    agent serves it); confirm.
11. **Who the Keychain trusts.** Today any same-user `security -w` reads
    DevHub's items silently. Write them from DevHub's own process so that
    macOS asks for any other reader (a native module), and sign with a
    Developer ID so that identity is real?
12. **Agent-named references.** `secrets exec` and `fill-secret` take a
    reference on their command line, but only one the person already wrote
    in `[secrets] for_agents`. Is that list within "references only in
    settings fields", or should those verbs not exist?
13. **No argv expansion.** Commands get secrets by environment or stdin
    only, never in an argv (`ps` shows it). Is that narrowing of "env or
    argv" acceptable?
14. **`env` values by prefix.** A profile's `env` value that begins with
    `devhub://` or `op://` is a reference: the one place a field is not
    typed by declaration alone. Accept, or give references a table of their
    own beside `env`?
15. **One-time passwords.** 1Password items carry TOTP; fill it in the same
    approval when the page asks for it?

### Sources

- 1Password, secret reference syntax: https://developer.1password.com/docs/cli/secret-reference-syntax/
- 1Password, `op run` (references in variables; masking, `--no-masking`): https://developer.1password.com/docs/cli/reference/commands/run
- 1Password, CLI app integration: https://developer.1password.com/docs/cli/app-integration/ and its security: https://developer.1password.com/docs/cli/app-integration-security
- 1Password community, Touch ID on every command from a process without a tty: https://www.1password.community/developers-76/feature-request-cli-approval-for-processes-without-a-tty-ai-agents-ask-for-touch-id-on-every-command-26204
- 1Password SDKs, desktop app integrations: https://developer.1password.com/docs/sdks/desktop-app-integrations and concepts: https://developer.1password.com/docs/sdks/concepts
- 1Password SDK for JavaScript (MIT): https://www.npmjs.com/package/@1password/sdk ; API and SDK terms: https://1password.com/legal/api-sdk-terms-of-service
- 1Password, service account rate limits: https://developer.1password.com/docs/service-accounts/rate-limits ; Connect: https://developer.1password.com/docs/connect ; Secrets Automation: https://developer.1password.com/docs/secrets-automation
- 1Password, `op item`: https://developer.1password.com/docs/cli/reference/management-commands/item
- 1Password, autofill behavior (eTLD+1): https://support.1password.com/autofill-behavior/
- 1Password for Agents: https://support.1password.com/1password-for-agents/ ; partner page: https://1password.com/partners/meta-muse ; personal agents: https://1password.com/personal-agents ; news: https://9to5google.com/2026/10/22/1password-will-let-ai-agents-use-your-passwords-without-seeing-them/
- 1Password, Secure Agentic Autofill with Browserbase: https://1password.com/blog/closing-the-credential-risk-gap-for-browser-use-ai-agents
- Chromium, `login_database.cc`: https://chromium.googlesource.com/chromium/src/+/e89d67b6a314e2334ebc22ab6e8997fb357c306e/components/password_manager/core/browser/login_database.cc
- Microsoft, Edge password manager security (AES, key in the Keychain on Mac): https://learn.microsoft.com/en-us/deployedge/microsoft-edge-security-password-manager-security
- Electron, `systemPreferences.promptTouchID` / `canPromptTouchID`: https://www.electronjs.org/docs/latest/api/system-preferences
- MDN, the structured clone algorithm: https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm
- curl, `--header @file`: https://curl.se/docs/manpage.html#-H and https://daniel.haxx.se/blog/2017/06/16/curl-read-headers-from-file/

## 2. The answers, and SSH (2026-12)

Record 1's open questions are answered, and SSH, which record 1 left out
(its open question 10), is now in. This record names each place where it
changes record 1; what it does not name stands as record 1 says.

### The requirements

The recommended answer to every one of record 1's open questions was
taken, and SSH was asked for. As given:

- 「シークレットのやつsshにも使えるようにしてほしい」
  (Make the secrets work for SSH too.)

Record 1's questions, answered by number:

1. **`api_key_env`**: removed. A key is stored with `secrets set` and named
   by a reference; there is no third scheme.
2. **User ids and hints are not secret.** A login's user id and its hints
   are readable by an Agent and are not masked; the password (and any
   filled value) is.
3. **Delivery through a file**: accepted, narrowed. Where a descriptor
   cannot be handed over, a value goes into a 0600 file, and that file is
   deleted right after it is read.
4. **1Password starts with the `op` CLI**, behind the source adapter; the
   SDK can replace it behind the same interface later.
5. **"Muse"**: not answered. The design does not depend on it; it stays
   open (below).
6. **A grant for commands**: yes. `secrets exec`, and every delivery of a
   value to a program an Agent runs (environment, stdin), needs a per-Agent
   grant, and the person's approval on each use.
7. **Linux approval**: the dialog's button is the approval. No biometrics
   there.
8. **The migration's namespace**: `devhub://local/<name>`.
9. **Remember until quit**: one setting, covering both the kept value and
   the approval.
10. **SSH**: in scope. Designed below.
11. **Who the Keychain trusts**: DevHub's items are written from DevHub's
    own process. A Developer ID signature comes later.
12. **`[secrets] for_agents`**: accepted as within "references only in
    settings fields".
13. **No argv expansion**: accepted. A secret value never goes in an argv.
14. **`env` values by prefix**: no. References for the environment get a
    table of their own, `secret_env`; no value is typed by its prefix.
15. **One-time passwords**: filled under the same approval as the login.

### The schema, as it stands

Restated from record 1, with this record's changes in:

- A field whose declared type is "secret reference" takes a URI written
  directly: `devhub://<namespace>/<name>` (DevHub's store) or
  `op://<vault>/<item>[/<section>]/<field>` (1Password), e.g.

      [claude]
      api_keys = ["devhub://work/anthropic-api-key", "op://Private/Anthropic/credential"]

- No central declaration table, no implicit substitution, and code never
  builds a name. A string that looks like a reference in a field not
  declared as one is text.
- Site credentials are not declared: they are matched by origin among the
  items of `[credentials] sources`, and chosen by user id when several
  match, since one site commonly has many test ids. DevHub's own entries
  hold the user id, the password and hints, nothing else.
- Each fill is approved by the person: Touch ID on a Mac that has it, the
  dialog's button otherwise (answer 7).
- The per-Agent browser grant 「ログイン情報を入力する」 (`fill_logins`) is
  whether an Agent may ask for a fill at all, separate from the approval.
- Edge's saved passwords are imported together with its cookies, in one
  command.

### What changes in record 1

**`env` is text again (answer 14).** Record 1's "An environment's values"
rule — a value beginning with `devhub://` or `op://` is a reference — is
withdrawn, and with it the table rows that made `[[agent_profiles]] env`
and `[orchestrator] env` "text or a reference". Instead:

| Field                                | Type                                                        |
| ------------------------------------ | ----------------------------------------------------------- |
| `[[agent_profiles]] env`             | `{ VAR = "<text>" }`, text only                             |
| `[[agent_profiles]] secret_env`(new) | `{ VAR = <reference> }`, each value a reference, or refused |
| `[orchestrator] env`                 | text only                                                   |
| `[orchestrator] secret_env` (new)    | as a profile's `secret_env`                                 |

A variable named in both tables is refused, naming both. The plain-key rule
(`plaintextSecrets`) stays: a variable in `env` whose name says it holds a
key is refused at start, and its message now says to move it to
`secret_env` with a reference
(`secret_env = { GITHUB_TOKEN = "devhub://local/github-token" }`). A
`devhub://…` string in `env` is passed as the text it is. The migration
writes a profile's old `secrets = { V = "n" }` as
`secret_env.V = "devhub://local/n"`, not into `env`. `secrets exec --env
VAR=<reference>` keeps its flag: a flag of that verb is typed by the verb,
and every value it takes is a reference.

**`api_key_env` goes (answer 1).** The field is refused with a message that
says to store the key (`devhub --tell secrets set devhub://local/<name>`,
value on stdin) and list it in `api_keys`. The SDK bridge's `--devhub-key
env` goes with it; `pipe <fd>` and `file <path>` remain.

**A delivery file lives only until it is read (answer 3).** Record 1 kept
it for the Agent's life. Now the reader lines read it and delete it before
they `exec` the program; a file left behind by a launch that failed before
reading is deleted when DevHub learns the launch failed, and swept at
DevHub's start as before. `op://` values may be delivered this way. Record
1's threat-model bullet "Remote hosts" narrows accordingly: a value is on
the host's disk from its write until the launch reads it, not for the
Agent's life.

**1Password through the `op` CLI first (answer 4).** Record 1 chose the
SDK's desktop authentication; the first adapter is the CLI instead, the SDK
a later replacement behind the same interface
(`main/secrets/sources/op.ts`). What follows from it:

- `op` is the person's program, as their git is: it is not bundled, and it
  goes on `bundledBinaries.test.ts`'s list with that reason. DevHub finds
  it as it finds the person's other programs; a missing `op` is a refusal
  that says so (below).
- Values come from `op read <reference>` with the value on `op`'s stdout,
  read by main into a `SecretValue`; the reference goes in `op`'s argv (a
  reference is not a secret), the value never does. Logins come from
  `op item list --categories Login --vault <vault> --format json`, without
  the password.
- Record 1 records a report that the CLI asks 1Password's approval on every
  call from a process without a tty, which main is. If that holds, each
  use without `remember_until_quit` asks twice — 1Password's prompt and
  DevHub's approval — and listing `op://<vault>` in `remember_until_quit`
  brings it to one 1Password prompt per item per run. It is the first thing
  to check when step 4 starts.

**Keychain items written from DevHub's own process (answer 11).** Record 1
had every item written and read by `/usr/bin/security`, so that any
same-user `security -w` read them silently, and "resolving `devhub://`
never asks". Now DevHub writes, reads and probes its items through
Security.framework from its own process (a small native module), so an
item's access list names DevHub and macOS asks the person when anything
else reads it — an Agent's shell running `security` included. `KeyProbe`
asks the same module for attributes only, still with no prompt and no
value. Resolving `devhub://` from DevHub itself still asks nothing. This
lands in step 1, because the migration rewrites every item anyway: items
written by `security` before the migration are read once through
`security` and written anew from DevHub. Until DevHub is signed with a
Developer ID, its identity is its bundle identifier in an ad-hoc signature
(record 1, threat model), which anything signed ad hoc with that identifier
can claim; the hole narrows from "any same-user process" to "a process that
forges DevHub's identifier", and closes with the Developer ID signature.

**A grant for programs (answer 6), and how it meets the approval.** A
second per-Agent grant, beside the browser grants:

- `secrets_for_programs`, label 「コマンドと SSH にシークレットを渡す」,
  short `シークレット`: the Agent may ask DevHub to hand a value to a
  program it runs — `secrets exec` (environment, stdin) and the SSH below.
- It is a grant of the Agent, not of a browser container, so it is not in
  `BROWSER_GRANTS`; the Agent's grants are one list in the status bar's
  popup, the browser ones a group of it, so the person sets every grant of
  an Agent in one place. Off by default, kept nowhere, as the others.
- It is not on the phone; a phone request to set it is refused, saying it is
  the Mac's only.
- The grant is whether the Agent may ask; each use is still approved by the
  person (Touch ID, or the dialog's button), naming the Agent, the
  references, the whole argv and the directory. `remember_until_quit` is
  the one setting that relaxes that (answer 9): for a source listed there,
  an approval holds for the same Agent, references and argv until DevHub
  quits, and the value is kept in main for the same time.

A configured use (an API key, a profile's `secret_env`, an extension's
slot) still needs neither grant nor approval: writing the reference was the
approval (record 1).

**One-time passwords (answer 15).** A code comes from a 1Password Login
item's one-time-password field; DevHub's own entries hold none (id,
password and hints only). The approval dialog of a fill names the code with
the password when the item has one, and that one approval covers both:
`fill-login` fills the code too when the page has a field for it
(`autocomplete="one-time-code"`), and `browser fill-login --otp` fills it
on the page that asks for it next — on the same tab and origin, for the
same item, within two minutes of the approval — without asking again. The
code is masked like any value, and logged as a fill. How `op` gives the
current code is to verify.

### SSH

SSH needs three things from the store: a password, a key's passphrase, and
a private key. All three are values from references, and all three follow
the rules above: configured uses are approved by being written, an Agent's
run-time use needs the grant and the person's approval.

**Where SSH names its secrets.**

- A **password** is a login, matched as browser logins are, by origin
  among `[credentials] sources`: origin `ssh://<host>`, user id the SSH
  user. A DevHub entry gives `ssh://build.example.com` as its origin; a
  1Password Login item, a website field of that form. One matcher, two
  schemes of origin; nothing SSH-specific is declared.
- A **key** is a typed table:

      [[ssh.keys]]
      key = "devhub://ssh/deploy"             # a private key, held only in memory
      passphrase = "devhub://ssh/deploy-pass" # optional: when the stored key is encrypted
      hosts = ["build.example.com"]           # optional: the only hosts it signs for

      [[ssh.keys]]
      file = "/home/user/.ssh/id_ed25519"     # a key on disk, left where it is
      passphrase = "op://Private/Laptop SSH/passphrase"

  `key` and `file` exclude each other. `key`, `passphrase` are secret
  references; `file` is a path; `hosts` are names as ssh resolves them.

**Passwords and passphrases: `SSH_ASKPASS`.** OpenSSH asks an external
program for a password or passphrase when `SSH_ASKPASS` names one and
`SSH_ASKPASS_REQUIRE=force`. DevHub's program is the `devhub` CLI
(`devhub --tell secrets askpass <prompt>`): it sends the prompt to main,
main matches it against OpenSSH's fixed prompt forms (`<user>@<host>'s
password:`, `Enter passphrase for key '<path>':`), finds the login or the
`[[ssh.keys]]` entry, resolves the reference and writes the value to the
program's stdout, which is ssh's pipe — never an argv, never a file. A
prompt it does not recognize, or one with no match, is answered with a
non-zero exit and the refusal on stderr; a host-key question is always
refused that way (accepting a host key is the person's decision, as
`ssh.ts` keeps `StrictHostKeyChecking` theirs).

**Private keys: an in-memory agent owned by DevHub.** DevHub bundles the
OpenSSH client only (`docs/bundled-binaries.md`), so the agent is DevHub's
own, in main: the agent protocol's few requests (list identities, sign,
and OpenSSH's `session-bind@openssh.com`, which names the host the
signature is for). A `key` entry is resolved when it is first needed,
decrypted with its passphrase in memory if it has one, and held as a
`SecretValue` (or not held at all, per `remember_until_quit`); it is never
written to disk and never handed out — the agent only signs. A key with
`hosts` signs only for those hosts, by the host `session-bind` names; a
client that does not send it is refused for such a key.

Each Agent gets its own socket (`SSH_AUTH_SOCK` in its environment), so
the agent knows which Agent asks. For keys DevHub does not hold, the agent
passes the request on to the person's own agent (the `SSH_AUTH_SOCK`
DevHub started with): listing answers both sets, and a signature with the
person's key is their agent's to approve, as today. Nothing the person's
agent holds is gated by DevHub's grant, which is no change from today.

**Who approves what.**

- **DevHub's own ssh** (SSH Workspaces: the master, commands, the hub)
  uses the agent's socket of DevHub itself and the askpass program, without
  a per-use approval: the person configured the keys and sources, and
  opened the Workspace. `BatchMode=yes`, load-bearing in `ssh.ts` so that
  ssh never sits at a prompt nobody sees, is kept for every host with no
  password login and no `file` key with a passphrase; for a host that has
  one, it is replaced by `SSH_ASKPASS_REQUIRE=force` with DevHub's askpass,
  which answers from the store or fails at once — so ssh still never
  waits, and a quiet opening (`docs/remote-ssh.md`) stays quiet, short of
  what 1Password itself asks when an `op://` value is resolved.
- **An Agent's ssh** (in its shell or a command) gets `SSH_AUTH_SOCK`,
  `SSH_ASKPASS` and `SSH_ASKPASS_REQUIRE=force` in its environment. Each
  password, passphrase or signature from DevHub's store needs
  `secrets_for_programs` and the person's approval, naming the Agent, the
  key or login and, where known, the host; remembered per
  `remember_until_quit` for the same Agent, item and host. Every use is in
  `credentials-audit.jsonl`.
- The values pass DevHub's masking as all values do; an SSH password typed
  through the askpass never reaches the Agent's output on DevHub's roads.

**1Password's own SSH agent** is the alternative for keys: 1Password holds
SSH Key items and serves them through its own agent with its own approval.
Whether it is used is open (below). If it is, it already works as
the person's agent behind DevHub's (pass-through above); what is open is
whether DevHub should also load `op://` SSH keys into its own agent so that
its grant and approval cover them.

### Refusals

Each in the form record 1 set: what happened, why, what to do next, final
in itself.

- Grant off (`secrets exec`, the askpass, the agent's signature for an
  Agent's socket):

  > このエージェント (`<agent>`) には「コマンドと SSH にシークレットを渡す」の許可がないため、`<reference または鍵>` を渡しませんでした。マスターに、このエージェントのページのステータスバーにある許可の項目で「コマンドと SSH にシークレットを渡す」にチェックを入れてもらうよう頼んでください (そのまま伝えられる文: 「`<agent>` にコマンドと SSH へシークレットを渡すことを許可してください。ステータスバーの許可の項目にあります」)。許可を待つあいだ、何度も試さないでください。値を別の方法で手に入れようとしないでください。

- A prompt the askpass does not answer: 「ssh が `alice@build.example.com` のパスワードを求めましたが、[credentials] sources (op://Private, devhub://web) に `ssh://build.example.com` のユーザー `alice` のログイン情報がないため答えませんでした。マスターに、このホストのログイン情報を DevHub か 1Password に登録してもらうよう頼んでください。再試行しても結果は変わりません。」
- A host-key question: 「ssh が `build.example.com` のホスト鍵を受け入れるか尋ねましたが、ホスト鍵を受け入れるかはマスターが決めることなので答えませんでした。マスターに、一度自分でこのホストに接続してホスト鍵を確かめてもらうよう頼んでください。」
- A key outside its hosts: 「鍵 `devhub://ssh/deploy` は `build.example.com` だけに使う設定 ([[ssh.keys]] hosts) なので、`other.example.com` への署名をしませんでした。このホストに使う必要があるなら、マスターに hosts へ加えてもらうよう頼んでください。」
- `op` missing: 「1Password の CLI (op) が見つからないため、op://Private の項目を読めませんでした。マスターに 1Password CLI を入れてもらい、1Password アプリの設定で CLI との連携を有効にしてもらってから、もう一度試してください。」

### The steps, in this order

Replacing record 1's five. Each is pushed on its own with its tests, the
spec growing with each.

1. **The store, references and the migration.** Record 1's step 1, with
   `secret_env` (not prefixed `env`), `api_key_env` and `--devhub-key env`
   removed, the delivery file deleted on read, the Keychain module writing
   and reading from DevHub's process, and `secrets migrate` to
   `devhub://local/<name>`.
2. **Browser fill-login.** Record 1's step 2 (`fill_logins`, matching,
   `logins`, `fill-login`, `fill-secret`, approval, the clean-document rule
   and lock, masking, the log). The `--otp` path is built here against a
   fake source and works once step 4 lands.
3. **CLI env and stdin.** `secrets exec` with `secrets_for_programs`, the
   grant's place in the status bar's popup and its refusal, approval per
   use and `remember_until_quit`.
4. **1Password through `op`.** The adapter for values and for logins,
   one-time codes, and its refusals; the per-call prompt checked first.
5. **Edge import, passwords with cookies.** Record 1's step 5.
6. **SSH.** `[[ssh.keys]]`, `ssh://` origins in the matcher, the askpass
   verb, DevHub's agent with per-Agent sockets and pass-through, the
   `BatchMode` change in `ssh.ts` for hosts that need it, the Agent's
   environment, and the log. Tests: prompt matching for each form, refusal
   of unknown prompts and host-key questions, the agent against the bundled
   ssh with a test sshd (as `realSshd.test.ts` does), `hosts` by
   `session-bind`, pass-through to a fake person's agent.

### What to verify

Added to record 1's list; external facts are still unread at the source.

- whether `op` asks 1Password's approval on every call from main (no tty),
  and how `op` gives a Login item's current one-time code;
- `SSH_ASKPASS_REQUIRE=force` (OpenSSH 8.4 and later), and that it sends a
  host-key question to the askpass program as well;
- the exact password and passphrase prompt forms of OpenSSH 10.6, and of
  the older clients an Agent may run;
- `session-bind@openssh.com` (OpenSSH 8.9 and later): which clients send it,
  and what it carries;
- that every OpenSSH private-key format DevHub accepts (OpenSSH's own,
  PEM, encrypted or not) can be parsed and used for signing in main;
- what macOS asks when `security -w` reads an item written by DevHub's
  native module, ad-hoc signed and with a Developer ID.

### Open questions

1. **"Muse".** Which product was meant is still unanswered; nothing here
   waits for it.
2. **1Password's SSH agent.** Is it in use? If so, is passing through to it
   (its own approval, not DevHub's grant) enough, or should `op://` SSH
   keys be loaded into DevHub's agent instead?
3. **DevHub's own ssh without per-use approval.** An SSH Workspace's
   connection uses a matched password or a configured key without asking,
   as a configured API key is used. Agree, or approve the first use per
   host per run?

## 3. Askpass answers are never remembered; DevHub keeps every passphrase (2026-12)

Changes record 2's "SSH" ("Who approves what", and the agent's keys).
What it does not name stands as record 2 says.

**Why.** Nothing proves that ssh is the program that runs `devhub --tell
secrets askpass`. An Agent can run it itself and read the value it is
approved for; with `remember_until_quit`, record 2 let it do so again
without a second question. And an `op://` key's public half is read when
the agent lists its keys, so an Agent without `secrets_for_programs` that
listed them could make 1Password ask the person.

**What changes.**

- **No askpass answer is remembered.** A password the askpass hands out,
  to an Agent or to a terminal that is not an Agent's, is approved every
  time, whatever `remember_until_quit` says (record 2 said: remembered per
  `remember_until_quit`). The approval says the password is handed to the
  program that asked, which may not be ssh. Remembering stays for the
  agent's signatures only, where the key never leaves DevHub.
- **A passphrase never leaves DevHub.** A `file` entry with a
  `passphrase` is held by DevHub's agent as a `key` is: it reads the file
  and decrypts it in memory, and ssh signs through the agent without
  asking (record 2 had the askpass answer it). The askpass answers no
  passphrase prompt, for anyone, DevHub's own ssh included; its refusal
  says why ssh asked (the agent not used, the grant off, the key not
  configured). A `file` without a passphrase stays ssh's to read.
  `hosts` with `file` is still refused.
- **No keys for an Agent without the grant.** An Agent's socket shows
  DevHub's keys only while it has `secrets_for_programs`, asked at each
  request; without it every request is passed through to the person's
  agent and no reference is read. This is the one exception to record 1's
  rule that a missing grant is said, not hidden: the agent protocol can say
  something only by listing a key, and listing one means reading it. The
  reason is said instead in `credentials-audit.jsonl` (action
  `ssh-identities`, once per connection), in the askpass's refusals, and in
  what the Agent is told (the /devhub skill's "SSH", its instructions).
  DevHub's own ssh is not affected.

**What to verify.** That ssh uses the agent's copy of an encrypted
`IdentityFile` without asking, for each format, with and without a `.pub`
beside it and with `IdentitiesOnly`.

## 4. The import chooses cookies and passwords apart, under its own name (2026-12)

Changes record 1's "Edge passwords" design (the site sheet, and the notice)
and its step 5. What it does not name stands as record 1 says.

**Why.** Record 1 kept one command and one sheet for both stores, with a
site's one checkbox bringing in its cookies and its passwords together.
The person could not tell from the sheet which of the two a row would
bring, nor take one without the other, and the command's id still said
only cookies.

**What changes.**

- **The id.** `import_browser_cookies` is now `import_from_browser`,
  everywhere it is named (the command table, the chord, the CLI's
  refusal for `run`); no alias is kept. Its label is unchanged.
- **The sheet.** Still one sheet, one row per site, but with a column for
  each kind: a checkbox for the site's cookies and one for its passwords,
  each with its count (`model/cookieSites.ts`, `ImportChoice`). Each
  column's header checks or clears that kind on the rows shown. Banking,
  mail and sign-in sites start with neither; every other site with each
  kind it has. The answer is the sites chosen for each kind, and main
  refuses a site it did not offer for that kind.
- **The notice.** Each kind is said apart — its count and its sites — and
  a kind chosen for no site is neither touched nor said.

## 5. A socket's owner is checked, not taken from its path (2026-12)

Changes record 2's "SSH" ("Each Agent gets its own socket", and "Who
approves what": DevHub's own ssh) and record 3's remembering of
signatures. What it does not name stands as records 2 and 3 say.

**Why.** DevHub's own socket (`devhub.sock`) and every Agent's socket were
in one 0700 directory of the person's. Only the socket a client connected
to decided who it was. Any program running as the person can list that
directory and connect to any socket in it. So an Agent could connect to
`devhub.sock`, which signed with DevHub's keys without asking, for any
host. Or it could connect to another Agent's socket and use that Agent's
grant and approvals remembered until quit. Either way it got around its
own grant and approval. A remembered approval also had a second gap. On a
connection with no `session-bind`, its host was the sentence "unknown",
so one approval there signed any data for any host until DevHub quit.

**What was weighed.**

- **Peer credentials** (`SO_PEERCRED` on Linux, `LOCAL_PEERPID` and
  `getpeereid` on macOS), with the peer's process tree mapped to an Agent's
  host or a DevHub-run ssh. Node exposes none of these. It would take a
  native addon, or a helper given the accepted socket, built and checked
  on both platforms. Parsing `ss` or `lsof` is not installed everywhere,
  and is open to races and reused PIDs. And it would still not settle
  ownership. A `ProxyCommand` in the person's `~/.ssh/config`, which an
  Agent can edit, runs as a child of DevHub's own ssh, with its
  environment. Not taken: no native code, and the gain is not certain.
- **Capability paths and tokens.** A random, short-lived path for DevHub's
  own socket, or a per-run token sent in an extension message. Stock
  OpenSSH sends no extension of anyone else's, so a token cannot reach the
  agent from ssh. A secret path is no better than a token in the
  environment: the directory can be listed, and another process's
  environment can be read as the same user (`/proc/<pid>/environ` on
  Linux). Making the directory unlistable is undone by `chmod`. Not taken:
  obscurity, and nothing it adds is load-bearing.
- **The binding** (taken). `session-bind@openssh.com` carries the host's
  signature over the session id. A connecting process cannot choose it
  without the host's private key. DevHub's agent already checks it, for
  `hosts`. OpenSSH 8.9 and later send it before listing keys. DevHub's own
  OpenSSH always does.

**What changes.**

- **One socket per host for DevHub's own ssh** (`d-<digest of the
host>.sock`), its owner carrying the host, in place of `devhub.sock`.
  `SshRuntimeSecrets.connection` is given the names the host's keys are
  known under (`hostKeyNames`, from `ssh -G`): the host's alias and
  `HostName`, as `[name]:port` too off port 22, or its `HostKeyAlias`; and
  each `ProxyJump` hop as written there, since a hop's ssh binds the same
  agent to the hop's key. The names are looked up at each request, not
  frozen when the socket is made.
- **Only a bound connection to that host is DevHub's own.** On that
  socket, DevHub's keys are listed and signed with, without a question,
  only for a connection bound to a host key that `known_hosts` holds under
  one of those names. It must not be forwarded, and only data that begins
  with that session's id (its login) is signed. This is the check `hosts`
  already made, now made for every key on DevHub's own socket.
  `AgentPolicy.withheld` is given the binding to decide it.
- **Anything else fails closed.** It is withheld, not asked: an unbound
  connection, one bound to another host's key, a forwarded one, or other
  data. Such a connection gets the person's own agent alone, and no
  reference is read. A refused `ssh-identities` line says why and what to
  check (the host's key in `known_hosts`; for an Agent, its own
  `SSH_AUTH_SOCK`). The agent protocol has nowhere to say it to the
  client, as record 3 found for the grant. Asking was not chosen: the
  question would name nobody (no Agent, no Workspace), and the person
  could not tell whether to allow it.
- **A remembered signature needs a bound connection.** `SshRequest.bound`:
  an Agent's signature approval is remembered (`remember_until_quit`) only
  when its connection is bound to its host and not forwarded. On any other
  connection, each signature is asked.

**What is not defended.** Each of these is said in `docs/secrets.md`.

- An Agent that connects to DevHub's own socket for a host and logs into
  that same host. The binding is real, so it is signed for without a
  question. This adds nothing to what the Agent can already do. The
  host's ControlMaster socket (`<userData>/mux/…`, or
  `~/.devhub/mux/<profile>/…`) takes any of the person's programs to that
  host already (`ssh -S`). Checking the user in the signed login against
  `ssh -G`'s `user` would narrow it; not done.
- An Agent that uses another Agent's socket. It has that Agent's grant,
  and that Agent's approvals remembered for a key and host. The approval
  question names the socket's Agent, not the program that connected.
- A program that writes `known_hosts` or `~/.ssh/config` (adding a key
  under a Workspace's name, or a `ProxyJump`), or that reads another
  process's memory or environment. All of these are the person's own
  account, past any check made as that user.
- The person's own agent, passed through on every socket, as before.

**What to verify.** On both platforms, with DevHub's OpenSSH: a
Workspace's opening, a command that becomes the master, a `ProxyJump` hop,
a host on another port with hashed names, and a `HostKeyAlias`. Each must
still be signed for, and a connection bound elsewhere must not be.

**Open question.** Should an Agent's signatures stop being
remembered (`remember_until_quit`) altogether? That would close the
cross-Agent gap above, since a program on another Agent's socket would
then be asked every time. It reverses part of record 3, so it is not done
here.

## 6. Record 5's names, files and limits, corrected (2026-12)

Changes record 5's "What changes" (the names and files) and corrects its
"What is not defended". What it does not name stands as record 5 says.

**Why.** Record 5 matched a `ProxyJump` hop by its name as `ProxyJump`
writes it. But ssh checks a hop's key under the hop's own `HostName` and
port, so a hop that is a config alias was withheld DevHub's keys. It also
read only the default `known_hosts` files, so a host with its own
`UserKnownHostsFile` was withheld too. Before record 5, those connections
were signed for. And record 5 said that an Agent using DevHub's own socket
to log into its host "adds nothing" to the ControlMaster socket. That is
not so.

**What changes.**

- Each `ProxyJump` hop is asked `ssh -G` in turn (`hopArgv`, with the
  hop's port when it names one), and its names are taken as the host's
  are (`hostKeysOf`): `HostKeyAlias`, or alias and `HostName` with the
  port. One level only; a hop `-G` cannot answer keeps its written name.
- The files are the ones ssh reads for the host and each hop:
  `UserKnownHostsFile` and `GlobalKnownHostsFile` from `-G`.
  `SshRuntimeSecrets.connection` takes these as `HostKeys` (names and
  files).

**Still withheld, failing closed.** A host certificate (`@cert-authority`:
the agent cannot verify a certificate's `session-bind` yet), a bastion
reached by a `ProxyCommand` that runs another ssh, and an ssh older than
OpenSSH 8.9. Each is a regression from before record 5 for a Workspace
that used one of DevHub's keys there. The refusal in `secrets log` says
so.

**What is not defended, corrected.** An Agent that logs into DevHub's own
socket's host through that socket gets more than the ControlMaster socket
gives:

- it can log in as any user there that the key is authorized for, not
  only the Workspace's;
- it can use any of DevHub's keys without `hosts`;
- it can do so for as long as DevHub runs, since the socket is not closed
  when the Workspace is.

Checking the login's user against `ssh -G`'s `user`, and closing a host's
socket with its Workspace, would narrow it; neither is done. Also,
`known_hosts` and `~/.ssh/config` are trusted as written. One line
appended to `known_hosts` (another host's key under a Workspace's name) is
enough to have that other host signed for without approval.

## 7. What the person reads names the window, not the CLI (2026-12)

Adds to records 1 and 2. What they do not name stands.

**Why.** The sentences DevHub shows the person (Settings' help, a refused
setting, the words an Agent's refusal gives them to pass on) named
`devhub --tell secrets set`, `secrets migrate` and `agent-access`. The
person reads them in the window, and the window had no way to do two of
those (`docs/design-language.md`, "Content"; `shell/content.test.ts`).

**What changes.**

- Two command line commands, the person's (the `devhub` CLI's `run`
  refuses both, so no Agent runs them):
  **クリップボードをシークレットとして保存…** (`save_clipboard_as_secret`)
  asks a `devhub://` reference and stores the clipboard's text there,
  through the same `storeSecret` as `secrets set`; the value is never
  typed into a field or drawn. **シークレットを参照に移す**
  (`migrate_secrets`) runs `secrets migrate` and says its report in a
  notice. Their labels live in `model/secretRef.ts`, and every sentence
  that names them reads them from there.
- Settings' help, the refusals of a key written in plain text or of an
  old-form secret, and what `secrets migrate` says is left, name these
  commands instead of the CLI.
- The grant-off refusals of record 1 ("The grant") and record 2
  ("Refusals") keep the form those records quote; the words to pass on
  name the status bar item and the command line's toggle only. The
  `agent-access` clause the code had added is gone.
- The CLI keeps every verb; `docs/secrets.md` lists both ways.

## 8. The program grant's default is a setting, `[secrets] agent_access` (2026-12)

Adds to record 2 ("A grant for programs"). What it does not name stands.

**Why.** Record 2 kept `secrets_for_programs` off for every Agent at its
start, with no setting to change that. The default was asked to
be a setting.

**The form.** The mechanism was already there: `<table> agent_access` says
what an Agent may do with that table's thing (`[terminal] agent_access`,
`[browser] agent_access`), and `BrowserHost.grants` falls back to
`[browser] agent_access` for an Agent the person has not set. The program
grant joins that mechanism under its own table:

```toml
[secrets]
agent_access = ["secrets_for_programs"]  # default []
```

- A string array of the grants beside the browser's (`PROGRAM_GRANTS`),
  as `[browser] agent_access` is of the browser's; a browser grant or an
  unknown word there is refused by name (`secrets.agent_access`), and the
  key then gives no grant, not its default, until it is rewritten: the
  one rule of every key of default grants (`docs/decisions/layout.md`,
  record 2, "A default that cannot be read gives nothing").
- An Agent starts at both lists together (`defaultGrants` in
  `model/grants.ts`): one fallback, read where `grants` is read.
- Not widened into `[browser] agent_access`: record 2 keeps that key, its
  wire and the phone's sheet the browser's only. Not one new table of
  every grant either: that would say the browser defaults in a second
  place unless `[browser] agent_access` were retired, a bigger change than
  asked. A later change that wants one table can move both keys at once.

**Behaviour, as the browser's.** The setting is where an Agent starts. The
person's first check or uncheck holds that Agent's whole list for this run,
kept nowhere, and a change of the setting no longer moves it. An Agent the
person has not set follows the setting as it is now: a change reaches it at
once, running Agents included, because the fallback is read each time
(this is what `[browser] agent_access` already did; `docs/browser.md`
said only "starts at", and now says both). Any change of the settings
already drops every remembered approval (`Credentials.forget`), so turning
the default off leaves no approval behind. The grant is still only whether
the Agent may ask: every use is approved by the person as before.

**Settings.** General, 「エージェントの許可の既定」: one switch per grant of
`AGENT_GRANT_LIST`, its label and hint, the browser's marked （ブラウザ）;
each writes its own table. The browser defaults, edited only in the file
until now, get their switches with it, since they are the same kind of
thing. "Reset" of the General screen does not reset them: `[secrets]` and
`[browser]` are no screen's scope (resetting `[secrets]` would also clear
`for_agents`).

**Words.** The grant-off refusals said 「この許可は既定でオフで、決めるのは
マスターだけです」; with a setting that is not always true, so they say
「この許可を決めるのはマスターだけです」 (record 7's note on keeping the
form otherwise stands). `agent-access`'s help names both defaults.

**Who can write it.** The setting is the person's. No DevHub road an Agent
reaches writes it: `devhub --tell` has `settings check` only (it reads);
`agent-access` and `secrets migrate` are the person's (the rule cards);
DevHub's own writes of `settings.toml` are the Settings window's save (the
person's, and the one that writes these switches), voice setup, an Agent
CLI's default model and effort, and the Editor's persisted settings, the
last three of which touch neither `[secrets]` nor `[browser]`; a Workspace's
own settings files are the settings tree for language servers and
extensions, not `settings.toml`. What stays open is the trust boundary of
record 1's threat model: an Agent runs as the person, and `/devhub-config`
teaches Agents to edit `settings.toml` for the person. An Agent that edits
the file to add `secrets_for_programs` gets the grant at once, as one that
adds a browser grant to `[browser] agent_access` or a reference to
`for_agents` does today. The key's line in that skill says the person
decides it and an Agent does not write it unasked; what holds is the
person's approval of every use. Closing it (the setting read only at an
Agent's start, or a change of a grant default told to the person as a
notice) is left for a later record.

## 9. Your own agent for DevHub's own ssh, `[ssh] agent` (2026-12)

Adds to records 2 ("SSH"), 3 and 5. What it does not name stands.

**Why.** The ways DevHub's ssh authenticates were asked —
"Tailscale, which is already supported", a password, a key, another
ssh-agent such as 1Password's — to sit at one layer, and for 1Password's
SSH agent to work should they use it (they do not today).

**What was found.** There is no layer where a way in is picked per host,
and none is added. ssh negotiates the method with the server, in the order
the host and `~/.ssh/config` allow; DevHub's part is what each method
needs, and each already had one place: a password is a login of origin
`ssh://<host>` (record 2), a key DevHub holds is `[[ssh.keys]]` (records 2
and 3), a key file without a passphrase is ssh's, and Kerberos is the OS's.
**Tailscale SSH is not a client method**: the host's tailscaled
authenticates the tailnet identity and sends no challenge DevHub answers;
what DevHub "supports" is reading a `check` rule's banner and putting the
sign-in in front of the person (`runtime/tailscaleCheck.ts`). A per-host
`method = "tailscale" | "password" | "key" | "agent"` would be a second
home for facts already held — the password's login, the key's `hosts` —
and a choice ssh makes anyway. So the one layer is `SshRuntimeSecrets.connection`
(`runtime/ssh.ts` → `secrets/ssh/sshSecrets.ts`), the one seam through
which every ssh DevHub runs gets its agent socket and askpass, and the
settings that feed it are `[ssh]`: `keys` and, new, `agent`.
`docs/secrets.md`, "SSH", now opens with the table of ways in.

The one way in that had no place of its own was **an agent other than
`SSH_AUTH_SOCK`**. Pass-through went to the `SSH_AUTH_SOCK` DevHub was
started with, and 1Password's agent is usually reached by `IdentityAgent`
in `~/.ssh/config` (1Password's guide writes one), which bypasses DevHub's
agent: that host then loses `[[ssh.keys]]` and DevHub's binding rules.

**What was decided.**

```toml
[ssh]
agent = "~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"
```

- A path, absolute or `~/` (`sshAgentProblem`), one for every host; not a
  secret and not a reference. Absent: `SSH_AUTH_SOCK`, as before. The
  General screen has it under SSH. A path that does not parse is refused
  as `invalid_ssh` (which replaces `invalid_ssh_key`: one code for
  `[ssh]`, big-bang).
- **DevHub's own ssh only.** With `agent` set, DevHub's own ssh to a host
  runs on DevHub's socket for that host even with no `[[ssh.keys]]`, and
  that socket passes through to `agent` — chosen per client connection
  when first needed (after `session-bind`, which OpenSSH sends first), by
  the rule that already shows DevHub's keys there (`#unattributed`, record
  5): bound by `session-bind` to a host key `known_hosts` has for the
  host, not forwarded. On such a connection `agent` signs only that
  session's login (the data must begin with the session id), as DevHub's
  keys do there; anything else is refused and logged, and never reaches
  the agent. Any other connection to the socket gets `SSH_AUTH_SOCK`'s
  agent alone, as record 5 gave it.
- **An Agent's socket never reaches `agent`**, with
  `secrets_for_programs` or without: it passes through to `SSH_AUTH_SOCK`,
  as before (`AgentPolicy.upstream(owner, binding)`, tested). So what an
  Agent can reach is what it could reach before this record: DevHub's keys
  under the grant and each approval, and `SSH_AUTH_SOCK`'s agent under
  that agent's own rules. `/devhub` says so, and to ask the person rather
  than look for the socket.
- **Never swallowed.** A socket that does not answer is a `failed` line of
  `secrets log` (action `ssh-identities`, target `[ssh] agent`, the host)
  with what to check (1Password open and its SSH agent on; the path), and
  the connection goes on without it. One of DevHub's own sockets is
  refused (it would ask itself). A connection refused `agent` says so in
  the withheld line record 5 already writes. The failure a host gives
  without a usable key (`unauthenticatedFailure`) names `[ssh] agent`
  beside `[[ssh.keys]]` and the password login.
- Not `-o IdentityAgent=`: it would bypass DevHub's agent (and so
  `[[ssh.keys]]`), it does not reach a `ProxyJump` hop
  (`docs/remote-ssh.md`, "What does not reach a jump host"), and
  1Password's path has a space.

**Threat model, what changes.** A program of the person's that finds
DevHub's own socket for a host and logs into _that host_ (record 5's first
"does not defend") is now also passed through to `agent` for that login.
It already got `SSH_AUTH_SOCK`'s agent for anything; the difference is
which agent, and that `agent` sees DevHub, not that program, as the one
asking, so an approval 1Password remembers for DevHub covers it. The login
is still only to the socket's own host and only that session's.

**What to verify on a Mac.** 1Password's SSH agent through `[ssh] agent`:
a Workspace's opening with its key, the approval naming DevHub (and what
"remember for this app" then covers), the path with its space, a quiet
opening while 1Password is locked (the opening should fail as a host
without a key, and the log should say why), and 1Password not running.

**Open questions.**

1. Should an Agent's socket pass through to `[ssh] agent` too (so an
   Agent's `git push` can use 1Password's keys)? Not done: 1Password
   would see DevHub, not the Agent, as the program asking, and an
   approval it remembers for DevHub would cover every Agent. The safer
   answer is the one built; the alternative is a grant of its own.
2. Per-host agents (`[[ssh.agents]] socket = …, hosts = […]`)? One agent
   for every host is built; `IdentityAgent` per `Host` in `~/.ssh/config`
   already does per host, outside DevHub's agent.
3. Should DevHub warn when `ssh -G` shows an `IdentityAgent` for a
   Workspace's host while `[[ssh.keys]]` or `[ssh] agent` is set (those
   are then not used for it)? Not done here.

## 10. What `[ssh] agent` is asked, narrowed (2026-12)

Changes record 9's "DevHub's own ssh only". What it does not name stands.

Record 9 kept `[ssh] agent` to a login's signature, but every other
message on such a connection (adding or removing keys, locking, an
extension other than `session-bind`) was still passed on to it, as
pass-through does for `SSH_AUTH_SOCK`. DevHub's own ssh needs none of
them. Now `[ssh] agent` is asked a listing, the bind and that session's
login's signature only; anything else is refused (`SSH_AGENT_FAILURE`)
and logged (`secrets log`, target `[ssh] agent`, the message's type), and
never reaches it. `SSH_AUTH_SOCK`'s pass-through is unchanged.

## 11. Who connected is checked: a socket is its owner's processes' (2026-12)

Changes record 5 ("What is not defended": another Agent's socket, and a
program that logs into DevHub's own socket's host) and answers its open
question. What it does not name stands as records 3, 5, 6, 9 and 10 say.

**Why.** Every Agent runs as the same OS user, and every socket is in one
directory any of the person's programs can list. A process of Agent B
could connect to Agent A's socket and ride A's grant and the signatures
remembered for A until quit; the question named A. Record 5 asked whether
to stop remembering Agent signatures altogether. Remembering
is kept, scoped to that Agent for real.

**What was weighed.**

- **A proof the process holds** (taken in record 5 for tokens, and
  rejected). An environment variable is no proof: another process of the
  same user reads it (`/proc/<pid>/environ` on Linux, `ps eww` on macOS).
  An inherited descriptor (a socket pair) would be: only the process tree
  that inherited it holds it. But stock ssh speaks only the agent protocol
  to a path in `SSH_AUTH_SOCK`; there is nowhere to present a descriptor or
  a token, and an Agent's PTY is started by the tmux server, which passes
  no descriptor of DevHub's. Not taken: it cannot reach ssh.
- **The peer's credentials** (taken). The kernel records the process that
  called `connect()` (`SO_PEERCRED` on Linux, `LOCAL_PEERPID` on macOS).
  Node has no call for either, and no native addon is in the tree. The
  helper is a hidden word of the `devhub` command, `devhub __peer`
  (`cli/peer*.go`, as `__hub` is): the Go CLI is always built, for both
  platforms, cgo off, and its path is already known to `SshSecrets`
  (`SshSecretsPorts.devhub`); the standard library's `syscall` covers both
  calls. Not a C helper in `out/native`: those are built only where a
  compiler is found, and say so when not, which here would turn the check
  off. Not `ss` or `lsof`: not installed everywhere, and slower.
  Record 5 set this aside as "native code, gain not certain"; the helper
  needs no native code of DevHub's, and the gain is the one asked for.

**What is checked, per connection.** Before the first request is answered
(`AgentPolicy.admit`, asked at accept, while ssh waits for the agent):

1. The socket owner's root (`SshSecretsPorts.root`): for an Agent, the
   pid of its PTY's program (its host, or a terminal Agent's CLI), read
   from tmux now (`ptyList`, the window whose id is the Agent's) — never
   from the host's `pid` file, which any process of the person's can
   rewrite; for DevHub's own socket for a host, DevHub's main process.
2. The peer: the accepted connection's descriptor is shared, as
   descriptor 3, with one `sh` (`sshPeer.ts`, `PEER_SCRIPT`), passed by
   number so Node keeps reading the socket (passing the socket as a stream
   makes Node stop reading it). The script asks `devhub __peer` for the
   pid, reads its start at once (`started`), walks its parents in one `ps`
   listing to the root (`descends`, new in `processTree.ts`, beside `tree`;
   one listing, not a `started` per process, so a check is one `ps`), and
   checks the pid is still the process whose start it read (`same`).
3. The answer is `within`, `outside`, or `unknown` with why.

**What follows.**

- **Within:** as before (the grant, `hosts`, the binding, the approval).
  An Agent's signature is remembered (`remember_until_quit`) only on a
  connection bound to its host and proven (`SshRequest.bound` is given
  both).
- **Outside, or no root** (an Agent whose PTY is not running, a process
  that ended before it was read): refused whole. Every request is
  `SSH_AGENT_FAILURE` (ssh: "agent refused operation"): no DevHub key
  listed or read, no signature, nothing passed through to the person's
  agent or to `[ssh] agent`. A `refused` line of `secrets log` (action
  `ssh-agent-connection`, target the socket's path; for DevHub's own
  socket, the host) says whose socket, which process (pid, command) and
  why, and what to do: use one's own `SSH_AUTH_SOCK`, run ssh from the
  Agent's command, not from a detached process.
- **Unknown** (the `devhub` command missing or broken, `ps` or tmux not
  answering, five seconds passed): never swallowed, and never let in as
  proven. A `failed` line says why. On an Agent's socket each signature is
  asked, never remembered and no remembered approval used — the safe
  fallback of record 5's open question, for that connection only. On
  DevHub's own socket the binding rule of record 5 decides alone, as
  before this record: refusing there would leave every SSH Workspace
  unopenable on a broken build.

**DevHub's own sockets.** The same mechanism, with DevHub's main process as
the root. Every ssh DevHub runs to a host starts under it: the master and
commands from main, the hub from main, a terminal's ssh from the pty host
(an Electron utility process, a child of main that ends with it). A master
under `ControlPersist` forks into the background (re-parented to init)
only after it has authenticated, on a connection let in while its parent
lived; a `ProxyJump` hop's ssh is its child. The tmux server is started by
a short `tmux` command and daemonizes, so no Agent descends from DevHub.
So an Agent that finds DevHub's own socket for a host is now refused,
which closes record 6's widest gap (logging into that host as any user the
key allows, with any of DevHub's keys, for as long as DevHub runs).

**What is still not defended.**

- A program DevHub's own ssh starts (a `ProxyCommand` in
  `~/.ssh/config`): it descends from DevHub.
- Making another Agent's PTY run it: typing into its pane (`tmux
send-keys`), writing its host's input, or starting a process inside its
  PTY (`split-window`, `respawn-pane`). The check proves where a process
  started, not who asked for it.
- Reading another process's memory (`ptrace`), and a connection handed on
  by a process that was let in (`SCM_RIGHTS`).
- A pid handed to another process between `connect()` and the check: the
  peer reads its pid at once and its start right after, so the pid space
  would have to wrap in those milliseconds. Linux's `SO_PEERPIDFD` (6.5
  and later) would close it; not used, since macOS has no equal.

**Words.** `/devhub` ("SSH") says that only processes started from the
Agent's own pane are let in on its socket, and that a detached process
(`nohup`, a double fork) is not.

**What to verify.** Linux, against a scratch socket outside the app: `devhub
__peer` names the connecting process, the socket keeps working after the
check, a grandchild of the root is `within`, another root is `outside`, a
missing helper is `unknown` (about 25 ms a check). Not run: the app end to
end on either platform; on macOS at all (`LOCAL_PEERPID`, `ps -o comm=`,
the pty host's place under main, `ControlPersist`).

## 12. Record 11's peer check, corrected for DevHub's own sockets (2026-12)

Changes record 11 ("What follows", "DevHub's own sockets", the pid-reuse
limit). What it does not name stands as record 11 says.

**Why.** Record 11 refused a process outside DevHub's tree whole on DevHub's
own socket too. But DevHub does not turn agent forwarding off: with
`ForwardAgent` for a host in `~/.ssh/config`, a `ControlPersist` master —
re-parented to init once it goes to the background, or left from before a
DevHub restart — opens a new connection to the socket for each forwarded
request. Before record 11 that connection got the person's own agent (record
5's unattributed connection); record 11 gave it nothing. And the root of an
Agent was looked up (tmux) before the peer was read, so the pid-reuse window
was a tmux call, not milliseconds; the lookup (`ptyList`) could also take
sessions in, and waited on tmux's gate with no bound.

**What changes.**

- **DevHub's own socket: `foreign`, not refused.** A process that does not
  descend from DevHub's main process is taken as a connection not bound to
  the host, whatever it binds (`Admission.foreign`): DevHub's keys and
  `[ssh] agent` are withheld, the person's own agent (`SSH_AUTH_SOCK`) is
  passed through, as record 5 has it. Its `refused` line
  (`ssh-agent-connection`) says so, and that a forwarded agent from a
  background master is such a connection. An Agent's socket stays refused
  whole: an Agent has its own socket for the person's agent.
- **The peer first.** `readPeer` reads the peer's pid and start
  (`PEER_SCRIPT`) before it asks for the root, and walks the parents in a
  second `sh` (`DESCENDS_SCRIPT`). The root is read from the listing the
  Task Manager reads (`ptyProcesses`: no session taken in), each step
  bounded to five seconds (`unknown` past it). A client gone before an
  `unknown` answer is not logged: it asks nothing more.
- **Agents' forwarding.** An Agent's own ssh under `ControlPersist` with
  `ForwardAgent`: its background master is no longer in the Agent's tree,
  so a forwarded request from it is refused. The refusal and `docs/secrets.md`
  say so.

**Not defended, added.** On DevHub's own socket, a process started by an
extension host, a language server or a user command descends from DevHub
and is let in; the binding rule still decides what it may sign.

## 13. A grant default written by an Agent is asked about before it applies (2026-12)

Closes what record 8 left open ("Who can write it"): an Agent that edited
`settings.toml` to add `secrets_for_programs` to `[secrets] agent_access`,
a grant to `[browser] agent_access` or a reference to `[secrets]
for_agents` had it at once.

It no longer does. A change to `settings.toml` made by anything but
DevHub's own write is not applied: DevHub runs on the settings it has and
asks the person whether to reload, with the diff by key
(`secrets.agent_access: (未設定) → [ "secrets_for_programs" ]`). The rule is
for every setting and is recorded with its reasons in
`decisions/settings-reload.md`, record 1; nothing here is particular to
secrets. What record 8 says of the roads through DevHub stands: none an
Agent reaches writes the file, and one added later would be asked about
the same way.

Still not defended: the file is read as it is at launch, so an Agent that
can end DevHub and have it started again gets what it wrote. Every use of
a secret is still approved by the person, as before.

## 14. SSH's questions are asked in DevHub; `ssh` is a grant; the agent is ssh_config's (2026-12)

Changes records 2 ("SSH": a prompt nobody registered an answer for is
refused at once; a host key is never accepted in DevHub), 3 (no keys for an
Agent without the grant, the one hidden capability), 8 (the program grant
covered SSH), 9 and 10 (`[ssh] agent`). What it does not name stands: a
key and its passphrase never leave DevHub, a password handed to an Agent's
process is approved every time, only the person answers, every use and
refusal is a line of the log.

**Why.** Nowhere in DevHub could the person type a password, a passphrase
or accept a new host: DevHub answered from what was registered beforehand
or refused, and the reason was in `secrets log` alone. An approval was a
sheet over the window, apart from every other permission prompt, that
expired two minutes after it was asked, seen or not, and that another
question could close (below). An Agent without the grant was shown no key
and told nothing. The person's own agent (1Password's) was reached by an
Agent's ssh with no question of DevHub's at all. And the agent for DevHub's
own ssh was a setting of DevHub's beside the one ssh already has.

### The grant

`ssh` is an Agent's grant of the one grant list (`model/grants.ts`, the
group コマンドと SSH), beside `secrets_for_programs`, which is now only
what its name says (`secrets exec`). Its default is `[ssh] agent_access`
(a string array, `[]` by default), by record 8's rule that `<table>
agent_access` is what Agents start with for that table's thing, and it
has its switch in Settings, General, 「エージェントの許可の既定」. No alias:
an Agent that had `secrets_for_programs` for its ssh is given `ssh`.

Without it an Agent's ssh gets nothing from DevHub, and is told:

- a password, passphrase, host-key or other prompt is refused on ssh's
  stderr with the grant's refusal (`sshRefusal`), complete on its own;
- a signature is refused, for DevHub's keys and for the person's own
  agent's alike (below). The agent protocol has no words for a refusal,
  but ssh prints the key's comment when a signature fails (`signing failed
for ED25519 "<comment>" from agent: agent refused operation`), so the
  keys are **listed**, each with a comment that says the grant is off, what
  was not done and whom to ask. The comment is ASCII English: ssh escapes
  anything else it prints unless the locale is UTF-8. A key whose public
  half can only be read by asking another program (an `op://` reference,
  which makes 1Password ask the person) is listed once that half is known,
  not read for the listing;
- `agent-access` and `browser status` say the grant with the others, and
  the /devhub skill says the above.

Record 3's exception (the one capability hidden rather than said off) is
gone.

### DevHub is the gate per Agent

An Agent's socket was DevHub's keys under the grant and an approval, and
everything else passed through to the person's agent under that agent's
rules alone. Now every request on an Agent's socket is DevHub's to decide:

- **A listing** is DevHub's keys and the person's agent's, with or without
  the grant (a listing uses nothing).
- **A signature**, with a key DevHub holds or one the person's agent
  holds, needs the grant and the person's approval of that use, naming the
  Agent, the key (its `[[ssh.keys]]` name, or the agent's comment and the
  key's fingerprint) and the host as far as the connection says it. An
  approved one for the person's agent's key is then passed to that agent,
  which asks what it asks: a second gate, which sees DevHub as the program
  asking.
- **Remembering** is the person's choice at the question, not a setting's:
  a second row, "until DevHub quits, for this Agent, this key and this
  host". It is offered only on a connection bound to its host
  (`session-bind`, not forwarded) whose process was found to be that
  Agent's (record 11); it holds for that Agent alone and is dropped with
  the Agent's grant, the settings or the store changing. `[secrets]
remember_until_quit` no longer decides it (it would have remembered
  without being asked, and says nothing of a key the person's agent
  holds).
- **Anything else** (adding or removing keys, locking, an extension other
  than the bind) is refused and logged: an Agent's ssh needs none of it.

What this does not defend is what records 5 and 11 already say, and one
thing more: **an ssh that does not come to DevHub's socket.** `IdentityAgent`
in `~/.ssh/config` overrides `SSH_AUTH_SOCK` (ssh_config(5)), so for a
host it names, an Agent's own ssh talks to that agent directly and DevHub
is not asked; that agent's own prompt is then the only gate, and it sees
the Agent's process. DevHub could stand in front only by running the
Agent's ssh itself (a program named `ssh` before the real one on its
`PATH`, adding `-o IdentityAgent=`), which is not built: `scp` and `sftp`
call ssh by a compiled-in path, and a wrapper of the person's own tools is
a mechanism of its own (open question 1). An Agent that connects to the
person's agent's socket by its path is the same case, as it always was.

### The agent for a host is ssh_config's

`[ssh] agent` is removed, with no alias: a file that still has it is
refused as a retired key (`REFUSED_KEYS`), whose sentence says to write
`IdentityAgent` in `~/.ssh/config` instead. The agent a host's keys come from is described where the
connection is: the host's `IdentityAgent` as `ssh -G <host>` prints it,
read with the rest of the host's configuration.

- **DevHub's own ssh** to a host runs on DevHub's socket for that host,
  named on its command line (`-o IdentityAgent=`, which a `~/.ssh/config`
  line cannot override), whenever DevHub holds a key or the host has an
  `IdentityAgent`. That socket passes through to the host's
  `IdentityAgent` — a path; `SSH_AUTH_SOCK` or none set: the
  `SSH_AUTH_SOCK` DevHub started with; `none`: no agent; `$NAME`: that
  variable as DevHub started — under record 9's rule, kept whole: only on
  a connection bound to the host, and asked only a listing, the bind and
  that session's login's signature (record 10). So `[[ssh.keys]]` and the
  person's agent both work for a host that names an `IdentityAgent`,
  which record 9 could not do without its own setting.
- A `ProxyJump` hop is another ssh, which reads its own configuration:
  its `IdentityAgent` is used by that ssh directly, as before.
- **An Agent's ssh** reads `~/.ssh/config` itself. Where it comes to
  DevHub's socket, that socket passes through to the `SSH_AUTH_SOCK`
  DevHub started with, gated as above; where the host has an
  `IdentityAgent`, see above.

### One fact: the credential question

Every question about a credential is one pending fact held in main
(`Credentials`, `main/secrets/credentials.ts`: the registry `secrets
approve` already read), of three kinds:

| Kind      | What the person does                                                           | Asked for                                                                                      |
| --------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `approve` | chooses a row (use once, use and remember, a login among several) or refuses   | a login's fill, a program run with secrets, a signature, a stored password handed to a program |
| `secret`  | types a value, or picks a remembered login; may have what was typed remembered | a password, a passphrase, a server's other question                                            |
| `confirm` | reads a new host's key fingerprint and accepts it or not                       | ssh's "The authenticity of host … can't be established"                                        |

Each surface draws it and none owns it; which draws it is one rule, by who
asks:

- **An Agent** (a GUI Agent): a card in its conversation, drawn with the
  request card's parts. The conversation's pane draws it from main's
  snapshot (`AgentWire.credentialQuestions`), as it draws the question
  about Claude's 5-hour limit: it is not in the transcript, which the
  conversation engine and its journal hold, and not a request of the
  CLI's, so it is not listed by `agent requests`, not answerable by
  `agent answer`, and not a member's prompt a leader may answer.
- **An Agent on an Orchestrator's task**: the same card. The decision is
  that an escalation on its task also reflects it for as long as it
  stands (as a `browser ask`'s does): who asks for what, a link that
  opens the Agent's conversation, and 「断る」, never an approval or a
  value, since an escalation's answer is stored and may be read by a
  leader. That reflection is not built yet ("Not in this").
- **No conversation to draw it in** (a Workspace's own ssh; a terminal
  that is no Agent's; an Agent in a terminal): a notice that stands while
  the question does, with the input and the buttons in it, as the
  Tailscale sign-in's stands with its buttons. A notice gained an input
  for this (`NoticeInput`): what is typed is handed to the button
  pressed and kept nowhere.

The window sheet is gone for these (`PaneService.question`), and so is the
two-minute limit: a question stands until it is answered, its asker is
gone (the command ended, ssh gave up, the Agent closed) or its grant is
taken away, and each of those is said as what it is, never as the person's
refusal. ssh's own limits still run (the server's `LoginGraceTime`): a
question answered after ssh gave up says so.

**Who answers.** The person, in DevHub's window: the card's and the
notice's buttons call main directly, and main checks that the answer came
from its own window's document. Not `pane answer`, not `agent answer`, not
a leader, not an escalation's answer. Touch ID follows where it did (a
fill, a program, a signature, a password handed over). `secrets approve`
from a terminal stays what it was: an `approve` question only, only where
Touch ID then confirms it, and never a value.

**The value.** A typed value goes from the document to main in the one
call that answers the question, and from there to ssh's pipe (a password)
or into DevHub's agent (a passphrase). It is not in the question, the
transcript, an escalation, the notice's journal or history, a log, an
argv or the settings; the page IPC keeps no call's arguments (it times a
call by its channel).

### What can be answered

- **A password** (`<user>@<host>'s password:`, `(<user>@<host>)
Password:`): the logins of `ssh://<host>` for that user are offered,
  each a row — with several the person picks; one is never taken silently
  — beside typing one. What was typed can be remembered on the spot, as a
  DevHub login (`devhub://web/…`, origin `ssh://<host>`, that user), which
  the question names before it is saved.
- **A passphrase** (`Enter passphrase for key '<path>':`): typed, and
  taken by DevHub's agent, which opens the key file with it and holds the
  key for this run. The askpass still answers no passphrase prompt: ssh is
  told to try again, and the next attempt is signed by the agent (DevHub's
  own ssh retries by itself). The passphrase is not stored: keeping one
  is `[[ssh.keys]]`'s `passphrase`, which the person writes. A path ssh
  cut short (100 characters) or one that is not absolute names no file
  DevHub can open, and is refused saying so.
- **A server's other question** (keyboard-interactive: a one-time code, a
  PIN): typed, never remembered, never offered a login.
- **A new host key**: accepted in DevHub after its fingerprint is shown
  (ssh records it in `known_hosts`, as when the person answers ssh
  themselves).
- **A changed host key is never accepted by a button.** ssh does not ask
  about one, it stops; DevHub says that the key differs from the one known,
  what that may mean (the host was reinstalled; or something stands
  between) and what to do (check with whoever runs the host, then remove
  the old key with `ssh-keygen -R`), and no longer calls it a host DevHub
  does not know.
- **git over HTTPS** falls back to `SSH_ASKPASS` for `Username for
'https://…'` and `Password for 'https://…'`. It is refused, saying that
  DevHub answers ssh only and what to use (an ssh remote, or git's
  credential helper).

**The prompt's text is not DevHub's.** A server can send any
keyboard-interactive prompt, and an Agent can run `secrets askpass` with
any text. So a question is always in DevHub's words: who asks (the Agent,
or DevHub's own connection), that what is typed goes to the program that
asked, and the host as the prompt claims it; the prompt itself is shown
only as a quotation, cut short and with control and direction characters
removed, marked as the other side's words. For an Agent the question says
that the program asking may be the Agent itself, which then reads what is
typed.

### A Workspace's own ssh

DevHub's own ssh always runs with the askpass forced (`BatchMode=no`,
`NumberOfPasswordPrompts=1`), so a prompt reaches DevHub and ssh never
waits at a terminal nobody sees. Whether DevHub may ask the person about
it is said per ssh:

- **The opening the person started** asks: a standing notice with the
  input. The opening's time budget does not run while a question stands.
- **A quiet opening, a background command, a poll** never asks: it is
  answered from what is remembered (one matching login) or refused, as
  before.
- **A refusal holds**: a question the person declined is not asked again
  by the openings behind it. A notice says so for the host, and its
  「もう一度尋ねる」 lets the next opening ask.
- **A key opened by a typed passphrase** is used by running the
  opening's ssh once more (`SshRuntimeSecrets.opening`'s `again`).

### Not in this

- **An Agent on an SSH host** runs its ssh there, where DevHub's askpass
  and agent socket do not reach (they are files and sockets of this
  machine). Its ssh is the host's own, as before; nothing here asks for
  it. Reaching it would need the askpass and the agent carried over the
  Workspace's connection (a forwarded socket, a `devhub` there that calls
  home), which is a mechanism of its own.
- The phone draws the card and cannot answer it: an answer is taken
  from DevHub's own window only.
- **The escalation for an Agent on an Orchestrator's task** (above) is
  not built: such an Agent's question is the card in its conversation
  alone, and nothing on its task says that it waits.

### The questions queue (found on the way)

Every question in the window's quick pick shared one identity, so a
question put up while another stood closed it, and its asker was told the
person had chosen nothing (`main/shell/modals.ts`). Each question is its
own now, they are drawn one at a time in the order asked, and a sheet main
takes down answers nothing (`Modals.withdraw`), which `PaneService` no
longer reads as a refusal.

### Open questions

1. Should DevHub put its own `ssh` before the person's on an Agent's
   `PATH`, so a host with `IdentityAgent` is gated too?
2. Should an escalation be able to approve (not only refuse and link)? It
   would need an answer road that is not stored and that only the person
   reaches.

## 15. Secrets are registered on a page, and a passphrase can be remembered (2026-12)

Changes record 7 (the clipboard command), record 14 ("A passphrase", and
where a key for DevHub's agent comes from) and the words of the refusals in
records 1 and 2. What they do not name stands.

**Why.** A person who needed an API key was told to copy it and run a command
with a reference in it. There was no place that showed what DevHub had been
given, what each was for or how to take one back. And a passphrase typed when
ssh asked was asked for again after every quit, unless the person stored it
from a terminal and wrote an entry in the settings.

**What was decided.**

- **One page, シークレット in the Settings window**, lists what DevHub
  remembers and is where a value is registered, replaced and removed. A list
  is a page of Settings because it is a record of the person's own that is
  looked at rarely, as Trust is.
- **One way to it.** Whatever finds a value missing says so to `SecretDesk`,
  which has one notice per reference with one button, and holds what the
  person had asked for until the value is there. A surface never words this
  itself, and none names a command. The CLI's `secrets` verbs stay, for a
  terminal.
- **`save_clipboard_as_secret` is gone; `register_secret` opens the page's
  form.** The clipboard command never drew the value, but it made the person
  type the reference by heart and could store whatever was last copied. A
  masked field is where every other program takes a secret.
- **A value is never shown, and its length is not said** (`secrets set` and
  `secrets logins` do not say it any more either). What a page can show, a
  screen share, an extension or an Agent reading the screen can read. The mask
  in an Agent's output keeps saying a length (record 1): it stands for a text
  the Agent is reading, whose length changes what it reads.
- **What goes on, goes on only when it was registered from there.** A key
  registered later on the person's own initiative starts nothing by itself:
  an Agent opened an hour after it was asked for would be a surprise.
- **What the settings say is not edited there**, with one exception. The first
  Claude API key registered is also named in `[claude] api_keys`: with the list
  empty nothing would use it, and the button that brought the person there
  promised that it would be used.
- **A value too short to be masked is not stored** (`storeSecret`), whoever
  gives it: the page, `secrets set`, an extension. One under four characters
  is a paste cut off, or would stand as it is in what an Agent reads. A login's
  password is taken as it is: its length is its site's rule.
- **When each was last used is written down** (`secret-uses.json`), at the one
  resolver, so it is every use there is. It is a reference and a time: an
  Agent's uses, who and what for, are the audit log's.
- **A passphrase can be remembered, by the same tick as a password.** It goes
  into DevHub's store under the key's identity (the SHA-256 of its public
  half), so a key that moves is the same key and a file that has become
  another key is not opened with the old one's. Which file it opens is a
  record of DevHub's own; the settings are the person's to write, and a tick
  at a question is not that.
- **It is DevHub's agent's alone.** Its namespace, `ssh-passphrases`, is
  refused wherever a reference is taken: every setting, `fill-secret`,
  `secrets exec`, `secrets set` and `secrets delete`. So no list the person
  keeps (`[secrets] for_agents`) can open it to an Agent. What it opens is
  used under record 14's rules unchanged: the grant, the approval, Touch ID.
  The askpass still answers no passphrase prompt.
- **1Password's items are rows without a field.** A vault is one row: what is
  in it is known only by asking 1Password, which asks the person to unlock it,
  and opening a page of settings must not.
- **The phone has none of this.** It neither lists nor edits, as it answers no
  question about a secret (record 14).

**What was not taken.**

- _A dialog at the place that needs the key._ It would be a second place where
  a value is typed, with its own masking, saving and errors.
- _A "show" button behind Touch ID._ The value would still cross to a page and
  be on the screen; whoever has forgotten it can make another.
- _Writing `[[ssh.keys]]` for a ticked passphrase._ It would put an entry the
  person did not write in their file, and tie the passphrase to a path.

## 16. One register, one refusal, and the escalation (2026-12)

Changes record 14: where a question about a credential is held, and its
"Not in this" on the escalation. What it does not name stands.

- **The question is in the register every question to the person is in**
  (`main/questions/questions.ts`), not in one of `Credentials`' own.
  `Credentials` words it and acts on the answer; `secrets approve` reads it
  there, and `pane asks` lists it, saying where it is answered. Two lists of
  what waits on the person were two places to forget one in. Where it is
  drawn, who may answer it and how long it stands are record 14's.
- **A refusal for want of a grant is built by one function**
  (`grantRefusal`, `model/grants.ts`): the sentences records 1 and 2 give
  for theirs are examples of what it says, not its words.
- **The escalation is built** (`docs/orchestrator.md`, "A question about a
  secret"). It takes no words at all, which record 14 did not say: an
  escalation's answer is stored and a leader may read it, and a field beside
  a question about a password invites the password. Its one button is
  「断る」, and it names the question by its Agent, number and time, since
  questions are numbered afresh each run and an escalation outlives one.

## 17. Who runs `devhub --tell` is read from its process (2026-12)

Changes record 1 ("a CLI caller is identified by what its environment
carries") for a caller on this machine. Uses record 11's check.

**Why.** `DEVHUB_ORIGIN` was all that said which Agent a `devhub --tell`
came from, and that it came from none. It is the caller's own word, so an
Agent could be taken for the person's terminal, for a program outside DevHub
or for another Agent, and have what that one may do. A terminal an Agent
opened (`term run`) said that it was no Agent's by itself.

**What was decided.**

- **The process that connected decides.** Its pid is the kernel's
  (`readPeer`), and it is looked for among the processes of this machine's
  PTYs, as tmux lists them now. One started in an Agent's PTY is that
  Agent's; so is one in a terminal an Agent opened (`PaneOwners`). What the
  environment says is then not asked, and a disagreement is a line of the
  log. A new session (`setsid`, `nohup` while its parent lives) changes no
  parent, so it changes nothing.
- **Only where it decides a right** (`callerDecides`): the verbs that are
  the person's alone, those held to a grant (`browser`, `pane`, `term`,
  `secrets exec`, `secrets askpass`), `agent answer`, since no Agent
  answers its own permission prompt, and the starts of an Agent
  (`agent new`, `issue assign`, `agent resume`), since the person may choose
  what the leader and its members may not. The check is two short `sh`s and a
  tmux listing (50 to 65 ms for the two on a busy Linux machine). The other
  verbs take the environment's word: there it decides who is credited and
  the rules of an Agent's conduct (what a member leaves to its leader, not
  stopping itself, not writing over direct talk), which guard against a
  mistake.
- **A caller that names no Agent and cannot be checked is refused**, with
  why: it may be one. One that names an Agent goes on as that Agent, which
  is the lesser right.
- **A question names what is known.** `secrets exec` and the askpass ask the
  person each time for a caller that is no Agent (record 3), and called it
  「エージェントでないターミナル」 on its own word. Now only a terminal of DevHub's on
  this machine that no Agent opened is called that; anything else is
  「エージェントのものか確かめられない呼び出し元」.
- **The person, in a terminal an Agent opened, is that Agent**, for as long
  as DevHub has that Agent. What runs there cannot be told from what the
  Agent runs there. The refusal says so, and to use a terminal of one's own.

**What is still not defended.** A caller found in none of this machine's
PTYs is who it says it is, so these pass for a terminal as before:

- **A process that is no longer under its Agent's.** Nothing on the machine
  says whose it was, so what it says is taken, another Agent's name too.
  Record 11 refuses that on an ssh-agent socket; here it is let through,
  since an Agent in a container, and a script an Agent left running by
  itself, are found the same way.
- **An Agent on a host, or in a container.** Its `devhub` reaches the socket
  through DevHub's own ssh or the container's runtime, so the process that
  connected is that one. The check would have to be made at the other end
  of the socket, which is not built.
- **A terminal the person let an Agent type in** (`pane share`, or
  「確かめずに実行する」): what the Agent runs there is the person's
  terminal's, which is what they let.
- **The moment before a terminal an Agent opens is recorded as its own**: a
  command it was opened with, which the person is asked about, may run first.

Closing the first two means that a caller is the person only when it is
proven to be: a terminal outside DevHub, one on a host and a nested tmux
would then have an outside program's rights. That is a choice about what
the person may do from where, and is not made here.

## 18. The Keychain has none only when it says so (2026-12)

Changes how record 1's Keychain store reads what `security` answers, and with
it `[claude]`'s key probe.

### What was wrong

Any end of `security` but 0 counted as "no such item". With the Keychain
locked, or its question cancelled, an API key that was there was said to be not
registered, for Claude and for an extension's slot, and DevHub offered to
register it; what was typed then went over it. A secret that the Keychain did not
delete was said to be gone, and its record was removed. The probe held one key's
answer, a yes or a no, and a failure was a no.

### What was decided

1. **One exit code is an answer**: 44, `errSecItemNotFound`. Every other end is a
   refusal that says why. The code is read, not the words: they are in the
   language of macOS. The words are passed on, and only the lines of the
   Keychain's own calls: a line `security` could not take is printed whole, and
   a value may be in it.
2. **What is known of a key has three states** (`KeyStateWire`): registered,
   missing, or not told, with why. Everything that offers to register a key goes
   by it, so none has a check of its own.
3. **A failed read counts over the probe.** The probe asks for the attributes,
   which a locked Keychain gives, so as not to raise macOS's question every 30
   seconds. What a read came to is kept for the same time.
4. **An Agent on the API is not taken off it because its key cannot be read
   now.** It was given the key when its CLI started.
5. **The value goes first, then the record.** A record without its value says
   what is missing; a value without its record is one nothing says the use of.
6. **A value longer than one line of `security -i` is refused before it is
   asked.** `security` stores what fits and runs the rest as another command.
7. **A value is read by `-g`, not `-w`.** `-w` prints the bytes of a value with a
   line end or a letter outside ASCII as hex, just as it prints a value that is
   those digits, so a passphrase in Japanese came back as another one. `-g` marks
   which of the two it prints. Going by the look of the text would only move the
   mistake to a value that is hex digits.
8. **1Password's failures are the third state too.** One it did not give was
   "not registered", with a fixed text on what to check. The refusal of `op`
   says that better, and "missing" is left to mean that DevHub's own store has
   none, the one case where registering helps.

### What was not chosen

- **Reading the value as the probe**, which would tell a locked Keychain at
  once: macOS would ask the person every 30 seconds.
- **Trying again until it is unlocked.** Each try may raise macOS's question.
  The next use tries.

## 19. What gives a permission, or answers for the person, is taken only from the person (2026-12)

Changes record 17: its closing choice ("Closing the first two means…") is
made here for the acts below, and for them alone. The last two entries of
its "What is still not defended" are closed for them.

**What was decided.**

- **A verb that gives a permission or answers for the person needs proof
  that it is the person.** These are turning a grant on (`agent-access`,
  `pane access`), handing over a pane (`pane share`), `secrets approve`,
  `pane answer`, and `agent answer` from a caller that names no Agent. So are
  the arguments of `devhub --agent <profile> -- …`, which reach the vendor's
  CLI: `agent new` takes none from anybody. Each
  says so where it is declared (`VerbCard.gives`, `PANE_GIVES`), and both
  the check and its refusal read that.
- **Proof is the window, or a terminal of DevHub's on this machine that
  only the person has used.** Any other caller is refused, whatever it says
  it is: another terminal app, a detached process, a host, a container, an
  extension, a user command. The refusal says why, and where the person does
  it: the question, the status bar, a new terminal.
- **A terminal stops being proof once anything else ran a command in it or
  typed into it** (`PaneOwners.usedByOthers`), since what runs there may be
  that caller's. It is recorded before the command starts, and holds as long
  as the terminal does. What the terminal may otherwise be used for does not
  change.
- **Taking away and refusing need no proof.** A grant turned off and a
  question refused give nothing. A question's row says that it refuses
  (`QuickPickRowWire.refuses`), so this is no list of words. An Agent still does
  neither.
- **Every other verb stays as record 17 left it**: a caller found in none of
  DevHub's terminals here is who it says it is.

**What is known, and left as it is.**

- **A caller found in no terminal here that names an Agent is taken for that
  Agent.** An Agent in a container and a script an Agent left running look
  the same as one that is not that Agent, and refusing them would stop both.
  It can have what that Agent was given; it cannot give itself anything.
- **The rules of an Agent's conduct (what a member leaves to its leader)
  go by what the caller says.** They guard against a mistake, not against a caller
  that means to pass for another, and reading the process costs each call
  the time record 17 measured. The Orchestrator is to be designed anew;
  this is looked at again then.
- **What the person starts in their own terminal is the person's**, a CLI
  that acts by itself included.
- **A program that runs as the person** reaches what their own programs
  reach, DevHub's files and terminals among them. This check tells the
  callers of `devhub` apart and is no wall against such a program.

**What was not taken.**

- _A setting or a variable that turns the check off_, for scripts and for
  DevHub's own end-to-end tests. The tests pick the row in the window, or
  type in a terminal they opened.
- _The same proof for every verb of the person's._ A terminal outside
  DevHub, or one on a host, would lose `secrets set`, `extensions` and the
  rest, which give nobody a permission.

## 20. A key that does not read is tried once per ask (2026-12)

**What was wrong.** A key of `[[ssh.keys]]` that 1Password did not give was
read again for every signature of the same ssh, and, for DevHub's own ssh, at
every opening DevHub tried by itself: after 5 seconds, then up to once a
minute, for as long as the host refused the login without it. Each read may
put 1Password's prompt on the screen. The time the person took over that
prompt also counted against the opening's few seconds.

**What was decided.**

- **One connection to the agent tries a key once.** The next connection tries
  it again; nothing is kept between them, and the reason is in `secrets log`
  as before.
- **For DevHub's own ssh, reading a key is a question to the person**, as a
  password is (record 14): the opening's time does not run while it stands,
  and an opening refused without the key is not run again by itself. The
  Workspaces say so, and 「接続する」 tries once more. The same for every key
  DevHub holds, wherever it is read from: a locked Keychain asks too (record
  18), and a file that is gone is the person's to put back.

**What was not chosen.**

- _Trying again by itself once 1Password is unlocked._ `op` tells that only by
  being asked, and asking is the prompt.

## 21. The import from Chrome or Edge has a button and a menu row (2026-12)

Adds to record 4: the import was run from the command line alone. What it
does and who may run it stand.

**What was wrong.** A person who knew of the import could not find it. The
command line listed it for `import` and `cookie`, but not for `取り込` or
`パスワード`: its menu took a word only where one begins, and nothing separates
the words of a Japanese title. Nor for `ブラウザ`: it was listed under DevHub,
apart from the browser's commands.
And nothing on the page that lists the passwords it brings said that there
was a way to bring them.

**What was decided.**

- **A button on the シークレット page**, with the command's name, running the
  command. It is above the inspector whatever is selected, not only on the
  empty page: Claude's API key is listed there before anything is registered,
  so the page is seldom empty.
- **A row in the menu bar's ファイル menu**, with the command's name, running
  the command. An application's import is looked for there first, and by a
  person who does not know that DevHub keeps the passwords under シークレット.
- **The command is one of the browser's** in the command line, and a command
  is found by any part of its title (`docs/keybindings.md`, "The command
  line").
- **It brings the main window forward.** It asks there, and pressed in
  Settings it would have asked behind the window the person is looking at.

**What was not chosen.**

- _An item in the browser's menu._ The one menu a browser pane has is the new
  tab button's, a list of the kinds of tab.
- _More words to be found by_ (`インポート`, `クッキー`). A command is matched
  by its name in both languages and its group; a list of words nobody sees
  would be a second name to keep.

## 22. An import replaces a password only where the person said so (2026-12)

Changes record 4's sheet and record 1's "Edge passwords": an entry already
there had its password replaced, and the notice after it said how many.

**What was wrong.** A replaced password is gone, and DevHub's may be the newer
one: changed on the site and typed into DevHub, with the browser never told. The
sheet did not say that a site's passwords would replace anything, and the count
afterwards did not say whose.

**What was decided.**

- **Compared before the sheet, in main.** What the window is told is that they
  differ, and of which user. One that is the same is not a question, so it is
  counted and not listed. One of DevHub's that cannot be read is not known to be
  the same, and is asked about.
- **A replacement is a row of its own**, unchecked. A site can have a new login
  and one that differs; with one box for both, bringing in the new one would
  replace the other. The column's header does not check it: checking every site
  shown is no answer to whether each of these may go.
- **The key is asked for before the sheet when there is something to compare.**
  A first import is as it was: the sheet, then macOS's question. After that the
  question comes first, so what macOS will ask is said a step earlier, where the
  profile is chosen, for both.
- **The record is written before the password.** One that cannot be written
  leaves the password as it was. The store puts the new password whole over the
  old, so there is no moment with neither.
- **The notice names** what was replaced and what was left.
- **Logins that cannot be read keep the passwords out, not the cookies.**
  Without them nothing says which password would double or replace one. The
  cookies need none of it, so they come in, and the passwords are said to have
  stayed out, with why and what to do: before the choice too, since the person
  may rather mend the file first.

**What was not chosen.**

- _Keeping the replaced password beside the new one._ It would be a second kind
  of entry, for an Agent and for the person to choose wrongly from.
- _Taking the newer of the two._ DevHub does not keep when a password was
  changed, and a time is no answer to which of them the site takes.

## 23. A host's request is that host's, by the road it came by (2026-12)

Extends records 17 and 19 to what comes from an ssh host.

**What was wrong.** A host's `devhub` came to the same socket as this
machine's own, and said in the request which machine it was on. DevHub took
its word. What a host may not do (read the clipboard while that is off, say)
was held to a word the host could leave out.

**What was decided.**

- **One socket here for each host** (`main/cli/hostRoads.ts`), forwarded to
  that host alone. The machine of a request is the socket it came to. The
  request has no word for it, so there is nothing to compare and nothing to
  get wrong.
- **A pane is its machine's to name.** `DEVHUB_ORIGIN` with another
  machine's pane, Workspace or Agent is refused (`originOnRoad.ts`), for an
  open and for `--tell` alike. Among a host's own Agents it is the host's
  word: whoever runs programs there as the person can be any of them.
- **A host's caller is never read from a process.** The process that connects
  is the ssh that carries the request, and says nothing of who is behind it.
  So one that names no Agent is not known to be the person (record 19).
- **A host is asked about where it reaches past itself**
  (`main/cli/tell/beyondHost.ts`). On its own machine a host's caller does
  what it always could. It reads the boards, and says things to whom it likes.
  What starts, ends, answers or reads an Agent of another machine, puts it on
  a task or takes it off one, ends or changes a gate, takes away the order of
  two tasks, makes another's task wait, or acts on DevHub as a whole (a
  command of the window, an Issue assigned with no Workspace named, a gate
  that runs a command here), is asked of the person in the window: this once,
  or everything from that host until DevHub quits. A gate is its tasks': an
  Agent there changes one before its own task alone unasked. An Agent makes
  its own task wait unasked; what makes another's wait (an order, a new gate,
  a new task before it) changes that task, and an order taken away can start
  another's work. For a gate, an order, who works on a task and a member's
  question put to the person, there is one answer more, for that host and
  those tasks until DevHub quits, so that a leader on a host is not asked
  about at every step; it never lets a gate run a command here.
  A verb is held unless its card says it only says something
  (`VerbCard.onlySays`). Two Agents on one open task read each other unasked.
- **In a pane it is the same.** A host's terminal is the person's on that
  host; in another machine's Workspace it is a program's, and is asked about
  by the pane as any other is.

**What was not chosen.**

- _A secret in the shim, sent with each request._ It would be readable by
  whoever can run the shim, and it would still be a word of the request.
- _Refusing a host everything past itself._ A leader here and members there
  work on one task, and the person may want a host to drive this machine.
  That is theirs to say, and now they are asked.
- _Keeping the answer in a file._ A host let in for good would be let in
  after it had changed hands.
- _Holding what a host says to an Agent here._ It is marked as the sender's,
  as every Agent's words are, and what the Agent then does is held by its own
  permissions.
- _Asking the ssh master which channel a connection came by._ OpenSSH does not
  say.

## 24. A grant is the settings' as they are now, or the person's word on that holder (2026-12)

**The rule.** What an Agent may do is the settings' grants
(`<table> agent_access`) as they are now, plus or minus only what the
person gave or took on that Agent itself. The same store holds a
terminal's grants (`GrantStore`, `model/grantStore.ts`;
`docs/decisions/layout.md`, "A terminal's grants"), by the same rule. This
replaces what record 8 ("Behaviour, as the browser's") and that record say
of the person's first check: that it holds the holder's whole list.

**Why.** The first check on an Agent used to keep its whole list: a grant
the person took out of the settings, to take it from every Agent, stayed
with each Agent they had set anything on, and nothing said so. A list
copied by an act about one grant stops following its source for all the
others.

**What is kept** is the difference, grant by grant. A grant set to what the
settings say is no difference: it is the settings' again, so taking back a
check leaves nothing behind. A difference already kept stays when the
settings come to say the same: the person said it of this Agent, and the
settings taking it out later does not take that word.

**What goes with a grant** goes the same way whoever took it, the person on
the Agent or a change of the settings (`BrowserAgents.follow`): with no
container grant left the Agent stops in the browser and what it asked there
is withdrawn, a container out of reach closes its CDP connections, its
remembered approvals are forgotten. A command or a program already running
with what it was handed goes on, as it does when the person takes the grant
by hand; a question still waiting is answered too late. A terminal's grants
are read at each act and again after the person's answer, so nothing is
held by one. A change of any other setting closes nothing.

**Seen, and put back.** Where the grants are shown each says whose word it
is (`HeldGrants`): the settings', given here, or taken here. Everything set
on one Agent or terminal is put back to the settings at once (「設定に戻す」
in the card, `agent_access_reset`, `agent-access <agent> --settings`,
`pane access <pane> --settings`). Putting back can give what was taken
here, so it is held to the person as giving is (record 19). The phone shows
whose word each is and has no such row: its two grants go back by their own
checks, and it changes none of the others.

**Nothing to convert.** The grants are kept in memory for the run, never on
disk: a DevHub started on this rule starts every Agent at the settings.

## 25. What is signed for a host is that host's login, on every road (2026-12)

Changes record 5 ("A remembered signature needs a bound connection") and
record 14 ("Remembering"). What it does not name stands.

**The rule.** A signature is for a host only when it is the public key login
(RFC 4252, section 7) of the session its connection is bound to, not
forwarded, with the key asked for; a login that names the host's key too
(OpenSSH's `publickey-hostbound`) names the bound one. It is said once
(`signedFor`, `main/secrets/ssh/binding.ts`) and read on every road: DevHub's
own socket and an Agent's, a key DevHub holds and one another agent holds.

**Why.** Record 5 asked it of DevHub's own socket and of keys with `hosts`.
On an Agent's socket the binding named the host in the question and in what
was remembered, but what was signed was not held to it, so the person's word
on one host could be taken for more than they read. And what was remembered
was held by the sentence shown, whose names come from `known_hosts`.

**What follows.**

- **What is not such a login** is refused where only a login may be signed
  (DevHub's own socket, a key with `hosts`), as before. On an Agent's socket
  it is asked each time as for a host that cannot be told, with why (no
  binding, a forwarded agent, not this connection's login), and is neither
  remembered nor covered by what was. Refusing it would end what works
  today: an ssh older than OpenSSH 8.9, a client that does not bind, git's
  and `ssh-keygen`'s signatures.
- **What is remembered** is held by the Agent, the key's fingerprint and the
  host key's fingerprint (`SshRequest.remembers`). The words are only shown.
  A host that answers with another of its keys is asked about once more.
- **A connection is bound once**, to one session with one host's key.

**What is not defended**, beside records 5, 6 and 11: what a host the person
let in does with its own key. A login that names the host's key is proof
against it, and hosts older than OpenSSH 8.9 ask for one that does not.

## 26. DevHub's own ssh is known by its process, one way (2026-12)

Changes record 11 (the root of DevHub's own socket, and what an unread peer
gets there) and records 14 and 17 (the askpass's token). What it does not
name stands.

**The rule.** An asker is DevHub's own ssh when the process that connected
is, or was started by, an ssh process DevHub itself started and that still
runs, and it is that ssh for the host that one goes to. The agent's socket for
a host and the askpass ask this same question of the same list. Nothing the
asker carries or says counts, so the askpass has no token, no `--own` and no
`--host`, and DevHub writes one askpass program for every ssh.

**Why.** There were two proofs of one fact. The askpass took a token from its
environment, which every program the ssh starts inherits and another process
of the same user can read (record 11 says why that is no proof). The socket
took any descendant of DevHub's main process, which language servers,
extension hosts, user commands and the programs of `secrets exec` are too;
that is too wide for an askpass that hands out a password with no question.

**The list** (`main/terminal/ownSsh.ts`). DevHub's ssh is started in main,
in the process host or in the pty host, from a launch that names the host
(`CommandSpec.ownSsh`). Whoever starts it says its pid at once and says its
end; the two hosts pass both to main, and what a host started leaves the list
when that host ends, since nobody would say those ended. A place that starts
an ssh without naming its host gets no secret: it fails closed.

**A master in the background is not on the list, and need not be.** Tried
with DevHub's OpenSSH 10.6p2 and an sshd that takes passwords: every prompt,
a `ProxyJump` hop's included, comes from the process DevHub started or its
child, and `ControlPersist` hands the connection to a new process, with
parent 1, only after the login. That one asks the askpass nothing; what it
asks of the socket is for a forwarded agent, which gets no key of DevHub's
anyway (record 12).

**What cannot be read is not DevHub's own.** With no word from the kernel or
`ps`, the askpass is refused, and the socket gives the person's own agent
alone; before, the socket went on under the binding rule. Nobody is asked on
that socket, so there is no second gate to fall back on.

**What is not defended**: what the person's `~/.ssh/config` has that ssh run
(`ProxyCommand` and the like) is started by it, as record 11 says.

## 27. A host key's names are looked up one way (2026-12)

Changes records 3 and 5 where they read `known_hosts`. What it does not name
stands.

**The rule.** A connection is bound to a name when it is bound, not
forwarded, to a host key known under that name (`OwnHosts.boundTo`), whether
the name is a host's own or one of a key's `hosts`. What a key is known under
is read from the files ssh reads for the connection's host
(`UserKnownHostsFile`, `GlobalKnownHostsFile`) on DevHub's own socket, and from
ssh's default ones where none are known, as on an Agent's, whose ssh DevHub
did not start. A key that any line revokes has no name, in what is allowed and
in what is shown.

**Why.** The files and the revoked lines were read by three hands. A key with
`hosts` was matched by the default files even for a host with files of its
own, so DevHub's ssh to it was not given the key; and a question could name a
host by a key that was revoked.
