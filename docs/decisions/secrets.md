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

### The owner's rulings

Quoted as given:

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
(`model/domain.ts:1024`); it has no `/`. The store is the person's alone
from the CLI: `devhub --tell secrets set|list|delete`
(`main/cli/tell/command.ts:512-523`, `main/cli/tell/service.ts:7732-7780`),
refused to an Agent (`service.ts:1977-1982`).

**Four ways settings name a secret, each its own.**

| Where                        | Today                                                                                                                                                                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[claude] api_key_secret`    | a store name (`model/config.ts:736-737`), checked by `claudeProblem` (`config.ts:2841-2844`); `api_key_env` names a variable instead (`config.ts:738-739`)                                                                                    |
| `[claude] api_keys`          | labels; code **builds** the name `anthropic-api-key.<label>` (`config.ts:755-768`, `main/agent/apiKeyPool.ts:11-15`, `67-69`)                                                                                                                 |
| `[[agent_profiles]] secrets` | `{ VAR = "<store name>" }` (`config.ts:378-385`, parsed at `3171-3195`, checked at `2551-2560`)                                                                                                                                               |
| `[extensions."o/r"] secrets` | `{ slot = "<store name>" }` (`config.ts:891-892`, `2021-2028`, `2093-2095`; `ipc/extensionBroker.ts:90-91`); read and written by `main/extensions/secrets.ts:13-38`; the spec's section is `docs/editor-extensions.md:4032-4048`, `5116-5123` |

**Main never holds a launch's value.** A profile's secrets reach a program
as `SecretLocation`s — where each one is — and a few lines of shell read
them just before the program starts (`main/secrets/secretLaunch.ts:1-16`,
`56-93`; the terminal launch script at `main/terminal/tmux.ts:1252-1259`).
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
start (`domain.ts:740-790`, `794-797`, `860-872`, `938-956`), and the
Settings window is sent a mark in its place (`PLAINTEXT_KEPT`,
`domain.ts:960`).

**Redaction exists twice.** The extension broker replaces every value it
handed out by exact match (`extensionHost/broker/callLog.ts:141-157`); the
LSP trace has its own rule by key name and shape (`docs/editor-extensions.md:1790-1810`).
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
`receive_files` (`model/browserAccess.ts:31-37`); the phone sets only the
two container grants (`browserAccess.ts:40-49`); a refusal names the
grant and where it is checked (`docs/browser.md:634-736`).

**The Keychain knows DevHub by its bundle identifier.** An ad-hoc
signature's designated requirement is the code hash, so each build would
be a stranger to items the last one wrote; the bundle is re-signed with a
requirement naming the identifier instead (`scripts/darwin_bundle.py:236-272`).
DevHub's own secrets do not rely on it: they are written and read by
`/usr/bin/security` (`secretStore.ts:142-147`), so the item's access list
names `security`, not DevHub.

**The prior issue** (#202 in the project's tracker) is one line with no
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
`logins …` (below). They stay the person's (`personActs`).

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
(`DEVHUB_ORIGIN`, `main/cli/route.ts:26-29`, `main/terminal/tmux.ts:264`),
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
(`browserAccess.ts:31-37`, `65-93`): the Agent may ask for fills at all.
Each fill still needs the person's approval; the grant is only whether the
Agent may ask. Off by default, kept nowhere, as the others are. It is
**not** in `PHONE_BROWSER_GRANTS` (`browserAccess.ts:46-49`). It needs a
container grant too (`usesBrowser`).

Without it, `logins` and `fill-login` are still there and say so:

> このエージェント (`<agent>`) には「ログイン情報を入力する」の許可がないため、ログイン情報を入力しませんでした。マスターに、このエージェントのページのステータスバーにあるブラウザの項目で「ログイン情報を入力する」にチェックを入れてもらうよう頼んでください (そのまま伝えられる文: 「`<agent>` にログイン情報の入力を許可してください。ステータスバーのブラウザの項目にあります」)。許可を待つあいだ、何度も試さないでください。ほかのブラウザで代わりにログインしようとしないでください。

#### Masking

**One redaction set in main** (`main/secrets/redactions.ts`), the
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
forms; longest first (as `Redactions.apply` does). A streamed output keeps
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
  `--api-key`/`--token` arguments (`domain.ts:794-797`). A program that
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

**"Muse".** The integration the owner mentioned is most likely **Muse**,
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
   `secrets migrate`); `model/configReference.ts`; `model/domain.ts`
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
   `multi-account.md`, `editor-extensions.md` rewritten to it.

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

2. **Logins in the browser.** `model/browserAccess.ts` (`fill_logins`);
   `main/secrets/logins.ts` (records, matching by origin and registrable
   domain); the driver's `logins`, `fill-login`, `fill-secret`
   (`main/browser/driver.ts`, `cliCommand.ts`), the script's `fillLogin`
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

### Open questions for the owner

1. **`api_key_env`.** Only two schemes are allowed, and an environment
   variable is neither. Remove it (store the key with `secrets set`), or
   allow a third scheme?
2. **User ids are not masked.** The owner's rule masks every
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
10. **SSH keys.** #202 names SSH. Out of scope here (1Password's own SSH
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

## 2. The owner's answers, and SSH (2026-12)

Record 1's open questions are answered, and SSH, which record 1 left out
(its open question 10), is now in. This record names each place where it
changes record 1; what it does not name stands as record 1 says.

### The owner's rulings

The owner took the recommended answer to every one of record 1's open
questions, and asked for SSH. Quoted as given:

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
Whether the owner uses it is open (below). If they do, it already works as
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

### Open questions for the owner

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
  host's ControlMaster socket (`<userData>/ssh/…`, or
  `~/.devhub/ssh/<profile>/…`) takes any of the person's programs to that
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

**Open question for the owner.** Should an Agent's signatures stop being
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
start, with no setting to change that. The owner asked for the default to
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
  unknown word there is refused by name (`secrets.agent_access`), and only
  that entry is left out.
- An Agent starts at both lists together (`defaultGrants` in
  `model/browserAccess.ts`): one fallback, read where `grants` is read.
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

**Why.** The owner asked for the ways DevHub's ssh authenticates —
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

**Open questions for the owner.**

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
