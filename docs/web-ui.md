# DevHub from a phone: the web page

DevHub can serve a small web page of its own, so that the Agents and the
Orchestrator's questions can be seen and answered from a phone while away
from the desk, over Tailscale. It is
**off by default** and reaches only what `devhub --tell` already does for
Agents; it is not a copy of the window.

## What it does

Two tabs, each with a count of what waits on the person.

**Agents**

- lists the Agents, the ones that need the person first (waiting, asking,
  failed), then those at work, then the idle ones — each with its status,
  for how long, its Workspace, what it is doing, open questions and new
  entries;
- opens one: its status (and an interrupt, confirmed by a second tap, while
  it works), what it asks — a question's options as choices to tap, with a
  field for an answer of one's own where the question allows it — and its
  latest entries, by kind;
- sends a message to it from a field kept at the bottom of the screen.

A permission prompt is shown, not answered: it is answered in DevHub, as
from `devhub --tell`.

**Orchestrator**

- the questions to the person (open escalations), oldest first: the task
  each is about, its Markdown (drawn as text — headings, lists, code,
  tables, links — never as HTML, and folded when long), its pictures (the
  `## 添付` section, served from the escalation's own folder only), its
  links, the recommendation and whether it can be undone, and the choices
  the window offers — 「はい (推奨どおり)」 first when "yes" has no option —
  with a field for an answer of one's own or a note added to a choice;
- the answer goes through the window's own door
  (`OrchestratorService.answer`): whoever is signed in is the person, so a
  review is answered here as in the window;
- then the tasks by lane (回答待ち, 処理中, 待機), each opened with its
  links, its agents (an open one opens in the Agents view) and its open
  questions. A done task, like a closed question, leaves DevHub's store, so
  neither is shown.

The plan graph, the forks, the mode and the terminal stay in the window.

When something fails the page says so and keeps what it had: a poll that
fails keeps what was shown, with a banner giving the reason and the time of
the last update; an answer or a message that is not sent says why next to
it, and what was chosen or written is kept to try again.

Not in it: terminals, editors, Workspaces, settings, starting or stopping
Agents. Each Agents route builds one fixed `TellCommand` (`agents`,
`agent-read`, `agent-requests`, `agent-send`, `agent-interrupt`,
`agent-answer`); the Orchestrator routes read the board and answer an open
question, nothing else. No request names a verb, so nothing else of DevHub
is reachable through it.

## Turning it on

In `settings.toml` (there are no fields for it in Settings yet):

```toml
[web]
enabled = true
host = "127.0.0.1"   # the default
port = 8787          # the default
url = "https://<machine>.<tailnet>.ts.net"   # what the phone opens; see below
```

Restart DevHub.

## Signing in a phone

1. In DevHub, open **Settings → General → Phone** and choose **Show QR code**.
2. Scan it with the phone's camera and open the link.

The code works **once, for 5 minutes**; while it is shown, a new one takes
its place when it runs out. It is made only in DevHub's own window: nothing
the page or the network can send makes one. It travels in the address's
fragment (`#signin=…`), which a browser does not send in a request, and the
page removes it from the address bar and the history as it signs in.

The phone then stays signed in for **7 days**, also across DevHub restarts.
Within the last day the page says when the sign-in ends and how to renew it
— read a new QR code the same way; nothing extends a sign-in by itself.
**Sign out** at the bottom of the page ends that phone's sign-in; **Sign out
every phone** in Settings ends them all.

`url` is the address the QR code opens: with `tailscale serve`, the
`https://<machine>.<tailnet>.ts.net` address. Without it the code opens
`http://<host>:<port>`, which Settings warns about when that is the loopback
(only this machine can open it) or `0.0.0.0`.

## Reaching it over Tailscale

Two ways, in the order to prefer:

1. **`tailscale serve`** (recommended). Keep `host = "127.0.0.1"` and run
   `tailscale serve --bg 8787` on the machine. The phone opens the
   `https://<machine>.<tailnet>.ts.net` address; Tailscale terminates TLS and
   only devices of the tailnet can connect. Do not use `tailscale funnel`: it
   puts the page on the public internet.
2. **Listen on the Tailscale address.** Set `host` to the machine's `100.x`
   address (`tailscale ip -4`). The page is then plain HTTP, though inside
   Tailscale's own encrypted tunnel, and the session cookie has no `Secure`.

`host = "0.0.0.0"` is accepted and is the person's own risk: it listens on
every network the machine is on.

## Authentication and exposure

- Every request but the page's own files and `/api/signin` needs a session:
  256 random bits in an HttpOnly, `SameSite=Strict` cookie (`Secure` behind
  `tailscale serve`). DevHub keeps the sessions in its user-data directory,
  in `web-sessions.json` (mode 0600), each by the SHA-256 of its secret —
  the file signs nobody in — and compares them in constant time. A sign-in
  code is 192 random bits, kept only in memory, good once for 5 minutes.
- The `Host` header must be `localhost`, an address, or a `*.ts.net` name:
  a web page elsewhere cannot reach the server by pointing its own name at it
  (DNS rebinding).
- A POST must be `application/json` and, when it carries an `Origin`, from
  the same host: no cross-site form or script can send a message.
- Responses carry a strict content-security-policy (the page loads nothing
  but its own two files), `no-store`, and no referrer.
- Bodies are limited to 64 KB, messages to 20 000 characters.
- Whoever holds a signed-in phone can talk to the Agents — and an Agent can
  run commands — and answer the Orchestrator's questions: sign a lost phone
  out from Settings.
- The `web-token` file of earlier versions is no longer read; delete it.

## Where it lives

`apps/desktop/src/main/web/`: `webServer.ts` (routes, authentication),
`webSessions.ts` (sign-in codes and sessions), `webSignIn.ts` (Settings →
Phone's QR code, `ipc/web.ts`), `webPage.ts` (the three static files). The
Settings group is `settings/PhoneGroup.tsx`. It is started from
`main/shell/bootstrapShell.ts` when `[web] enabled`; the Orchestrator side
is `AppController.webOrchestrator`. The config is `model/config.ts`
(`WebConfig`); the wire carries it so that saving Settings keeps it.

## Not done yet

- Settings fields for `[web]` (Settings → Phone shows the QR code and the
  phones signed in; the values are edited in the file).
- Pushed updates (the page polls every four seconds).
- Seeing or typing into a terminal.
