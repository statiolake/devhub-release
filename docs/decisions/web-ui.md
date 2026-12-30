# The page for a phone: decision records

The page as it stands is `docs/web-ui.md`; these are the decisions behind it.

## 1. It listens on the loopback and Tailscale only (2026-12)

### What was decided

With no `[web] host`, the page is served on the loopback and on the machine's
Tailscale addresses, and on no other network the machine is on
([web-ui.md](../web-ui.md), "What it listens on").

### Why

- **Whoever signs in can run commands**, through the Agents. The networks a
  laptop joins (an office's, a café's) hold machines that are nobody's
  business to answer; the tailnet holds only the person's.
- **Bound, not filtered.** Listening on every address and refusing by the
  peer's would leave the port open on every network, one mistake from
  answering. An address not listened on answers nothing.
- **By address range, not interface name or `tailscale status`.** The names
  differ by system and say nothing on a Mac; the CLI may not be on `PATH`, or
  be another variant's. The ranges are fixed by Tailscale. The cost: a
  carrier's own NAT address in `100.64.0.0/10` on the machine itself is taken
  for Tailscale's. `host` is the way out.
- **Read again every few seconds.** Tailscale is often started after DevHub,
  and Node has no event for an address that came or went. The same round
  tries again an address that could not be listened on, so there is one path
  for "not yet there", "in use" and "changed".
- **`host` stays, with no default.** It is the one place an address is
  named. A default of `"127.0.0.1"` would be a second meaning for the same
  value ("chosen" and "not chosen"), and a second key for "also Tailscale"
  would be a second place for one fact.
- **A page no phone can open says so** where the QR code is, with the reason
  and what to do.

## 2. `[web] host` names a loopback or a Tailscale address, and nothing wider (2026-12)

### What was decided

Any other address and every name is refused at that key, and while the refused
value stands the page listens on the loopback alone ([web-ui.md](../web-ui.md),
"What it listens on").

### Why

- **No setting opens a command line to a network.** Record 1's first reason
  holds whoever wrote the line: a warning beside a page every machine at the
  café can reach leaves it reachable. What the page is for, reaching the
  Agents from the person's own phone, never needs more than the tailnet.
- **An address, not a name.** What a name stands for is decided elsewhere (a
  DNS server, a hosts file) and may change after it was checked. `localhost`
  is refused with the rest: `127.0.0.1` says the same.
- **Refused means less, not the default.** An entry of `settings.toml` that is
  left out reads as its default, and here that is the loopback _and_ Tailscale:
  more than a file that named one address may have meant. It reads as every
  permission that cannot be read ([layout.md](layout.md), record 2).
- **The ranges are written once** (`model/webHost.ts`), for what `host` takes
  and for what the page listens on without it.

## 3. The page and its files are kept by the browser; nothing else is (2026-12)

### What was decided

The page and what it loads are sent compressed and may be kept: a file the build
named by its content for good, the page itself asked about on each open. What
`/api/` answers is neither kept nor compressed, as is the event stream
([web-ui.md](../web-ui.md), "Authentication and exposure"). (Overturned by
record 10 for the answers to the page's calls.)

### Why

- **The page was fetched whole every day.** Some 1.6 MB of scripts for a
  phone on a mobile network, because a day was how long a browser might keep
  them and nothing let it ask whether they had changed.
- **The line is who the bytes are for.** The page and its files are the same
  for whoever asks, signed in or not, and hold nothing of the person's: a
  browser that kept them gives nobody anything. Everything that is the
  person's comes from `/api/`, behind the session.
- **No compression where a secret and another's words meet.** The length of a
  compressed answer tells whether two parts of it are alike, so an answer
  that holds a secret beside text someone else chose can be made to tell it.
  The API's answers hold both (an Agent's transcript is full of others'
  words).
- **gzip alone.** Browsers ask for the better encodings only over HTTPS, and
  the page is as often served over plain HTTP inside the tailnet's own
  encryption. What the page loads, the font of its marks with it, is 1.8 MB,
  0.59 MB in gzip and 0.50 MB in brotli: a second copy of every file for a
  sixth less, once per build.
- **A page the browser kept whole begins again.** Without `no-store` a
  browser may bring back the page as it was left (its back/forward cache),
  with what it showed then. Shown again that way, it reloads, and so asks
  whether the sign-in still stands before it draws anything of DevHub's.

## 4. The page says when it is behind, and a call is asked about by its id (2026-12)

### What was decided

The page and DevHub are never silent for longer than the other knows, and a call
that got no answer is asked about by its id, never sent a second time blindly
([web-ui.md](../web-ui.md), "When the phone is out of touch").

### Why

- **The browser does not know.** A stream being read hears nothing of a network
  that went away under it, and a comment line keeping the connection warm is
  never shown to the page: a phone showed an Agent's state of an hour ago as
  if it were now. So the heartbeat is a message, and the page does the
  reopening itself.
- **The answer comes on the stream.** A request that is answered shows that
  DevHub is there, not that the stream is. And what was on its way before the
  phone slept may still come out of it afterwards; naming the question tells
  the two apart.
- **An id, not a second try.** Without one, a request that got no answer
  leaves two bad ways on: do nothing, and the person presses again and does
  it twice; or send it again, and do it twice without them. With one, asking
  is free of effect, and there is one rule for every call instead of one for
  each that is safe to repeat.
- **Half a minute, then the person.** "Stop" means the turn on screen when it
  was pressed. Sent when the train leaves the tunnel, it could stop another.
- **A few calls at a time.** A browser opens six connections to one address
  over plain HTTP, and queues the rest where the page cannot see them: five
  slow calls were enough for the question about the stream to wait behind
  them, and a stream that was whole to be given up. So the page keeps its
  calls to four, and a slow one gives its place back every few seconds.
- **The state is in the bar, the reason in a notice.** What is out of date is
  the pane, so its own bar says it, where the pane's name is read; a notice
  alone can be over another pane's words. A pane greyed out was not taken: an
  Agent's answer is as good to read a minute later, and most silences are
  over before they matter.
- **A page of the DevHub before is loaded again.** Its numbers for what has
  changed begin again with each run, so an older page cannot tell the new
  run's news from old. Loading it again is what sets that right; the page
  only makes sure that it costs the person nothing.

## 5. A conversation is sent to a phone once, its end first (2026-12)

### What was decided

A page that comes back on another stream is given the events it lacks; a
conversation that is opened comes with its end first and the rest behind it; and
a draft typed while out of touch never replaces a newer one of the desktop's
([web-ui.md](../web-ui.md), "When the phone is out of touch").

### Why

- **It was sent whole each time.** With 1,100 entries of a real session's size
  that was 4.2 MB for each unlocking of the phone after a break, whether
  anything had happened or not; and nothing was drawn before the last byte.
- **The events, not the difference between two states.** Every conversation
  is numbered events already, and the pane folds them already. Measured on a
  long session, the events of 1, 10 and 30 minutes were 16, 36 and 62 KB
  (median, without the words of an answer as they stream), and the entries
  they changed 10, 19 and 31 KB: too little less to keep, for every entry,
  when it last changed. A phone that was away for longer than the 1 MB lasts
  has more to read anew than to catch up on.
- **A name for the following, beside the number.** An Agent started again, or
  an engine, numbers its events from the start: the number alone could fit
  another conversation. The engine says whether it still sends the one it was
  asked for, and a following that cannot be gone on with has another name.
- **Taken back and compacted are events.** Both change what is in the
  conversation, in the order of everything else, so a page goes on across
  them like across any other.
- **The end stands still until the rest is there.** An event may change an
  entry that is not there yet, a call's answer for one. Drawn on the end
  alone it would be lost, and the end says that it is being read, so it is
  not taken for current. The other way, two states of one conversation put
  together on the page, was not worth the seconds.
- **The page draws what it had until all of the new is there.** Going back to
  the end only would take away what is being read.
- **The same drawing as the desktop's.** The rest is entries before the first
  ones, cut in the same chunks and filled by the same turns
  (`docs/decisions/long-conversations.md`).
- **A draft has one place.** Merging two would write a text nobody wrote, and
  asking which to keep, on a phone just back in touch, is a question about
  something the person may have settled on the desktop already. Nothing is
  lost: each is where it was typed.

## 6. A switch turns the page on, beside what it opens, and at once (2026-12)

### What was decided

1. **Settings → Phone has the switch**, off by default. The other keys of
   `[web]` stay in the file: none is needed to begin.

2. **What it opens stands beside it before it is turned on**, a `host` that was
   refused too, because it changes what the switch would open.

3. **The page follows the settings while DevHub runs**
   ([web-ui.md](../web-ui.md), "Turning it on"). A server for another address is
   another one, closed whole before the next one listens.

4. **Turning it off signs nobody out.** It is a door closed, not a phone lost;
   signing every phone out is a button of its own beside it.

### Why

- The group told the person to write a line in the file and to restart DevHub,
  for the one setting everybody who wants the page changes.
- A restart for it would have been said beside the switch, but every Agent and
  terminal is inside DevHub; and the page is loaded again over a new server
  as over a DevHub started again (record 4), so the phone needed nothing new.

## 7. The page asks on several connections at once (2026-12)

This changes how soon a doubt (record 4) is settled, not by what.

### What was decided

The question a doubt asks is asked on as many connections as a browser opens,
and the first answer is the answer, for the stream as well
([web-ui.md](../web-ui.md), "When the phone is out of touch").

### Why

- **One question met one dead connection at a time.** A browser keeps the
  connections it used, and after a phone slept or changed networks asks the
  next thing on one of them, where nothing ever answers. Each cost the whole
  limit of 5 seconds: the page was current 5 to 18 seconds after unlocking,
  11 as a rule, with a network that was there all along. Now it is 0.3
  seconds, and 1.3 on a line of 1.6 Mbit/s.
- **As many as the browser opens.** With fewer, all of them can be from
  before. What is given up is closed, so what the page asks next goes on none
  of those either.
- **The limit grows because it is short.** A second finds a dead connection
  soon and would never let a very slow network answer.
- **The first answer settles the stream too.** Waiting for the word on the
  stream as long as for an answer was a second limit after the first, though
  by then DevHub is known to be there and to have said it.
- **It costs a healthy page little**: a few kilobytes at most for each
  unlocking, for six small requests in place of one.
- **Not over HTTP/2**, where all six share the one connection: a page has no
  way to have a browser open a second. There the browser's own check of its
  connection is what ends the wait.

## 8. The stream says how each state stands, and only what the page lacks (2026-12)

### What was decided

What a phone's panes are drawn from is heard, never read: seven calls that read
what a push also said are gone. Each state is said with a hash of what it says,
and the page is told only those it lacks ([web-ui.md](../web-ui.md), "When the
phone is out of touch").

### Why

- **A read beside a push is two orders for one thing.** The answer to the call
  and the push came by different ways, so a page could draw an older value
  over a newer one, and each reader guarded against it by a number of its
  own. On one stream, in the order main says them, there is nothing to guard.
- **A reading of its own had to be asked again of its own.** One that failed
  while the page was connecting needed its own words and its own button in the
  pane that waited. A stream that fails is opened again by what opens
  streams.
- **A version of the content, not a counter.** A counter needs somebody to
  move it, starts over with DevHub, and moves when a state is told again
  unchanged. A hash is right in each of these without anyone keeping count,
  also when a change was never told: the next stream compares what is with
  what the page has.
- **It costs what changed.** Measured in Chrome over DevHub's web server, with
  made-up states of 24 Workspaces, 72 Agents and 60 tasks, 52 KB together:
  back in touch over a new stream with nothing changed takes 3 KB, where it
  took 55; with a branch changed 9 KB, with an Agent 29, with all of it as
  much as before. A page loaded again takes 55 KB and no call, where it took
  111 and eight. With one Workspace: 3 KB where it took 9, and 8 where it
  took 17.
- **A state holds nothing that moves by itself.** It is told whole, so one count
  that ticks in it tells all of it again. When GitHub was last asked and what is
  left of its limits were in the board, 19 KB of those 52, and each poll of its
  items told all of it. How GitHub stands is a state of its own, 0.7 KB. So is
  each Agent's prompt cache, which was in the snapshot
  ([web-ui.md](../web-ui.md)). With the same made-up states, and a prompt cache
  for every one of their Agents (10 KB more in the snapshot), back in touch
  after an Agent changed and GitHub was polled takes 30 KB, where it took 58;
  after a poll alone 4, where it took 23. What an Agent is doing, which its row
  says, is in the snapshot still: each tool it runs tells all of that again.
- **Asked anew, not kept.** The server kept the last push of each and sent it
  first. What nobody had pushed since DevHub started was not there, which is
  why the page read it as well.
- **On the address.** Nine versions are 152 characters, and a version tells
  nothing of what it is of.

## 9. A page and DevHub talk only when they are of one build (2026-12)

### What was decided

The page says which build it is of with everything it asks, and a DevHub of
another build answers that alone ([web-ui.md](../web-ui.md), "When DevHub is
another build").

### Why

- **Names were compared one at a time, where each was used.** A page left open
  while DevHub was replaced was refused one call, had another fail as if
  DevHub were broken, and never heard a state that had a new name, which
  nothing anywhere could notice. What is wrong is one fact about the page, so
  it is asked once.
- **A digest, not a version.** A number kept by hand is right only when
  someone remembers it, and DevHub's own version is the same for every build
  made between two releases. The page names each of its files by content, so
  the digest of the page alone tells whether any of it changed.
- **Not when DevHub was only started again.** That page is of the same build
  and may go on asking; that it holds what an earlier run said is the
  stream's to find out (record 4).
- **On the address of all of it**, not in the stream's opening alone: a call
  can be the first thing a page asks after DevHub was replaced, and it would
  have been run.
- **A status of its own.** A 401 would send an older page to its sign-in and
  drop what is on screen, and a 409 means its stream is gone, after which it
  asks again. Any other it shows with DevHub's sentence.
- **Loaded again once, by how it was loaded.** The browser tells a page
  whether it was loaded again. That needs nothing kept, and a page that was
  once answered as DevHub's own may do it again when DevHub is next replaced.

## 10. What a call answers is compressed (2026-12)

This takes the place of what record 3 says of compressing: that nothing
`/api/` answers is. That none of it is kept by the browser stands.

### What was decided

The answer to a call is compressed as it is sent, at a cheap level (4), brotli
where the browser takes it. A sign-in, a sign-out, the session's own state, a
refusal and the event stream are not ([web-ui.md](../web-ui.md), "Authentication
and exposure").

### Why

- **A long conversation took half a minute.** Of one of 1,100 entries 5.2 MB
  went to the phone, and on a line of 1.6 Mbit/s all of it was there after 30
  seconds, its end after 3. With gzip it is 1.9 MB, 12 seconds and 1.8; with
  brotli 1.1 MB, 7 seconds and 1.7.
- **Cheap levels, as it is sent.** Those 5 MB are compressed in a tenth of a
  second, off the thread everything else runs on. The next levels save some
  hundredths for twice the work.
- **What record 3 was careful of.** To read a secret from a compressed length,
  someone must see the lengths, have words of theirs in the same answer as the
  secret, and have it sent again and again with other words, a guess at a time.
  - DevHub's own secrets are in no such answer: the session is in headers,
    which are not compressed, and what answers a sign-in or tells of the session does
    not go this way.
  - Nobody else can have the phone ask. A call is a POST of JSON, from the
    page's own origin, with a secret no other page has. So
    nobody can try a thousand guesses, however they choose their words.
  - What an Agent's conversation holds is the person's, and it can hold a
    secret a command printed beside a text someone else wrote. A guess there
    is a new text the Agent has to read, and shows in one length, among
    everything else that changed in the conversation by then, once the person
    opens it again. And the lengths are seen only by who is on the way, where
    the tailnet's encryption, and TLS with https, leave nothing but the sizes
    of packets. That is what is left, and it is little beside half a minute.
- **Not the event stream.** Each event would be compressed with those before
  it, in the same moment as an Agent reads what someone wrote: guesses in
  quick succession, each with its own length. Its events are small, too, and
  the page is sent each once.
- **gzip alone for the page's files, still.** They are kept compressed, once
  per build, and a second copy of each is the cost record 3 weighed.

## 11. What comes before the end of a conversation is read in parts (2026-12)

### What was decided

The entries before the end that is sent first (record 5) come in parts of about
256 KB, two at a time, which the page keeps over a break and which belong to no
stream ([web-ui.md](../web-ui.md), "When the phone is out of touch").

### Why

- **All or nothing was nothing on a line that breaks.** The rest of a real
  conversation of 680 entries takes 5 seconds at 1.6 Mbit/s, compressed. With
  every connection cut each 4 seconds it was never there: a minute later the
  page had been sent 9 MB of it, from the beginning each time. In parts it is
  there after 8 seconds, and after 12 to 17 with a cut each 2.5 seconds.
- **Of no stream.** Held for the stream that attached, they would go with it,
  and the page would have to begin again just when it needs them. They are as
  of one event, and events are what follows: it does not matter when, or on
  which stream, each arrives.
- **An id for each cut, not the event it is as of.** Two pages can attach at
  the same event and open at different places, and their ends begin at
  different entries.
- **This size.** A part is on its way for less than half a second on that
  line. With brotli, which looks back over megabytes, parts cost a fifth more
  than the whole (1,160 KB for 960, a second at 1.6 Mbit/s); with gzip nothing.
  Parts of 1 MB would still cost an eighth, and up to four times as much at
  every break. (The 1.1 MB record 10 gives for brotli are of a conversation
  made longer by repeating one, which brotli finds; of a real one of 3.3 MB
  gzip makes 1,210 KB and brotli, in parts, 1,160.)
- **Two at a time.** Each part asked for only after the one before would leave
  the line idle for a round trip each time. More than two would hold up what
  the person asks meanwhile: the page has four calls on their way at most.
- **Said by the page, not by the call.** A read that DevHub leaves unanswered
  three times in a row is said to be DevHub's silence. One that is lost with
  the line each time is not that: those are counted anew on each stream, and
  what keeps breaking is said once, of the conversation it holds up.

## 12. A sign-in is two secrets, one of them the page's own (2026-12)

### What was decided

A phone signed in holds a cookie and a secret its page keeps, and every
request needs both, the stream's too
([web-ui.md](../web-ui.md), "Authentication and exposure"). A sign-in from
before the page kept one is none: the phone signs in once more, and the page
says why.

### Why

- **A cookie knows no port.** A browser sends it to every server at the
  address (RFC 6265, section 8.5), and a machine DevHub runs on has others: a
  development server, a container's port, one an Agent started. Any of them
  that the phone opened would hold the whole sign-in. What a page keeps is its
  origin's, and a port is part of an origin.
- **Both, not the page's alone.** The cookie is `HttpOnly`: a fault in the page
  that let a script of someone's read what it keeps would still not carry the
  sign-in away.
- **In a header, so the stream is read with `fetch`.** A browser's
  `EventSource` sends no header of the page's, and a secret on the address, or
  a ticket in its place, is what logs and histories keep. What `EventSource`
  does beside reading, opening the stream again, the page did itself already
  (record 4).
- **What it does not keep out.** Over plain HTTP, whoever answers on the page's
  port is the page. A server that takes the port while DevHub does not listen on
  it (DevHub closed, the page turned off), a container's or a forwarded port
  among them, is sent the cookie and can read what the page kept, if the phone
  opens it then. Over https a browser takes only who has the name's certificate.
