/**
 * How every text DevHub gives an Agent names the `devhub` command: by the full
 * path of the launcher DevHub wrote for it (this machine's, or the shim's on an
 * SSH host), said once at the top, with `devhub` as the shorthand below it.
 *
 * Bare `devhub` is not on an Agent's PATH on this machine: the person's own
 * install of the command wins there, if they made one, and under another DevHub
 * profile it is named `devhub-<profile>`.
 */
export function devhubCommandIs(cli: string): string {
	return `DevHub のコマンドは \`"${cli}"\` (以下 \`devhub\`。いつもこのフルパスを二重引用符で)。`;
}
