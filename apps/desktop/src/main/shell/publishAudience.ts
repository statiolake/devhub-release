/**
 * Which pages main is talking to, and why it is not always all of them.
 *
 * Three audiences, because there are three kinds of thing main says.
 *
 * A *projection* is a description of the model. The window's own page, the
 * Sidebar, the Agents and the picker are views of the same model — an alert about a workspace is the
 * same workspace the sidebar lists — so they are told the same things at the
 * same moment rather than the picker fetching its own copy on a second path. A
 * page with no use for a projection draws nothing, and that is the end of it.
 *
 * A *palette* is neither: it is how everything in the window is painted, and
 * every page DevHub draws chrome on needs it. See `chromeAudience`.
 *
 * A *failure* is not a description; it is an event, and a page that receives
 * one and has nowhere to put it has only one thing left to do with it, which
 * is to hand it back. Then main publishes it again. The loop is not a mistake
 * in either half: it is what "every page hears everything" costs once one of
 * the things being said is itself a thing pages say. So a failure goes to the
 * page that draws it and to no other, and the page-side half of the rule is
 * that what arrived is never raised again.
 *
 * # Where a failure is drawn
 *
 * There is now a page whose whole job is drawing them: the `toasts` view. It
 * has no snapshot, no model and no other reason to exist, and it is a child of
 * the shell window, so a failure sent there is drawn over whatever is on
 * screen — including a workbench, which the App Shell page could never do.
 *
 * Every failure main says goes there. The Settings, Task Manager and Token
 * Manager windows are not an exception routed here: a request one of them
 * made and was refused is that window's to draw, and it draws it itself, in
 * the window the person is looking at (`SettingsApp`, `TaskManagerApp`,
 * `TokenManagerApp`). Main does not send anything back to them.
 */

/** As much of a shell window as an audience is decided from. */
export interface Pages<Contents> {
	readonly window: {
		isDestroyed(): boolean;
		readonly webContents: Contents;
	};
	readonly sidebar: { contents(): Contents | undefined };
	readonly agents: { contents(): Contents | undefined };
	/**
	 * The GUI Agents' conversations, beside the Agents. Optional, so a test
	 * fake of a window from before it is a window without one.
	 */
	readonly conversations?: { contents(): Contents | undefined };
	readonly picker: { contents(): Contents | undefined };
	readonly toasts: { contents(): Contents | undefined };
	readonly tooltip: { contents(): Contents | undefined };
	/**
	 * Every Agent terminal's page — one per Agent terminal, shown or hidden.
	 * Optional, so a window from before terminal panes (and every test fake
	 * of one) is a window with none.
	 */
	paneTerminalContents?(): readonly Contents[];
	/**
	 * Every right area's page (`side.html`), one per Workspace whose area
	 * has been shown. Optional, so a window with none — and a test fake of
	 * one — is a window with none.
	 */
	sidePageContents?(): readonly Contents[];
}

function panesOf<Contents>(pages: Pages<Contents>): readonly Contents[] {
	return pages.paneTerminalContents?.() ?? [];
}

/**
 * Every page DevHub draws chrome on — which is all of them.
 *
 * A third audience, and it is not a third *kind* of thing main says: it is the
 * palette, which is not a description of the model and not an event but a fact
 * about how everything in this window is painted. A page left out of it goes
 * on wearing the colours it was served with, which is right until the
 * Workbench changes theme and then is a light box on a dark window.
 *
 * It existed as `projectionAudience` by accident, because until now every page
 * that drew chrome also drew from the model. `toasts` broke that and nobody
 * noticed: it has `onTheme` on its bridge, it is not in the projection
 * audience, and it has therefore never been recoloured at runtime. Moving the
 * tooltip out of the Sidebar's document would have made a second page with the
 * same silent gap — the Sidebar *is* in the projection audience, so the
 * tooltip it used to draw recoloured correctly, and one drawn on its own page
 * would not have.
 *
 * So the rule is stated rather than coincidental, and the test on it is the
 * one that keeps it so: every page with `onTheme` is in here.
 */
export function chromeAudience<Contents>(
	pages: Pages<Contents>,
): readonly Contents[] {
	if (pages.window.isDestroyed()) return [];
	return [
		pages.window.webContents,
		pages.sidebar.contents(),
		pages.agents.contents(),
		pages.conversations?.contents(),
		pages.picker.contents(),
		pages.toasts.contents(),
		pages.tooltip.contents(),
		...panesOf(pages),
		...(pages.sidePageContents?.() ?? []),
	].filter((contents): contents is Contents => contents !== undefined);
}

/** Every page that draws from the model. */
export function projectionAudience<Contents>(
	pages: Pages<Contents>,
): readonly Contents[] {
	if (pages.window.isDestroyed()) return [];
	// The window's own page, and every child page that draws from the model.
	// They are views of one model — an alert about a workspace is the same
	// workspace the Sidebar lists — so they are told the same things at the
	// same moment rather than each fetching its own copy on a second path.
	return [
		pages.window.webContents,
		pages.sidebar.contents(),
		pages.agents.contents(),
		pages.conversations?.contents(),
		pages.picker.contents(),
		// A terminal pane draws its name and its session from the model.
		...panesOf(pages),
	].filter((contents): contents is Contents => contents !== undefined);
}

/** The one page that draws app-scoped failures and conditions. */
export function displayAudience<Contents>(
	pages: Pages<Contents>,
): readonly Contents[] {
	if (pages.window.isDestroyed()) return [];
	const toasts = pages.toasts.contents();
	return toasts ? [toasts] : [];
}
