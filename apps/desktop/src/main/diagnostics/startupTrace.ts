/**
 * Where main's startup time goes, stage by stage: with
 * `DEVHUB_STARTUP_TRACE=1`, one line on stderr a stage, on the same clock as
 * the pages' `performance` marks (`shell/startupMarks.ts`). The load harness
 * (`test/perf/load.mjs`) reports them; by hand, start DevHub through
 * `test/harness/app.mjs` with the variable and read its log. The stages from
 * the window on are the start's own steps (`shell/startPlan.ts`).
 */

const enabled = process.env.DEVHUB_STARTUP_TRACE === "1";

export function startupTrace(label: string): void {
	if (!enabled) return;
	process.stderr.write(
		`[startup-trace] ${(performance.timeOrigin + performance.now()).toFixed(1)} ${label}\n`,
	);
}
