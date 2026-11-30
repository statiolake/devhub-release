/**
 * The page that reports the person's unsent answers owns the list
 * (`OrchestratorService.setTyping`): when it goes away, crashes or loads
 * afresh, its drafts are gone with it, so the list is emptied. Each page is
 * watched once.
 */
export interface DraftOwnerPage {
	once(event: "destroyed", listener: () => void): unknown;
	on(event: "render-process-gone", listener: () => void): unknown;
	on(
		event: "did-start-navigation",
		listener: (details: {
			readonly isMainFrame: boolean;
			readonly isSameDocument: boolean;
		}) => void,
	): unknown;
}

export function createDraftOwnerWatch(
	clear: () => void,
): (page: DraftOwnerPage) => void {
	const watched = new WeakSet<DraftOwnerPage>();
	return (page) => {
		if (watched.has(page)) return;
		watched.add(page);
		page.once("destroyed", clear);
		page.on("render-process-gone", clear);
		page.on("did-start-navigation", (details) => {
			if (details.isMainFrame && !details.isSameDocument) clear();
		});
	};
}
