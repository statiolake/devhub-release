# Secrets and credentials: decision records

Why DevHub's secrets and site credentials are as they are. How a record is kept: [README](../README.md#decision-records).

Records 1 and 2 were written before any of it was built. How it works now is in
[secrets.md](../secrets.md); each point below names the section that tells it.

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

Also asked, in summary: a secret's name is never built by code; an approval is
remembered per source, not per reference; a site's login is matched, not
declared, and chosen by user id among many test accounts; the person approves
each fill and the Agent never holds the value; every value is masked where an
Agent can see it; the same works for commands, with the limits of masking said;
1Password is the source for the person's own logins and Edge's saved passwords
for work; the phone gains nothing.

### Where it started

One store of flat names, the person's alone, but four ways for the settings to
name a secret: two of `[claude]`'s, one of which built names from labels in
code, a profile's and an extension's. Main never held a launch's value: a few
lines of shell read it just before the program started. Redaction existed twice,
in the extension broker and in the language servers' trace. Cookies already came
in from Chrome and Edge. An earlier request had recorded the worry that managing
passwords and SSH keys oneself is risky.

### What was decided

- **A field takes a reference because its declaration says so**, never because
  its text looks like one, and nothing inside a longer value is substituted
  ("References"). So what may use a secret is the list of references in the
  settings, and one walker over them says who uses what. The four ways became
  this one at once, moved by a command ("Moving to references").
- **Code never builds a name.** A pool's label is the reference itself.
- **Main holds the value** (`SecretValue`, one resolver: "Where a value goes").
  This overturned "main never holds a value", for three reasons:
  1. Masking needs the value, and only main is on every road by which an Agent
     sees something of DevHub's.
  2. A remote launch already had main read it; the local one was the exception.
  3. 1Password authorizes a process tree or a terminal session, so a reader in
     each launch shell would ask the person at every start.

  In return the value's type prints only its mask and crosses no IPC, and the
  callers that read it out are a short list a test holds.

- **A use the person wrote in the settings is not approved again**: writing the
  reference was the approval. What an Agent asks for at run time is, each time,
  unless its source is in `[secrets] remember_until_quit`.
- **An `op://` key counts as readable until reading it fails**: it cannot be
  probed without asking the person ("1Password").
- **A login fills only where an item names the site** ("Logins in the browser",
  "Matching"): the top document, `https` for an `https` item. A frame of another
  origin is the classic phishing frame.
- **A password goes only into a password field**, whoever named it, so that an
  Agent cannot have it written into a field the page shows or sends elsewhere (a
  comment box of the same site).
- **A fill goes only into a clean document, and the page is locked after it.** A
  script an Agent put there first could wait for the value and copy it anywhere;
  one run afterwards could read it back. No picture while the value shows, since
  a picture cannot be masked.
- **The grant is whether the Agent may ask**, off by default and not the
  phone's; the approval is of each use.
- **An answer from a terminal still raises Touch ID**, and is refused where
  there is none: a caller was known only by its environment, which any program
  of the same user can set, so an Agent's shell could approve itself. (Who the
  caller is, is read from its process since record 17.)
- **One mask, at the one place answers leave main**, with its limits said
  ("Masking"). Exact matching misses what a program transformed. Masking stops
  accidents; the approvals and the locked page are what stop an Agent that means
  to take a value.
- **No store of non-secret parameters.** A plain value is a plain setting, and a
  login's user id and hints are readable through its record. A secret for a
  field that is not a login is filled from a reference the person listed
  ([secrets.md](../secrets.md), "Logins in the browser"): an Agent never
  introduces one. Nothing binds such a value to a site, so the approval, which
  names the page and the field, is its only control. With that there is one kind
  of thing and no `secret = false`.
- **A command gets a value by environment or stdin, never in an argv**, which
  every process of the machine can read ("Programs"). The program can still send
  it anywhere, which is why each run is approved with its command line in view.

**1Password: what was compared.**

| Way in                        | Authentication                                                 | Prompts                                                               | Why not                                                                          |
| ----------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `op` CLI, desktop integration | the app authorizes the calling terminal session                | per session; reported at every call from a process without a terminal | first thought unfit for a main process without a terminal; taken in record 2     |
| SDK, desktop authentication   | the app authorizes the integration; ends after 10 idle minutes | the app's own                                                         | chosen here, then put off as a beta (record 2)                                   |
| SDK, service account          | a token                                                        | none                                                                  | cannot read Personal or Private vaults; a token is one more secret to all others |
| Connect server                | a self-hosted server and token                                 | none                                                                  | no access to personal vaults; a server to run                                    |

**1Password for Agents** (most likely the "Muse" that was mentioned: "Meta Muse"
is a partner of it) has the same pattern, run by 1Password's extension in a
browser DevHub does not have. No API for a self-built app was found, so DevHub
does the fill itself.

**Edge's passwords come in with the cookies**, in one command: the store is
read, copied and decrypted as the cookies' is, with the same key, so macOS asks
once for both ([browser.md](../browser.md), "Importing cookies and passwords
from Chrome or Edge").

### Threat model

The trust boundary is the user account, as for the control socket and the CDP
endpoint ([browser.md](../browser.md), "Security"). An Agent runs as the person,
on the person's machine.

- **Same-user processes can read the stores.** An Agent's own shell can ask the
  Keychain as DevHub does, since an item admits `/usr/bin/security`, which wrote
  it; it can read a 0600 file, or run `op` and meet 1Password's own prompt.
  DevHub does not stop that and does not claim to: the protection there is
  macOS's and 1Password's. What is guaranteed is that DevHub hands no value to
  an Agent unapproved and shows none on its own roads. An Agent that must not
  reach a source runs on a host without it.
- **Reading a filled field back.** The value is in the page's DOM after a fill.
  An Agent reads the page only through DevHub: masked, locked, and not pictured
  while the value shows. Before a fill, the clean-document rule keeps an Agent's
  script from waiting for it.
- **Rewriting the page first.** Intercepting requests touches the document, so
  an Agent cannot change the page's scripts in flight before a fill. Events
  relayed to an Agent are masked, a submitted form's body included.
- **A child process printing it.** Masked by exact forms; a transformed value
  passes.
- **Logs, IPC, settings** hold references, items and lengths, never values.
- **The Keychain's access list.** Items written by DevHub's own process would
  name DevHub, and macOS would ask the person when anything else read them. That
  identity is DevHub's bundle identifier; while DevHub is signed ad hoc,
  anything signed ad hoc can claim it, and only a Developer ID makes it real.
- **Remote hosts.** A value placed on a host is on its disk until the launch
  reads it (record 2), and whoever is root there can read it.
- **The phone** gains nothing.
- **Look-alike sites.** An Agent that goes to a look-alike origin gets "no login
  matches".

### Open questions

Record 2 answers them.

### Sources

None of these pages was read in full: each fact was taken from a search engine's
summary, so check one before building more on it. What a Mac has still to show
is in [secrets.md](../secrets.md)'s "What to verify" sections; also unchecked is
that `promptTouchID` is biometrics only, and what it does with the lid closed or
an Apple Watch.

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

Answers record 1's open questions, and brings in SSH, which it had left out
(「シークレットのやつsshにも使えるようにしてほしい」: make the secrets work for
SSH too). What it does not name stands as record 1 says.

### The answers

The recommended answer to each was taken.

1. **`[claude] api_key_env` is removed.** A key is stored and named by a
   reference; an environment variable is no third scheme.
2. **User ids and hints are not secret.** An Agent must name a user id to choose
   among test accounts. The password, and any filled value, is.
3. **Delivery through a file is accepted, narrowed**: it is deleted as soon as
   it is read, where record 1 kept it for the Agent's life.
4. **1Password starts with the `op` CLI**, behind the source adapter, since the
   SDK's desktop authentication was a beta; the SDK can take its place later.
   `op` is the person's program, as their git is, and is not bundled.
5. **"Muse"** was not answered, and nothing waits for it.
6. **Commands need a grant too** (`secrets_for_programs`), beside the approval
   of each use. It is the Agent's, not a browser container's, and stands in the
   one list of its grants; it is not on the phone. (Record 14 took ssh out of
   it.)
7. **Without Touch ID the dialog's button is the approval.**
8. **Old items move to `devhub://local/<name>`.**
9. **`remember_until_quit` is one setting**, for the kept value and the
   approval.
10. **SSH is in scope** (below).
11. **Keychain items are to be written from DevHub's own process**, so that
    macOS asks when an Agent's shell reads one, and a Developer ID is to come
    later. Not built: the store still runs `/usr/bin/security`
    ([secrets.md](../secrets.md), "Not in this version"), so record 1's threat
    model stands as it is written.
12. **`[secrets] for_agents` is within "references only in settings fields".**
13. **No argv expansion.**
14. **`env` is text again.** Record 1 had a value there that begins with
    `devhub://` or `op://` be a reference, the one place typed by its look.
    References for the environment have a table of their own, `secret_env`; a
    variable in both is refused.
15. **A one-time code is filled under the login's approval**, which names it,
    and for a moment after on the page that asks for it next.

### SSH

Three things come from the store: a password, a key's passphrase and a private
key.

- **A password is a login** whose origin is `ssh://<host>`: one matcher, two
  schemes of origin, nothing declared for SSH alone.
- **A prompt is answered by `SSH_ASKPASS`**, into ssh's pipe, never an argv or a
  file. An unknown prompt is refused.
- **A private key is held by an agent of DevHub's own**, since DevHub bundles
  the OpenSSH client only. It signs and never hands a key out, and a key with
  `hosts` signs only for those, by the host `session-bind@openssh.com` names. A
  client that does not send it is refused for such a key.
- **Each Agent has its own socket**, so that the agent knows who asks. (A path
  is no proof of that: records 5 and 11.) The person's own agent stands behind
  it.
- **DevHub's own ssh is not approved per use**: the person wrote the keys and
  opened the Workspace. `BatchMode=yes` was there so that ssh never sits at a
  prompt nobody sees; the askpass, which answers or fails at once, keeps that.
- **1Password's SSH agent** already works as the person's own agent, behind
  DevHub's. Loading `op://` keys into DevHub's agent is the other way, which
  puts them under DevHub's grant and approval.

Overturned since: a host key was never accepted in DevHub, and the person's own
agent was not gated (record 14); a passphrase was answered by the askpass, and
its answers could be remembered (record 3).

## 3. Askpass answers are never remembered; DevHub keeps every passphrase (2026-12)

Changes record 2's "SSH". What it does not name stands as record 2 says.

**Why.** Nothing proves that ssh is the program that runs
`devhub --tell secrets askpass`. An Agent can run it itself and read the value
it is approved for; with `remember_until_quit`, record 2 let it do so again
without a second question. And an `op://` key's public half is read when the
agent lists its keys, so an Agent without the grant that listed them could make
1Password ask the person.

**What was decided** ([secrets.md](../secrets.md), "SSH").

- **No askpass answer is remembered.** A password is approved every time,
  whatever `remember_until_quit` says, and the approval says that it goes to the
  program that asked, which may not be ssh. Remembering stays for signatures,
  where the key never leaves DevHub.
- **A passphrase never leaves DevHub.** Its agent opens the key file and ssh
  signs through the agent; the askpass answers no passphrase prompt, for anyone.
- **No keys for an Agent without the grant.** The one exception to record 1's
  rule that a missing grant is said, not hidden: the agent protocol can say
  something only by listing a key, and listing one meant reading it. (Overturned
  by record 14: the keys are listed under a comment that says it.)

## 4. The import chooses cookies and passwords apart, under its own name (2026-12)

Changes record 1's import of Edge's passwords.

**Why.** One checkbox per site brought in its cookies and its passwords
together. The person could not tell from the sheet which of the two a row would
bring, nor take one without the other, and the command's id still said only
cookies.

**What was decided.** One sheet still, with a column for each kind
([browser.md](../browser.md), "Importing cookies and passwords from Chrome or
Edge"). `import_browser_cookies` became `import_from_browser`, with no alias.
Main refuses a site it did not offer for that kind.

## 5. A socket's owner is checked, not taken from its path (2026-12)

Changes record 2's "SSH" (each Agent's own socket, and DevHub's own ssh) and
record 3's remembering of signatures. What it does not name stands.

**Why.** DevHub's own socket and every Agent's were in one 0700 directory of the
person's, and only the socket a client connected to decided who it was. Any
program running as the person can list that directory and connect to any socket
in it. So an Agent could use DevHub's own socket, which signed for any host
without asking, or another Agent's, with that Agent's grant and remembered
approvals. And on a connection with no `session-bind` the remembered host was
"unknown", so one approval there signed anything for any host until DevHub quit.

**What was weighed.**

- **Peer credentials** (`SO_PEERCRED`, `LOCAL_PEERPID`). Not taken then: Node
  exposes neither, `ss` and `lsof` are not installed everywhere and are open to
  races, and a `ProxyCommand` in the person's `~/.ssh/config`, which an Agent
  can edit, runs as a child of DevHub's own ssh anyway. (Taken in record 11.)
- **Secret paths and tokens.** Not taken: stock OpenSSH has no way to send a
  token to an agent; a secret path is no better, since the directory can be
  listed, another process's environment can be read as the same user, and
  `chmod` undoes an unlistable directory.
- **The binding** (taken). `session-bind@openssh.com` carries the host's
  signature over the session id, which a connecting process cannot choose
  without the host's private key.

**What was decided** ([secrets.md](../secrets.md), "SSH", "A socket's owner is
checked").

- **One socket per host for DevHub's own ssh**, and only a connection bound to
  that host, not forwarded, is DevHub's own there.
- **Anything else fails closed: withheld, not asked.** The question would name
  no Agent and no Workspace, and the person could not tell whether to allow it.
  The log says why, since the agent protocol cannot.
- **A remembered signature needs a bound connection.**

**What is not defended** is in the same section. Of an Agent that uses DevHub's
own socket, or another Agent's, record 11 closed what this one left open.

## 6. Record 5's names, files and limits, corrected (2026-12)

**Why.** Record 5 matched a `ProxyJump` hop by its name as `ProxyJump` writes
it, but ssh checks the hop's key under the hop's own `HostName` and port; and it
read only the default `known_hosts` files. Connections that were signed for
before were withheld DevHub's keys. It also said that an Agent on DevHub's own
socket gains nothing over the host's ControlMaster socket, which was not so: it
could log in as any user the key is authorized for, with any of DevHub's keys,
for as long as DevHub ran. (Record 11 closed that.)

**What was decided.** Each hop is asked `ssh -G` as the host is, one level deep,
and the files are the ones ssh reads for each ([secrets.md](../secrets.md),
"SSH", "A socket's owner is checked").

**Withheld still, a regression accepted because it fails closed**: a host
certificate, a bastion reached by a `ProxyCommand` that runs another ssh, and an
ssh older than OpenSSH 8.9.

`known_hosts` and `~/.ssh/config` are trusted as written: one line appended to
`known_hosts` is enough to have another host signed for without approval.

**Not done**: checking the login's user against `ssh -G`'s `user`, and closing a
host's socket with its Workspace. Both would narrow what a program that the
person's `~/.ssh/config` has DevHub's own ssh run can log in as, and when.

## 7. What the person reads names the window, not the CLI (2026-12)

**Why.** The sentences DevHub shows the person (Settings' help, a refused
setting, the words an Agent's refusal gives them to pass on) named
`devhub --tell secrets set`, `secrets migrate` and `agent-access`. The
person reads them in the window, and the window had no way to do two of
those (`docs/design-language.md`, "Content"; `shell/content.test.ts`).

**What was decided.** What the person can do gets a command of the window's, and
every sentence names that. The CLI keeps every verb. The two commands were
`migrate_secrets` ([secrets.md](../secrets.md), "Moving to references") and
`save_clipboard_as_secret`, whose value was never typed or drawn (replaced by
record 15).

## 8. The program grant's default is a setting, `[secrets] agent_access` (2026-12)

Adds to record 2 (answer 6), which kept the grant off for every Agent at its
start with no setting to change that. A setting was asked for.

**What was decided.**

- **The mechanism that was there**: `<table> agent_access` says what an Agent
  may do with that table's thing. An Agent starts at all the lists together.
- **Not widened into `[browser] agent_access`**, which stays the browser's, and
  not one new table of every grant, which would say the browser's defaults in a
  second place. A later change that wants one table can move the keys at once.
- **The setting reaches running Agents at once.** (That the person's first check
  held an Agent's whole list was overturned by record 24.)
- **The browser's defaults got their switches in Settings with it**, since they
  are the same kind of thing ([secrets.md](../secrets.md), "Programs", "The
  grant"). Resetting the General screen leaves them: resetting `[secrets]` would
  also clear `for_agents`.
- **The refusals no longer say that the grant is off by default**, which a
  setting can make untrue; they say that only the person decides it.

**Who can write it.** No road through DevHub that an Agent reaches writes the
setting. But an Agent runs as the person and can edit the file, and then it had
the grant at once; what held was the approval of every use. (Closed by record
13.)

## 9. Your own agent for DevHub's own ssh, `[ssh] agent` (2026-12)

The setting is gone: record 14 reads ssh_config's `IdentityAgent` instead, under
this record's rules.

**Why.** The ways DevHub's ssh authenticates were asked to sit at one layer
(Tailscale, a password, a key, another ssh-agent), and 1Password's SSH agent to
work should it be used.

**What was found.** There is no layer where a way in is picked per host, and
none was added: ssh negotiates the method with the server, and what each method
needs already had one place. **Tailscale SSH is not a client method**: the
host's tailscaled authenticates the tailnet identity and sends no challenge
DevHub answers. A per-host `method` would be a second home for facts already
held, and a choice ssh makes anyway. The one way in without a place was an agent
other than `SSH_AUTH_SOCK`: reached by `IdentityAgent`, it bypassed DevHub's
agent, so that host lost `[[ssh.keys]]` and the binding rules.

**What was decided, and stands** ([secrets.md](../secrets.md), "Which agent:
ssh_config's `IdentityAgent`").

- **For DevHub's own ssh only, and only on a connection bound to the host**, and
  only that session's login is signed.
- **An Agent's socket never reaches it.** 1Password would see DevHub, not the
  Agent, as the program asking, and an approval it remembers for DevHub would
  cover every Agent.
- **A socket that does not answer is said**, and the connection goes on.

**Threat.** The same holds for a program that gets in on DevHub's own socket: an
approval 1Password remembers for DevHub covers it. The login is only to that
socket's host.

## 10. What `[ssh] agent` is asked, narrowed (2026-12)

Record 9 passed every message but a signature on to that agent: adding or
removing keys, locking it. DevHub's own ssh needs none of them, so it is asked a
listing, the bind and that session's login's signature, and the rest is refused
and logged. `SSH_AUTH_SOCK`'s pass-through was left as it was.

## 11. Who connected is checked: a socket is its owner's processes' (2026-12)

Changes record 5 (another Agent's socket, and a program that logs into DevHub's
own socket's host).

**Why.** A process of Agent B could connect to Agent A's socket and ride A's
grant and the signatures remembered for A until quit; the question named A.
Record 5 had asked whether to stop remembering Agents' signatures altogether.
Remembering is kept, scoped to that Agent for real.

**What was weighed.**

- **A proof the process holds.** An environment variable is none: another
  process of the same user reads it. An inherited descriptor would be one, but
  stock ssh speaks only the agent protocol to a path in `SSH_AUTH_SOCK`, and an
  Agent's PTY is started by the tmux server, which passes no descriptor of
  DevHub's.
- **The peer's credentials** (taken). The kernel records the process that called
  `connect()`. The helper is a hidden word of the `devhub` command: the Go CLI
  is always built, for both platforms, and its `syscall` covers both calls. Not
  a C helper, which is built only where a compiler is found: here that would
  turn the check off. Not `ss` or `lsof`: not installed everywhere, and slower.

**What was decided** ([secrets.md](../secrets.md), "SSH", "And so is who
connected").

- **A connection's process must descend from the socket's owner.** An Agent's
  root is read from tmux, never from the host's `pid` file, which any process of
  the person's can rewrite.
- **Outside: refused whole. Unknown: never swallowed, and never let in as
  proven**, so an Agent's signatures there are asked each time and not
  remembered.
- **DevHub's own sockets are held to the same**, which closed record 6's widest
  gap. (What their root is, and what an unknown process gets there: records 12
  and 26.)

**What is not defended** is in the same document ("What this does not defend").
Linux's `SO_PEERPIDFD` would close the moment between connecting and the check;
not used, since macOS has no equal.

**Measured** on Linux against a scratch socket: about 25 ms a check.

## 12. Record 11's peer check, corrected for DevHub's own sockets (2026-12)

**Why.** Record 11 refused a process outside DevHub's tree whole on DevHub's own
socket too. But with `ForwardAgent`, a `ControlPersist` master that has gone to
the background, re-parented to init, opens a new connection for each forwarded
request: it used to get the person's own agent, and then got nothing. And an
Agent's root was looked up before the peer was read, so the time in which a pid
could be reused was a tmux call, not milliseconds; that lookup had no bound.

**What was decided.**

- **On DevHub's own socket such a process is foreign, not refused**: taken as a
  connection not bound to the host. An Agent's socket stays refused whole, since
  an Agent has its own for the person's agent.
- **The peer is read first**, then the root, each step bounded.
- **A background master of an Agent's own ssh** is no longer in its tree, so
  agent forwarding from it is refused, and said.

**Not defended, added:** a process started by an extension host, a language
server or a user command descended from DevHub and was let in on its own socket.
(Closed by record 26.)

## 13. A grant default written by an Agent is asked about before it applies (2026-12)

Closes what record 8 left open: an Agent that edited `settings.toml` to add a
grant or a reference of `[secrets] for_agents` had it at once. Now a settings
file changed by anything but DevHub's own write is asked about first. The rule
is for every setting, and [settings-reload.md](settings-reload.md), record 1,
has it with its reasons.

Still not defended: the file is read as it is at launch, so an Agent that can
end DevHub and have it started again gets what it wrote. Every use of a secret
is still approved by the person.

## 14. SSH's questions are asked in DevHub; `ssh` is a grant; the agent is ssh_config's (2026-12)

Changes records 2 ("SSH": a prompt nobody registered an answer for was refused,
a host key was never accepted in DevHub), 3 (no keys for an Agent without the
grant), 8 (the program grant covered SSH), 9 and 10 (`[ssh] agent`). What it
does not name stands: a key and its passphrase never leave DevHub, a password
handed to an Agent's process is approved every time, only the person answers,
every use and refusal is a line of the log.

**Why.** Nowhere in DevHub could the person type a password, a passphrase or
accept a new host: DevHub answered from what was registered beforehand or
refused, and the reason was in `secrets log` alone. An approval was a sheet over
the window, apart from every other permission prompt, that expired two minutes
after it was asked, seen or not, and that another question could close: all
shared one identity, and the asker of the closed one was told that the person
had chosen nothing. An Agent without the grant was shown no key and told
nothing. The person's own agent (1Password's) was reached by an Agent's ssh with
no question of DevHub's at all. And the agent for DevHub's own ssh was a setting
of DevHub's beside the one ssh already has.

How each of these works now is in [secrets.md](../secrets.md), "SSH" and "The
questions".

### The grant

`ssh` is a grant of its own, and `secrets_for_programs` is only what its name
says. Without it a signature is refused and the keys are **listed**, each under
a comment that says so: the agent protocol has no words for a refusal, but ssh
prints the key's comment when a signature fails. That ended record 3's
exception, the one capability hidden rather than said off.

### DevHub is the gate per Agent

Every request on an Agent's socket is DevHub's to decide, for a key the person's
own agent holds too. That agent asks after DevHub and sees only DevHub, so it is
a second gate and not the one that knows which Agent asks.

**Remembering is the person's choice at the question**, not a setting's:
`remember_until_quit` would remember without being asked, and says nothing of a
key the person's agent holds.

**Not defended: an ssh that does not come to DevHub's socket.** `IdentityAgent`
in `~/.ssh/config` overrides `SSH_AUTH_SOCK`, so for a host it names, that
agent's own prompt is the only gate on an Agent's ssh. DevHub could stand in
front only by putting its own `ssh` before the real one on the Agent's `PATH`.
Not built: `scp` and `sftp` call ssh by a compiled-in path, and a wrapper of the
person's own tools is a mechanism of its own.

### The agent for a host is ssh_config's

`[ssh] agent` is removed, with no alias. Which agent a host's keys come from is
described where the connection is. So `[[ssh.keys]]` and the person's agent both
work for a host that names an `IdentityAgent`, which record 9 could not do
without a setting of its own.

### One fact: the credential question

Every question about a credential is one pending fact held in main; each surface
draws it and none owns it. An Agent's is a card in its conversation, and not a
request of its CLI's, so no leader and no `agent answer` can answer it. An
escalation's own answer can only refuse: it is stored, and a leader may read it.

**There is no time limit.** A question ends when it is answered, its asker is
gone or its grant is taken away, and each is said as what it is, never as the
person's refusal.

**The answer is taken from DevHub's own window**, and a typed value goes to main
once and is kept nowhere.

### What can be answered

- **A password** is picked or typed; of several logins, none is taken silently.
- **A passphrase** opens the key in DevHub's agent, and the askpass still
  answers none.
- **A new host's key** is accepted once its fingerprint has been shown.
- **A changed host key is never accepted by a button.** The host was
  reinstalled, or something stands between, and only whoever runs the host can
  say which.
- **git over HTTPS** is refused: DevHub answers ssh only.

**The prompt's text is not DevHub's.** A server can send any
keyboard-interactive prompt, and an Agent can run `secrets askpass` with any
text. So a question is in DevHub's words, and the prompt is a quotation, cut
short and cleaned, marked as the other side's. For an Agent it says that the
program asking may be the Agent itself, which then reads what is typed.

### A Workspace's own ssh

**The opening the person started asks; a quiet one never does**, and a refusal
holds for the openings behind it until the person connects again: nobody is to
be asked by what they did not start, or asked again what they have just refused.

### Not in this

- **An Agent on an SSH host** runs its ssh there, where DevHub's askpass and
  agent do not reach. It would need both carried over the Workspace's
  connection, which is a mechanism of its own.
- **The phone** draws the card and cannot answer it.
- **The escalation** for an Agent on an Orchestrator's task. (Built by record
  16.)

### Open questions

- Should DevHub put its own `ssh` before the person's on an Agent's `PATH`, so
  that a host with `IdentityAgent` is gated too?
- Should an escalation be able to approve, not only refuse and link? It would
  need an answer road that is not stored and that only the person reaches.

## 15. Secrets are registered on a page, and a passphrase can be remembered (2026-12)

Changes record 7 (the clipboard command) and record 14 (a typed passphrase was
kept nowhere, and a key for DevHub's agent came from the settings alone). What
it does not name stands.

**Why.** A person who needed an API key was told to copy it and run a command
with a reference in it. There was no place that showed what DevHub had been
given, what each was for or how to take one back. And a passphrase typed when
ssh asked was asked for again after every quit, unless the person stored it
from a terminal and wrote an entry in the settings.

**What was decided.**

- **One page, シークレット in the Settings window**
  ([secrets.md](../secrets.md), "The Settings page"). A list is a page of
  Settings because it is a record of the person's own that is looked at rarely,
  as Trust is.
- **One way to it.** Whatever finds a value missing says so to one place, and no
  surface words it itself or names a command.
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
- **When each was last used is written down**, a reference and a time. An
  Agent's uses, who and what for, are the audit log's.
- **A passphrase can be remembered, by the same tick as a password**, under the
  key's identity, so a key that moves is the same key and a file that has become
  another key is not opened with the old one's. Which file it opens is a record
  of DevHub's own; the settings are the person's to write, and a tick at a
  question is not that.
- **It is DevHub's agent's alone.** Its namespace is refused wherever a
  reference is taken, so no list the person keeps can open it to an Agent. What
  it opens is used under record 14's rules.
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

- **The question is in the register every question to the person is in**, not in
  one of its own: two lists of what waits on the person were two places to
  forget one in. Where it is drawn, who may answer it and how long it stands are
  record 14's.
- **A refusal for want of a grant is built by one function** (`grantRefusal`,
  `model/grants.ts`), which has its words.
- **The escalation is built** ([orchestrator.md](../orchestrator.md), "A
  question about a secret"). Its answer takes no words, which record 14 did not
  say: it is stored and a leader may read it, and a field for it beside a
  question about a password invites the password.

## 17. Who runs `devhub --tell` is read from its process (2026-12)

Changes record 1, which knew a caller of the CLI by its environment, for a
caller on this machine. Uses record 11's check.

**Why.** `DEVHUB_ORIGIN` was all that said which Agent a `devhub --tell`
came from, and that it came from none. It is the caller's own word, so an
Agent could be taken for the person's terminal, for a program outside DevHub
or for another Agent, and have what that one may do. A terminal an Agent
opened (`term run`) said that it was no Agent's by itself.

**What was decided.**

- **The process that connected decides** ([secrets.md](../secrets.md), "Who
  asks"): one started in an Agent's PTY, or in a terminal an Agent opened, is
  that Agent's, whatever the environment says. A disagreement is a line of the
  log.
- **Only where it decides a right** (`callerDecides`), since the check costs two
  short `sh`s and a tmux listing (50 to 65 ms for the two on a busy Linux
  machine). Elsewhere the environment's word decides who is credited and the
  rules of an Agent's conduct, which guard against a mistake.
- **A caller that names no Agent and cannot be checked is refused**, with
  why: it may be one. One that names an Agent goes on as that Agent, which
  is the lesser right.
- **A question names what is known.** A caller was called 「エージェントでない
  ターミナル」 on its own word; one that cannot be checked is now said to be so.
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
2. **What is known of a key has three states** (`KeyState`): registered,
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

- **A verb that gives a permission or answers for the person needs proof that it
  is the person** ([secrets.md](../secrets.md), "What only you give"). Each says
  so where it is declared, and both the check and its refusal read that. The
  arguments of `devhub --agent <profile> -- …` are among them, since they reach
  the vendor's CLI.
- **Proof is the window, or a terminal of DevHub's on this machine that only the
  person has used.** Any other caller is refused, whatever it says it is.
- **A terminal stops being proof once anything else ran a command in it or typed
  into it** (`PaneOwners.usedByOthers`), since what runs there may be that
  caller's.
- **Taking away and refusing need no proof.** A grant turned off and a question
  refused give nothing. An Agent still does neither.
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

Changes the import of records 1 and 4: an entry already there had its password
replaced, and the notice after it said how many.

**What was wrong.** A replaced password is gone, and DevHub's may be the newer
one: changed on the site and typed into DevHub, with the browser never told. The
sheet did not say that a site's passwords would replace anything, and the count
afterwards did not say whose.

**What was decided.**

- **What differs is asked about, before the import**
  ([browser.md](../browser.md), "Importing cookies and passwords from Chrome or
  Edge"). One of DevHub's that cannot be read is not known to be the same, and
  is asked about too.
- **A replacement is a row of its own**, unchecked. A site can have a new login
  and one that differs; with one box for both, bringing in the new one would
  replace the other. The column's header does not check it: checking every site
  shown is no answer to whether each of these may go.
- **The key is asked for before the sheet when there is something to compare**,
  so what macOS will ask is said a step earlier, where the profile is chosen.
- **The record is written before the password.** One that cannot be written
  leaves the password as it was. The store puts the new password whole over the
  old, so there is no moment with neither.
- **Logins that cannot be read keep the passwords out, not the cookies.**
  Without them nothing says which password would double or replace one. It is
  said before the choice too, since the person may rather mend the file first.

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

- **One socket here for each host**, forwarded to that host alone. The machine
  of a request is the socket it came to; the request has no word for it, so
  there is nothing to compare and nothing to get wrong
  ([remote-ssh.md](../remote-ssh.md), "What it carries, and the `/devhub` skill
  on a host").
- **A host's caller is never read from a process.** The process that connects is
  the ssh that carries the request, and says nothing of who is behind it. Among
  a host's own Agents it is the host's word: whoever runs programs there as the
  person can be any of them. One that names no Agent is not known to be the
  person (record 19).
- **What a host asks past itself is asked of the person**, once or until DevHub
  quits. On its own machine its caller does what it always could. For a task's
  gates, order and people there is an answer for those tasks, so that a leader
  on a host is not asked about at every step; it never lets a gate run a command
  here. A verb is held until its card says that it only says something, so a new
  one is held until somebody decides.
- **In a pane it is the same.** A host's terminal is the person's on that host;
  in another machine's Workspace it is a program's.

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
(`<table> agent_access`) as they are now, plus or minus only what the person
gave or took on that Agent itself. The same store holds a terminal's grants
(`GrantStore`, `model/grantStore.ts`; `docs/decisions/layout.md`, "A terminal's
grants"), by the same rule. This replaces what record 8 and that record said of
the person's first check: that it holds the holder's whole list.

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

**What goes with a grant** goes the same way whoever took it, the person on the
Agent or a change of the settings ([browser.md](../browser.md), "What an Agent
may do").

**Whose word each grant is, is shown, and can be put back to the settings**
([browser.md](../browser.md), "What an Agent may do"). Putting back can give
what was taken here, so it is held to the person as giving is (record 19).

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

- **What is not such a login** is refused where nobody is asked, and on an
  Agent's socket asked each time and never remembered. Refusing it there would
  end what works today: an ssh older than OpenSSH 8.9, a client that does not
  bind, git's and `ssh-keygen`'s signatures.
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

**The list** is `main/terminal/ownSsh.ts`'s. Whoever starts an ssh of DevHub's
names its host and says its pid and its end. A place that starts one without
naming its host gets no secret: it fails closed.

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
