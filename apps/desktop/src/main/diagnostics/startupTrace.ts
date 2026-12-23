/**
 * Where main's startup time goes, stage by stage.
 *
 * Off unless DevHub was started with `DEVHUB_STARTUP_TRACE=1`, and then each
 * stage is one line on stderr — `[startup-trace] <epoch ms> <label>` — on the
 * same clock as the pages' `performance` marks (`shell/startupMarks.ts`). The
 * load harness (`test/perf/load.mjs`) starts DevHub with it on and reports the
 * stages from its log, in ms from the first; the stages
 * from the window on are the start's own steps, by their names
 * (`shell/startPlan.ts`); by hand, start DevHub through
 * `test/harness/app.mjs` with the variable and read the lines from its log.
 * Off, a call is one comparison.
 */

const enabled = process.env.DEVHUB_STARTUP_TRACE === "1";

export function startupTrace(label: string): void {
	if (!enabled) return;
	process.stderr.write(
		`[startup-trace] ${(performance.timeOrigin + performance.now()).toFixed(1)} ${label}\n`,
	);
}
