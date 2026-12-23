/**
 * The names of the files DevHub keeps for itself, each once: its owner's
 * store opens it by this, and `docs/state-files.md`, which says when each is
 * written and why, is held to them (`model/docs.test.ts`). The Orchestrator's
 * tasks (`TASKS_FILE`), their archive (`ARCHIVE_FILE`), the tmux server's
 * owner (`OWNER_FILE`) and what the person has not sent, which only its keeper
 * may name (`drafts.ts`), are named by what reads them.
 */

/** In `devhub/` of the user data folder. */
export const STATE_FILES = {
	editorSessions: "editor-sessions.json",
	browser: "browser.json",
	window: "window.json",
	terminalPlaces: "terminal-places.json",
	heldMessages: "held-messages.json",
	groups: "groups.json",
	sessionMeta: "session-meta.json",
	folderTrust: "folder-trust.json",
	logins: "logins.json",
	sshPassphrases: "ssh-passphrases.json",
	secretUses: "secret-uses.json",
	paneOwners: "pane-owners.json",
	claudeBackend: "claude-backend.json",
	claudeAccounts: "claude-accounts.json",
	apiPeriods: "api-periods.json",
	apiAsides: "api-asides.json",
	browserAudit: "browser-audit.jsonl",
	credentialsAudit: "credentials-audit.jsonl",
} as const;

/** The folders beside them, whose files are named by what each is of. */
export const STATE_FOLDERS = {
	extensionStorage: "extensions/storage",
	groupLogs: "groups",
	secrets: "secrets",
	languageServers: "language-servers",
	whisper: "whisper",
} as const;

/** In the user data folder itself. */
export const USER_DATA_FILES = {
	tokenUsage: "token-usage.json",
	commandLineHistory: "command-line-history.json",
	saidNotices: "said-notices.json",
	webSessions: "web-sessions.json",
	extensionsLock: "extensions/lock.json",
} as const;
