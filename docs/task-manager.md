# The Task Manager

Task Manager in the menu bar's ウインドウ menu, or in the command line
(`Cmd+Q :`, `open_task_manager`), opens a window that says what each Workspace
and Agent costs this Mac, now: memory, CPU and how many processes, in the
shape the Sidebar has rather than as a flat process list. The same command
closes it while it is the window in front, as `Cmd+Q Shift+,` does Settings.
It has no key (`LINE_ONLY_COMMANDS`): it is for the moment the Mac is slow,
not for every day; a person who wants one binds it in `[[keybindings]]`
(`keybindings.md`).

It exists to answer "why is my Mac slow" with facts, and to act on the answer:
stop an Agent, end a runaway process. The other question a person running many
Agents has, who used how many tokens, is the [Token Manager](token-manager.md),
a window of its own.

## The window

A window of its own, made the way Settings is (`main/shell/pageWindow.ts`; its
own part is `taskManagerWindow.ts`; see [window-and-pages.md](window-and-pages.md)): its own entry
`task-manager.html`, its own preload (`preload/taskManager.ts`) exposing
`window.devhubTaskManager` (its calls, declared once as `TASK_MANAGER_CALLS`
in `ipc/taskManager.ts`) and the failure contract every page has, a
singleton, `hiddenInset`, the theme's ground as its background. It wears the
palette DevHub wears and follows a change to it (the state `onTheme`),
dark and light.

**The header** is the machine: memory used of total, broken down the way
Activity Monitor does — one bar of App, Wired, Compressed and Cached files,
what is left being Free, each with its size, and what the compressor holds
beside what it occupies — the pressure level the kernel reports, swap used of
total, and DevHub's own total: footprint, in RAM, CPU, processes.

**The table** is a tree, heaviest first at every level by Footprint, In RAM
or CPU (the segmented control, or a column heading). A Workspace is open down to its
terminals' and Agents' processes, and DevHub, the PTY server and Other are
folded; ↑ ↓ ← →, Home and End walk and fold it as any tree is walked
(`shell/components/TreeTable.tsx`), Return and Space fold and unfold the row,
and Escape closes the window. Numbers are right-aligned tabular figures with
their unit. Each row has two memory figures, each summed over its subtree:

- **Footprint** (フットプリント): what it costs wherever its pages are — in RAM, compressed
  (whether the compressor keeps them in RAM or has swapped them out), or
  swapped. The number to compare rows by.
- **In RAM** (RAM 上): what of it is resident now.

A short track ahead of the footprint is the row's share of DevHub's total
footprint; the part in RAM is solid and the rest faint, so a row whose pages
were compressed or swapped out keeps its length and loses its fill. A row of 15% or more is in the accent. A row's actions show
under the pointer or with the row selected:

| Row       | Actions                                                                 |
| --------- | ----------------------------------------------------------------------- |
| Workspace | 表示                                                                    |
| Agent     | 停止 (the Agent's own stop, with its question in the main window), 表示 |
| a process | 終了… (not on DevHub's own processes)                                   |

**スナップショットをコピー** puts the table on the clipboard as text, with the real
names: the header with the breakdown and what the two memory columns are
read from, then every row indented by depth, heaviest first, footprint and in
RAM, each process with its pid (`taskSnapshotText`). It is what to paste when asking why DevHub is heavy.

## What is attributed to what

`diagnostics/taskTree.ts` joins one reading of each source — a pure function,
tested on `ps` fixtures (`diagnostics/fixtures/ps-*-darwin.txt`). A process
belongs to the nearest pid DevHub knows (an _anchor_), and then to the
process tree under it; a walk down a subtree stops at another anchor, so the
most specific owner wins.

```text
Workspace
├─ Terminal ─ every terminal of its layout: its PTY's tree (zsh, nvim, …)
└─ Agent ─ its PTY's tree (the CLI, or a GUI Agent's host and app-server),
           and a GUI Agent's Journal stream
DevHub ─ Main, GPU, every utility process, DevHub's own pages, a journal
         stream no Agent here owns (a far Agent's)
PTY server ─ the server (tmux) with whatever else runs on it (another
             DevHub's PTYs, an older build's session not taken in yet), its
             clients (DevHub's machine stream), and a PTY whose Workspace or
             Agent has gone
Other ─ whatever an Electron process started that none of the above accounts
        for (a git, an ssh), said with what started it
```

- **Which processes are Electron's**: `app.getAppMetrics()`. A row says a
  utility's name as words (`Terminal host (pty)`).
  DevHub's own processes are shown without what they started — main starts
  everything — and what they started is attributed by the anchors below it,
  or is Other.
- **The PTY server**: one look per refresh (`PtyServer.processes`; on tmux
  one client, `TmuxTerminalRuntime.ptyProcesses`) reads the server's pid,
  every client's, and every PTY of this DevHub's with its pid, its kind and
  its Workspace (`PtyInfo`). A terminal is its Workspace's; an Agent's PTY
  carries the Agent's id.
- **A GUI Agent's journal** is followed by a shell main starts (`sh -c …
devhub-agent-stream <dir> <offset>`, `hostLink.ts`) with a `tail -f`, its
  watchdog's `cat` and a `sleep 1` under it. It is the Agent's whose host
  (`devhub-agent-host <dir> …`) runs in its PTY, as ジャーナルストリーム.
- **Two `ps` runs** per refresh, joined by pid (`diagnostics/processTable.ts`):
  `ps -A -o pid=,ppid=,rss=,pcpu=,state=,comm=` and `ps -ww -A -o pid=,lstart=,args=`.
  Each text column is the last of its run, the one place `ps` prints it whole:
  macOS cuts a `comm` that is not last to a few characters, and no split of
  the two side by side can tell where the executable ends when a process's
  argv is not its executable. A process is named by its executable's name
  (`DevHub Helper (Plugin)`, `rust-analyzer`), what it calls itself where the
  executable is named for its version (the Claude CLI's `versions/2.1.0` is
  `claude`), and, for an interpreter or a Node helper, what it runs: the
  script (`tsserver.js`), the package of a script whose own name says nothing
  (`…/node_modules/@modelcontextprotocol/server-github/dist/index.js`), or
  what a package runner was asked for (`npm exec @playwright/mcp`).
- **Left out**: a zombie, a process macOS prints as `(name)` because it is
  ending, and every process the reading itself started (the `ps` runs,
  `devhub-footprint`, `sysctl`, `vm_stat`, its client of the PTY server).

**Memory**, per process (`TaskSnapshotWire.memoryMetric` says which):

- **macOS**: the footprint is the **physical footprint**, what Activity
  Monitor's "Memory" column shows (`proc_pid_rusage`'s `ri_phys_footprint`):
  compressed and swapped-out pages included, the frameworks a process shares
  with others not. In RAM is the resident set (`ri_resident_size`), never more
  than the footprint. `devhub-footprint` (`main/native/footprint.c`, built
  into `out/native` by `build:native`) prints both for every process in one
  run. Footprint less compressed would be the closer "in RAM", but what a
  process has in the compressor is readable only through its task port
  (`TASK_VM_INFO`), which another process gets only with an entitlement; and
  `top -l 1 -stats pid,mem,cmprs`, which has one, is a far heavier fork every
  two seconds. The resident set also counts the clean file-backed pages a
  process maps (its executable, its frameworks), which is why it is capped.
- **Linux**: `/proc/<pid>/status` for each of DevHub's processes: the
  footprint is `VmRSS + VmSwap`, in RAM `VmRSS`. Linux keeps no per-process
  figure for what zswap holds, and `VmRSS` counts a page shared by two
  processes once in each.
- **Neither readable** (a build without `devhub-footprint`): both are `ps`'s
  resident set.

The resident set alone misleads exactly when memory is short: under swap a
language server whose pages were compressed shows a few MB in RAM and
hundreds in its footprint.

**CPU** is `ps`'s `%cpu`: on macOS a recent average, on Linux the average over the
process's whole life. Only this Mac's processes are seen: what a Workspace or
an Agent on another machine runs there shows nothing. A process that left
DevHub's tree (a daemon that reparented itself to launchd) is not seen.

## System memory and pressure

`diagnostics/systemMemory.ts`, every parser tested on what the OS prints:

- **macOS**: one `sysctl -n hw.memsize vm.swapusage
kern.memorystatus_vm_pressure_level` — the size, the swap line, and the level
  the kernel's memory status uses (1 normal, 2 warning, 4 critical: what
  Activity Monitor's pressure graph is coloured by) — and `vm_stat`, each count
  times its page size:

  | Part         | From `vm_stat`                      | What it is                                        |
  | ------------ | ----------------------------------- | ------------------------------------------------- |
  | App          | Anonymous pages − Pages purgeable   | processes' own memory (older macOS: Pages active) |
  | Wired        | Pages wired down                    | the kernel's, never compressed or paged out       |
  | Compressed   | Pages occupied by compressor        | the RAM the compressor uses                       |
  | (holds)      | Pages stored in compressor          | what that RAM holds, uncompressed                 |
  | Cached files | File-backed pages + Pages purgeable | given back the moment something needs it          |
  | Free         | the total less the four above       | not used for anything                             |

  "Used" is App + Wired + Compressed, Activity Monitor's "Memory Used".

- **Linux**: `/proc/meminfo`. Used is `MemTotal − MemAvailable`; App is
  `AnonPages`, Wired the kernel's own (`SUnreclaim + KernelStack +
PageTables`), Compressed zswap's pool (`Zswap`, holding `Zswapped`), Cached
  files `Buffers + Cached + SReclaimable`, Free `MemFree`. Pressure is PSI's
  `/proc/pressure/memory`: `some avg10` ≥ 10% is a warning; `full avg10` ≥ 10%
  or `some avg10` ≥ 40% is critical; no file is unknown.

## What it costs

Main keeps no timer. The page asks for a snapshot while it is visible —
`document.visibilityState`, which a minimised, hidden or covered window loses —
one request at a time, the next two seconds after the last answered. A refresh
is two `ps`, one look at the PTY server (one `tmux` client), on macOS one `devhub-footprint`, one `sysctl` and
one `vm_stat`, on Linux a read of `/proc/meminfo` and of each DevHub
process's `/proc/<pid>/status`, and `getAppMetrics`. A window nobody can see costs nothing.

## Ending a process

終了… is offered only on a process that is not one of DevHub's own — never
main, the GPU, a utility, a renderer, the PTY
server or one of its clients. The window asks first, in its own dialog
(`Dialog`, never a native box), saying what it is, its pid, its memory and
its command line; 終了 is never what Return takes. What is confirmed is a
process, not a pid: the pid, when it started (`ps`'s `lstart`) and the whole
command line. Main reads those three of the pid again at that moment, and ends
it only when they are all the same, and when its own last reading of the
processes offered an end of that same process. A pid that is somebody else's
process by then is left alone, whatever the table shows by then, and the
window says so. A pid whose three cannot be read (`ps` failed, or printed
something else; `processRead`) is left alone too, with the reason. Main sends
that one process SIGTERM.
