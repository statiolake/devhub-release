/** The displays a window opens on (`windowPlace.ts`), as Electron's `screen` tells them. */

/** What windows may cover of each display there is, the primary one first. */
export const displays = {
	now: [
		{ x: 0, y: 0, width: 1440, height: 900 },
	] as readonly Electron.Rectangle[],
};

/** For a test's fake `electron`. */
export const screen = {
	getPrimaryDisplay: () => ({ workArea: displays.now[0]! }),
	getDisplayNearestPoint: ({ x, y }: Electron.Point) => {
		const away = (area: Electron.Rectangle) =>
			Math.hypot(
				Math.max(area.x - x, 0, x - (area.x + area.width)),
				Math.max(area.y - y, 0, y - (area.y + area.height)),
			);
		const [workArea] = displays.now.toSorted((a, b) => away(a) - away(b));
		return { workArea: workArea! };
	},
};
