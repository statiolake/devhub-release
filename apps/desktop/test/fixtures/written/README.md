# What earlier DevHubs wrote

Each folder holds files as the DevHub of that day wrote them, with only paths
replaced by placeholders. **They are never edited**: not for a rename, not for
a new form. A file DevHub writes differently from some day on is a new file in
a new folder. `SHA256SUMS` holds them to it, and
`src/main/storage/written.test.ts` holds today's readers to reading them.

A conversation is three files: `….out.ndjson`, its host's journal; `….in.txt`, its `in.log`,
what DevHub wrote to the CLI and for itself; and `….shown.json`, what that
DevHub itself showed of the two when it read them again. The CLIs were
stand-ins; the hosts and the lines are DevHub's own.
`src/main/agent/conversation/writtenConversation.test.ts` reads them.
