# A long conversation: decision records

Why a conversation of any length opens on its end at once, with all of it in
the document. Append-only, the oldest first: a record is never edited to match
a later change; a later decision is a new record that names the one it
changes. How the transcript is drawn is in `entryChunks.tsx` and
`chunkFilling.ts` (`apps/desktop/src/shell/conversation/`).

## 1. The end first, the rest behind it (2026-12)

### What was decided

The whole transcript stays in the document (`docs/decisions/processes.md`,
record 3). What changes is when its entries are put there:

1. **Every chunk stands from the first frame**, keeping its room; its entries
   come later (`data-unfilled` until then). A chunk never laid out is taken to
   be as tall as the ones the view opened on, entry for entry.
2. **First what the view opens on**: the last two chunks, and with a kept
   place its chunk and the two beside it. Then what the view comes near, as
   soon as it does. Then the rest from the end up, one chunk a frame for the
   whole document, each in a task of its own.
3. **An answer is put in formatted.** A chunk's Markdown trees are asked for
   ahead and it is filled once they are made. What the view opens on waits
   `--wait-after` for them at most, and is then drawn as its source.
4. **Hidden, a conversation fills nothing**, and nothing before it is first
   shown.
5. **What needs an entry that is not there has it put there**: a jump, its
   chunk; a copy whose selection runs across an unfilled chunk, all of them.
   Find says it is still counting (`…`) until the last chunk is filled.

### Why

- **Opening cost the length.** Every entry was mounted in one task, as its
  source, and every answer's tree was then asked for at once, so the end was
  readable last. Measured in Chromium with the real surface and the render
  workers, the page warm, both builds back to back (4 CPUs with other work on
  them, load average 18–19; the milliseconds are for comparing the two, not
  for quoting):

  | Entries | First painted, before → after | End formatted, before → after | Longest task, before → after |
  | ------- | ----------------------------- | ----------------------------- | ---------------------------- |
  | 80      | 185–202 → 298–398 ms          | 202–274 → 298–398 ms          | 112–122 → 173–267 ms         |
  | 1,100   | 904–1,244 → 305–333 ms        | 1,032–1,368 → 305–333 ms      | 552–749 → 188–220 ms         |
  | 4,500   | 1,140–2,173 → 363–449 ms      | 1,808–2,619 → 363–449 ms      | 1,115–1,297 → 200–260 ms     |

  The time to the end no longer grows with the length. A short conversation
  is 0.1–0.2 s later than it was, because it waits to be drawn formatted.
  All of a 4,500-entry conversation is in the document after 4–5 s.

- **Formatted, because a source has another height.** An answer drawn as its
  source and formatted in place changed height under the person's eyes:
  36–42 px for an answer straddling the top of the view, which the browser's
  scroll anchoring cannot take up, as the anchor is the answer itself. Drawn
  once, nothing on view moved in any painted frame, at the end, scrolled up
  by up to 60,000 px, with the scroll bar dragged, or with an answer
  streaming meanwhile.
- **A tree goes before a colouring in the render workers.** Code is read as
  well before its colours are there; colourings asked for by the first
  chunks held up the trees of the next.
- **By the chunk's name, not by a count from the end.** A conversation grows
  while it fills, and a count from the end would then name other chunks.

### Not done

- **Drawing only what is on view** (virtualizing): the reasons of `docs/decisions/processes.md`, record 3, stand.
- **Filling everything when find opens.** At 4,500 entries that holds the
  thread for about 1.4 s. The search starts from the end anyway, as the
  filling does, so its first match is there at once and the count is exact a
  few seconds later.

### What it leaves

- A subagent's own list is still drawn whole when it is opened.
- The scroll's length is an estimate until each chunk has been on view: with
  the measured transcripts within 2% of what it came to.

## 2. A jump waits for its answers, and a chunk is not held on as it is filled (2026-12)

Adds to record 1, points 3 and 5.

### What was decided

1. **What is jumped to is put in formatted too**: its chunk's trees are waited
   for, `--wait-after` at most, and the view goes there then. The last jump
   asked for is the one made.
2. **The scroll is not held on a chunk in the layout that fills it**
   (`data-filled-now`), as it is not while the chunk is unfilled.
3. **An unfilled chunk is named by the first entry that will be drawn in it**,
   not by the entry it starts with: a completed turn's end draws nothing, and
   a place kept in a chunk named by one could not be put back.

### Why

- Drawn at once, a jump's chunk was its answers' sources, and one straddling
  the top of the view moved what was jumped to by 36–51 px as it was
  formatted.
- The browser chooses what it holds still just before a layout. In the one
  that fills a chunk partly on view, the chunk was no longer unfilled and none
  of its entries had a place yet, so its top was held, and what was read below
  it moved by as much as its height had been misjudged: 12–77 px. With both,
  what was jumped to moved 0 px in every painted frame.

### What it leaves

- **A copy cannot wait.** One made across chunks not filled yet has all of
  the words, but the answers in those chunks as their Markdown source.

## 3. What can be shown next is formatted while the page is idle, a copy waits for what it runs across, and a subagent's list is filled the same way (2026-12)

Adds to record 1, points 3 to 5, and takes back what record 2 left: a copy
can wait, for as long as a wait goes unsaid. A subagent's own pane is no longer
drawn whole either, which record 1 left.

### What was decided

1. **The answers a conversation would open on are formatted ahead**
   (`prepareAhead.ts`), for the conversations whose panes are in the document
   and not on view: the other tabs and panes of the Workspace on view first,
   then those of the Workspaces kept live (`main/shell/livePages.ts`). Those
   are the ones a single act can show. "What it opens on" is what the filling
   puts in first (`openingAnswers`): the last two chunks and what is around a
   kept place, more than one screen, because the opening waits for all of it.
2. **Only while the page is idle.** Half a second without a key, a press, a
   turned wheel or an event of any conversation, then one answer at a time, in
   a render worker, each when the browser says it has nothing else to do. Any
   of those ends it at once: the one answer under way is finished, and nothing
   more is asked for.
3. **Only the formatting.** Nothing is drawn or laid out, no code is coloured,
   and nothing is asked of an Agent: it is read from what the page holds of the
   conversation already, so a sleeping one sleeps on.
4. **Bounded.** A conversation is gone through once for each time it changed,
   and all of them together have 1,000 answers at most (`AHEAD_TREES`), half
   of what the render service keeps, so what is on view is not pushed out.
5. **A copy across parts not in the document, or answers still drawn as their
   source, has them drawn first**, formatted, from the end up, for
   `--wait-after` at most (`copyAcross.ts`). What is there then is copied, and
   a notice says what it lacks: the parts left out, the answers that are still
   Markdown source.
6. **A subagent's own pane, beside the conversation or filling it, is filled
   by the same code** (`ChunkedEntries`), and a jump into it has its part drawn
   first.

### Why

- An Agent shown for the first time stood on bare ground for a frame or more
  while the answers of its end were formatted. That is work that can be done
  before it is asked for, off the page's thread; drawing them is not, and is
  what is left of the wait. Made ready, the conversation is there in its
  first frame (measured in Chromium: bare frames before the words, 1 → 0).
- **What it costs**: 25 answers of about 600 characters, the end of a
  conversation of 1,100 entries, are 20–130 ms of one worker and 90 KB of trees
  kept (as JSON). When the conversation changes, only the answers that are new
  are formatted. Finding which they are is under 3 ms of the page's thread, at
  4,500 entries. At the bound, 1,000 such answers are about 3.5 MB. While there
  is nothing to make ready it has no timer and no listener.
- **While Agents work, little is made ready**: their events are what stops it.
  That is the choice made; the moments between turns are what it uses.
- A copy that had the answers' Markdown source among formatted ones did not
  have what the person saw. Drawn first, most copies are whole within the
  wait nobody notices. A longer one would leave the person not knowing whether
  the clipboard is ready, so the rest is said rather than waited for.
- A copy whose selection changed while it waited is not made, and says so: it
  would be of something else than was asked for.

### Not done

- **Drawing hidden conversations ahead.** That is the page's thread and the
  document's memory, for each of them.
- **Filling a subagent's list inside its card**: it is drawn whole, folded.
  What walks the transcript (find, the scroll's place, what arrived) would
  have to look through parts inside parts.
