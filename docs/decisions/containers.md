# Containers: decision records

Why `docs/container-workspaces.md` says what it says. Append-only, the oldest
first: a record is never edited to match a later change; a later decision is a
new record that names the one it changes.

## 1. A container is a Workspace's toolchain, and never its machine

With a bind mount the files are on the machine already, and so are the person's
shell, git and accounts. A container treated as a full peer of an SSH host has to
be given all of that again, and thin images have none of it: no tmux, no git, no
shell worth the name. So the machine keeps everything that works on files and on
the person's environment, and the container does only what needs it: language
servers, builds, tests and the shell commands of the Editor.

It follows that a folder and the same folder with its container are one
Workspace, and that nothing DevHub needs is required of the image.

## 2. A shell command on the machine is a command modifier

`:!` runs in the toolchain. `:machine {cmd}` (`:machine !ls`, `:machine r !git
log -1`) runs one on the machine, as Vim's `:vertical` and `:silent` modify a
command. It is explicit per line and works in mappings and macros. An option
was the alternative, modal and easy to forget.

## 3. Agents stay on the machine

They work on the files, which are there, and reach the toolchain through
`devhub toolchain -- <cmd>`, which a project's `CLAUDE.md` can name. Running
Agents inside the container brings the thin-container problem back.

## 4. A container that mounts nothing of the folder is not attachable

Its toolchain would see other files than the Editor. Container files (`:e
container:/…`) cover a look inside. A Workspace with no folder but the
container's would make the container the machine again (record 1).

## 5. An application's ports are not forwarded

If they come, then only as explicit forwards, through `docker exec` and the
machine's runtime, listed where the person can see them.
