# Machines over ssh: decision records

Why `docs/remote-ssh.md` is as it is. Append-only, the oldest first: a record
is never edited to match a later change; a later decision is a new record that
names the one it changes. The specification says only what is.

## 1. After a wake, a connection that does not answer is dropped, whatever it carries (2026-12)

This changes a rule that was written beside the code and in no record (below,
"Why"), and record 14 of [`secrets.md`](secrets.md) in one point: an opening
after a lost connection never asks the person anything, whoever waits on it.

### What was decided

- **Each connected machine is asked once.** After a wake, one command with
  nothing to do (`exit 0`) goes over the connection that slept. Everything
  else for that machine waits on the answer, as on any opening. Whatever
  comes back is an answer, the host's sshd refusing a session among them.
- **One that does not answer within 15 s is dropped and connected again,
  whatever its connection carries**: terminals, the hub, an Agent's journal,
  a sign-in's forwarded port.
- **No answer counts only when one could have come.** The 15 s run only while
  the system says there is a network, and a question the network went from is
  asked again. The connection is not dropped for want of a network.
- **What was in flight is never sent again by DevHub.** It fails as the
  connection lost, and a message in a conversation is held as one that "may
  have arrived", where the person decides.
- **A connection opened again asks the person nothing.** Commands and polls
  wait on such an opening within a second of it, and none of them is the
  person. One that needs a password, a passphrase or a new host key's
  confirmation stops there, says so, and is opened when they press
  「接続する」 (`retry_workspace`).

### Why

The rule used to be that a connection with anything on it is left alone after
a wake: "killing a master with an attached pty under it would take a person's
terminal down to save a connection, the wrong trade every time". It rested on
two things that are not so:

- **"A busy connection is one that works."** With the hub, every machine's
  connection always carries at least one session, so it always counted as
  busy, and nothing was ever dropped. And what a sleep breaks is exactly a
  connection with sessions on it: the TCP connection under them is gone, and
  the local end does not know.
- **"Dropping it takes the terminal down."** The terminal's program and the
  Agent run in the machine's tmux, or in a process of their own there. Only
  DevHub's view of them is on the connection, and it is attached again to the
  same program. On a dead connection that view was lost in any case, up to
  45 s later, when ssh gave up by itself.

So the choice is not between a terminal and a connection. It is between a
stopped picture that takes keys for up to 45 s, and one attached again a few
seconds after the network is back.

#### Why 15 s

The limit must not be shorter than what a connection that did survive needs to
be heard from. After a wake the network is joined, addressed and routed for
some seconds more even once the system says it is there, and TCP sends again
what was lost on a timer that doubles: about 0.2, 0.6, 1.4, 3, 6 and 13 s after
the question. A path that is back after 7 s is first used at 13 s. At 10 s a
connection about to answer would be dropped; at 15 s it is heard. Longer buys
the next retransmission only at 27 s, and leaves a dead connection standing
that long.

### What it costs

- **An operation in flight on a very slow link may be lost.** A link that takes
  more than 15 s to answer an empty command is treated as dead, and what was
  on it (a file being saved, a message being sent, a git command) ends without
  DevHub knowing whether it arrived. It is said so, and not repeated.
- **A connection that would have come back can still be dropped**, when the
  network is reported as up long before traffic passes (a captive portal, a
  VPN that connects late).
- **A sign-in's forwarded port goes with the connection.** The sign-in is
  begun again.

### Considered

- **Dropping every connection at once after a wake.** Faster by one question,
  and it loses what is in flight on every machine whose connection survived,
  which after a short sleep is most of them.
- **Waiting for ssh's own keepalive** (15 s, three times). It is the same
  question asked three times, during which the machine's panes take input that
  goes nowhere.
- **A watch on every command, wake or not** ("no answer in n seconds: drop").
  A long command is not a dead connection, and outside a wake the keepalive
  is the right judge.

## 2. A machine that does not answer is said where it is drawn, and its terminals take no keys (2026-12)

### What was decided

- **One fact, read everywhere.** Whether a machine answers is its runtime's
  to say, and its Workspaces carry it. Rows, panes and terminals read it
  there; none of them judges by its own stream or its own failed request.
- **It is said on what is out of date**: a line over the pane and words in
  the row, with what DevHub is doing and the time of the picture. A notice in
  the corner does not say which of the things on screen have stopped.
- **A terminal refuses what is typed** while its machine does not answer, and
  what was held for a view that was coming is let go of. It says so in the
  pane, and that what was typed just before may not have arrived.
- **A terminal that lost its stream is attached again by itself**, as one that
  lost its pty host is.
- **The last status of an Agent stays main's.** Pages show it as not known.
  What main decides by it (whether a Workspace is finished and may be closed)
  goes by the last one known.

### Why

A key typed at a dead connection used to be taken without a word. It sat in
the connection's buffer and was then either lost or, if the link came back,
typed all at once into whatever the program was showing by then. For a shell or
an editor that is worse than losing it: a "y", or a line meant for one prompt,
answers another.

### Considered

- **Holding the keys and giving them to the terminal when it is back**, as
  is done for the moment an attach takes. That moment is a fraction of a
  second and the screen is the one typed at. After a silence of seconds or
  minutes it is not.
- **Dimming the pane.** It says that something is off and not what, and it
  makes the last output, often what the person is reading, harder to read.
- **Clearing the pane to a waiting state.** The last picture is still true of
  its time, and is said to be of that time.
- **Refusing the composer as well.** What is written there goes nowhere until
  it is sent, and a send that fails says so with the text kept.
