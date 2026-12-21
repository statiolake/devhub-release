/**
 * How every text DevHub gives an Agent names the `devhub` command: by the
 * full path of the launcher DevHub wrote for it (`devhubSkillPaths(...).cli`
 * on this machine, the shim's on an SSH host), declared once at the top,
 * with `devhub` as the shorthand in everything below it.
 *
 * Bare `devhub` is not on an Agent's PATH on this machine — the person's own
 * install of the command wins there, if they made one, and under another
 * DevHub profile it is named `devhub-<profile>` — so a text that only said
 * `devhub --tell …` would have the Agent run a command it may not have. The
 * on-demand skills (`devhubSkill.ts`; `/devhub` itself says it at more
 * length), the orchestrator's charter (`orchestratorCharter.ts`) and the
 * GUI Agent's instructions (`conversation/linkInstructions.ts`) start with
 * this sentence.
 */
export function devhubCommandIs(cli: string): string {
	return `DevHub のコマンドは \`"${cli}"\` (以下 \`devhub\`。いつもこのフルパスを二重引用符で)。`;
}
