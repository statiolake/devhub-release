/**
 * Every way DevHub's main process can end, said in the log before it happens.
 *
 * A quit leaves exit status 0 and no crash report, so the log is the only place
 * that can say *why*, and the one `before-quit` handler all its callers end in
 * (the menu, the coordinator's `detach`, the updater, a restart) cannot tell
 * them apart. So this is installed first thing in the main process
 * (`shimEntry.ts`).
 *
 * Electron answers SIGHUP, SIGINT and SIGTERM by quitting gracefully, with
 * status 0. SIGHUP is answered here instead, by staying up: a GUI application
 * has no terminal to hang up. SIGINT and SIGTERM still quit: a `kill`,
 * `launchctl`, a Ctrl-C on `dev.sh` mean it.
 */

export interface QuittableApp {
	quit(): void;
	exit(exitCode?: number): void;
	once(event: "ready", listener: () => void): unknown;
}

export interface SignalSource {
	on(
		signal: NodeJS.Signals,
		listener: (signal: NodeJS.Signals) => void,
	): unknown;
	removeListener(
		signal: NodeJS.Signals,
		listener: (signal: NodeJS.Signals) => void,
	): unknown;
}

export function callerOf(stack: string | undefined): string {
	const frames = (stack ?? "")
		.split("\n")
		.slice(2)
		.map((frame) => frame.trim().replace(/^at /, ""))
		.filter((frame) => frame.length > 0)
		.slice(0, 6);
	return frames.length > 0 ? frames.join(" <- ") : "unknown";
}

let installed = false;
/** Once per process, so a module loaded twice does not log every quit twice. */
export function installQuitTrace(
	app: QuittableApp,
	signals: SignalSource,
	log: (line: string) => void = (line) => {
		console.log(line);
	},
): void {
	if (installed) return;
	installed = true;

	const quit = app.quit.bind(app);
	const exit = app.exit.bind(app);
	app.quit = () => {
		log(`[devhub] quit: app.quit() called from ${callerOf(new Error().stack)}`);
		quit();
	};
	app.exit = (exitCode?: number) => {
		log(
			`[devhub] quit: app.exit(${String(exitCode ?? 0)}) called from ${callerOf(new Error().stack)}`,
		);
		exit(exitCode);
	};

	const answers: [NodeJS.Signals, () => void][] = [
		[
			"SIGHUP",
			() => {
				log(
					"[devhub] SIGHUP received — ignored: DevHub has no terminal to hang up.",
				);
			},
		],
		...(["SIGINT", "SIGTERM"] as const).map(
			(signal): [NodeJS.Signals, () => void] => [
				signal,
				() => {
					log(`[devhub] quit: ${signal} received — quitting`);
					app.quit();
				},
			],
		),
	];
	const answer = () => {
		for (const [signal, listener] of answers) {
			signals.removeListener(signal, listener);
			signals.on(signal, listener);
		}
	};
	answer();
	// Again once Electron is up. Electron installs its own SIGHUP / SIGINT /
	// SIGTERM handlers ("quit gracefully") while it starts, after this module
	// has run, and the process has one handler per signal: the last one
	// installed. Taking the listeners off and putting them back makes Node
	// install its handler again, after Electron's.
	app.once("ready", () => {
		setTimeout(answer, 0);
	});
}

export function resetQuitTraceForTests(): void {
	installed = false;
}
