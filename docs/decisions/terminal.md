# Terminals: decision records

Why `docs/terminal-mode.md` says what it says. That the layout of panes is DevHub's and tmux only
keeps the PTYs is in [layout.md](layout.md). How a record is kept: [README](../README.md#decision-records).

## 1. The engine is libghostty-vt, not headless xterm.js (2026-11)

Both were measured on the same inputs, under Electron 43's V8, 200×50 panes, on
a 4-core Linux machine at load ~1. Each engine produces what the painter takes:
per changed row, each cell's text (a grapheme whole, `""` for a wide character's
right half) and a style id, and the cursor.

|                                                                                                                                        | xterm.js 6.0.0 headless                                                   | libghostty-vt 1.0.0 (ReleaseFast, `simd128`) |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------- |
| parse, colored `ls -lR` log (13.6 MB)                                                                                                  | 68 MB/s                                                                   | 45 MB/s                                      |
| parse, full-screen truecolor TUI redraws (16 MB)                                                                                       | 92 MB/s                                                                   | 53 MB/s                                      |
| parse, CJK / emoji / combining text (8 MB)                                                                                             | 48 MB/s                                                                   | 34 MB/s                                      |
| the same three with a frame read every 256 KiB                                                                                         | 59 / 60 / 47 MB/s                                                         | 39 / 27 / 26 MB/s                            |
| read a whole 200×50 viewport for the painter                                                                                           | 1.15 ms p50, 2.4 p99                                                      | 2.8 ms p50, 7.0 p99                          |
| one echoed key: write + read its dirty row                                                                                             | 9.5 µs p50, 95 µs p99                                                     | 27 µs p50, 140 µs p99                        |
| memory per pane, 10 000 lines of scrollback                                                                                            | 30.6 MiB RSS                                                              | 16.0 MiB RSS                                 |
| start-up                                                                                                                               | 11 ms to load the module                                                  | 7.5 ms to compile, instantiate and check it  |
| **cell widths that agree with tmux 3.7c** (20 graphemes: CJK, emoji with skin tones, ZWJ families, flags, VS16, combining marks, ZWSP) | **14–16 of 20** in every mode (default, `unicode11`, `unicode-graphemes`) | **20 of 20**                                 |

In the order that decided it:

1. **The grid has to be tmux's.** The engine does not decide where text goes: tmux
   does, and the program (zsh, an editor, an Agent's CLI) moves its cursor by
   tmux's arithmetic. An engine that counts a skin-toned emoji, a ZWJ family or a
   flag differently puts every character after it in the wrong column, and the
   line stays wrong until it is redrawn. xterm.js disagrees with tmux 3.7 on 4–6
   of 20 common sequences in every unicode mode it has.
2. **What DevHub needs is in its API.** Changed rows (xterm.js has them only
   through its internals), OSC 8 links per cell, semantic prompts, selection
   gestures, and snapshots of a pane's whole state.
3. **Half the memory per pane**, which matters with many panes and long
   scrollback.
4. **Speed is enough.** xterm.js parses 1.3–1.7 times faster and reads a viewport
   in less time. A full viewport here is 2.8 ms of a 60 Hz frame's 16.7, an echo
   27 µs against milliseconds of tmux's round trip, and parsing is off the page.

What it costs: a binding of DevHub's own over a C ABI, a wasm memory that grows
and never shrinks, and a build artefact that does not update itself.

## 2. One terminal, on tmux's control mode (2026-11)

DevHub drew a terminal two ways, an xterm.js on a tmux client's PTY and its own
painter on tmux's control mode, chosen by a setting. Measured in the app (Xvfb,
software compositing, 4 cores, one terminal of 192×60; "streaming" is three panes
beside the one typed in, each writing 500 lines of 100 columns a second; CPU in %
of one core):

|                                                  | xterm.js                       | control mode                                 |
| ------------------------------------------------ | ------------------------------ | -------------------------------------------- |
| key to paint, idle (60 keys)                     | p50 7.5, p90 13.3, p99 19.9 ms | p50 6.2–6.4, p90 7.2–12.1, p99 18.0–20.6 ms  |
| key to paint beside 3 streaming panes (120 keys) | p50 7.4, p90 14.9, p99 21.2 ms | p50 6.1–6.8, p90 15.8–17.6, p99 21.7–22.4 ms |
| CPU while streaming: renderers                   | 29.9–30.4%                     | 17.3–18.6%                                   |
| … GPU process (compositing)                      | 9.0–9.2%                       | 36.0–39.5%                                   |
| `cat` of 29.7 MB                                 | 1.06–1.10 s                    | 1.74–1.85 s                                  |

Keys reach the screen as fast or faster, and the page does 40% less under
streaming. A `cat` of a large file took 0.7 s longer: the engine reads every byte,
where the other path dropped what tmux had coalesced. Two scans in the binding were
most of that; without them a 21.9 MB `cat` takes 0.85–0.94 s in the pty host's
code alone, against 0.84–0.89 s for a control client that parses nothing. Dropping
a flood and reading the pane back with `capture-pane` gained nothing. So control
mode is the only terminal, and the setting is gone.

Left open: the compositor's cost of the painter's canvas on a Mac's GPU is not
measured.

## 3. A prompt of several rows is not cleared before a resize (2026-12)

A shell that is told its terminal has another width goes up by the rows its
prompt had at the old one and draws it again. tmux has wrapped the prompt anew
by then, so the count is wrong. Measured on DevHub's tmux with a prompt and a
typed word that take one row at 100 columns and three at 40:

| shell    | 100 → 40 columns                | 40 → 100 columns                |
| -------- | ------------------------------- | ------------------------------- |
| bash 5.2 | an old piece of it stands above | two rows of output above it go  |
| zsh 5.9  | an old piece of it stands above | one row of output above it goes |
| fish 3.7 | an old piece of it stands above | one row of output above it goes |

Ghostty clears the prompt, and kitty keeps it from being wrapped again, by the
marks a shell puts on it (OSC 133). The same would do here: with the prompt
erased just before the resize, all three draw it right both ways and keep every
row. But it has to happen in tmux's own grid, before tmux wraps it, and there
is no sound way there:

- tmux 3.7c, and its master, keep the marks and do nothing with them on a
  resize. A patch would be DevHub's own, and DevHub carries only fixes tmux
  itself has made (`scripts/build_tmux.py`).
- No tmux command writes into a pane that runs a program. What is left is to
  write to the pane's terminal device from beside the shell, on its machine:
  between reading where the prompt starts and erasing it, a command the person
  starts writes there too, and its output is what is erased.
- DevHub marks no prompt. Its one hook in a shell is zsh's, for the PATH
  (`terminal/paneTools.ts`); bash has none that does not replace how it reads
  the person's startup files.

Clearing it in the view alone would hide nothing: the picture is read from tmux
again after every resize. This is open again once tmux clears a marked prompt.
