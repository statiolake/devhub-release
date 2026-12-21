# macOS privacy refusals

macOS guards some places on the disk behind its privacy settings (System
Settings ▸ プライバシーとセキュリティ):

- **ファイルとフォルダ**: the Desktop, Documents and Downloads folders,
  iCloud Drive (`~/Library/Mobile Documents`), and removable and network
  volumes (`/Volumes/…`).
- **フルディスクアクセス**: what other apps keep of the person (Mail,
  Messages, Safari, Calendars, the Trash, …).

The first access asks the person. An answer of "Don't Allow" is kept, and
macOS never asks again: from then on every access fails, and nothing on
screen says why. DevHub says why.

## What DevHub says

When one of DevHub's own file accesses on the person's behalf is refused
so, the notification center says it, one notice per place, for as long as
the place is refused:

- what was refused: the place (「ダウンロード」フォルダ (~/Downloads)) and
  which of DevHub's features asked for it (エディタ, ファイルツリー,
  ファイルのドロップ, ワークスペースの検索, 内蔵ブラウザ, 今日の Scratch);
- why: macOS's privacy settings do not allow DevHub there, likely after a
  "Don't Allow" (macOS does not ask again);
- what to do: the switch to turn on, and in which pane;
- 「システム設定を開く」, which opens that pane: the commands
  `open_files_privacy_settings` and `open_full_disk_access_settings`
  (command line only, `model/commands.ts`).

The operation still says its own failure where it always did (the Editor's
read, the tree's listing, the drop's copy); the notice adds the cause. A
refusal said again while its notice stands updates it in place, never a
second one. When DevHub comes back to the front (where the person comes
from after turning the switch on) each refused place is listed again, and
the notice of one that can be read now closes. A change of Full Disk
Access can need DevHub restarted before macOS applies it.

## How a refusal is told apart

In one place, `model/macPrivacy.ts`: on a Mac, a failure that is EPERM
("Operation not permitted": the errno, or the words a command said for it
on its stderr) at a path in one of the guarded places. An ordinary
permission (the owner, the mode bits) is EACCES ("Permission denied") and
is not claimed; neither is EPERM anywhere else. EPERM in a guarded place
can still have another cause (a locked file), so the notice says "likely",
and the failure as it came is in 「詳細をコピー」.

Every file access of DevHub's that can reach a guarded place hands its
failure to `shell/privacyRefusals.ts` with the feature's name:

- the Editor's reads, writes and following of files, and the file tree's
  listing and operations, the resolving of their paths included
  (`editorHost/files.ts`, `accessFailed`), for a Workspace on this Mac
  only;
- the copy of files dropped on an Agent (`EditorHost.copyDropped`);
- the workspace picker's walk: the folder a source names (its root, a date
  source's folder), not a guarded folder the walk only passes through on its
  way (`shell/workspacePicker.ts`);
- 内蔵ブラウザで開く on a local HTML file, and the files its page loads
  (`shell/fileInBrowser.ts`, `browser/localFiles.ts`);
- the making of today's Scratch folder (`shell/scratchDay.ts`).

Before a refusal is said, the place itself is listed: one DevHub can list
is allowed, and the EPERM had another cause, which the operation's own
failure says; no notice is raised that the next look would close.

A Workspace on another machine is that machine's: nothing there is claimed.

## What is not DevHub's own access

Agents, terminals and every program in them run under DevHub's tmux
server. DevHub starts that server from its own process (Node's `spawn`,
`posix_spawn` on macOS, through `devhub-exec-clean` where it is used, which
execs in place), and nothing in that chain asks macOS to make the child
responsible for itself. So macOS should count DevHub as the app
responsible for them, and they get DevHub's grants: a refusal an Agent
meets under `~/Downloads` is, as far as DevHub can tell, the same switch.
That is macOS's attribution, not something DevHub sets; two cases differ:

- The server outlives DevHub (it is the same server across restarts): its
  programs keep the attribution of whatever started it. One started by
  DevHub is DevHub's, whichever run of it.
- A DevHub run from a terminal (a development build) and the server it
  starts are that terminal's to macOS, with the terminal's grants.

DevHub does not watch their file accesses (they are the programs' own,
said in their own output), so a refusal an Agent meets raises no notice.

DevHub's own state (its user-data folder, `~/.claude`) is not in a guarded
place. For a Workspace under a guarded folder these fail in their own
words, without a notice, for now: git's commands, the Editor search
(`rg`), the terminal's check of the Workspace's folder before a pane
starts (`TmuxTerminalRuntime.checkPtyRoot`, which may be on another
machine), and `devhub <file>`'s resolving of the path (`cli/canonical.ts`).
