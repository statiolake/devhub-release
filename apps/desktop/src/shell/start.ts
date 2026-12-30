/**
 * The window's document until `main.tsx` is read: the theme's ground, whose
 * sheets are all this entry brings, so that nothing of the page's own holds
 * back the first frame.
 *
 * The import is not awaited: `main.tsx` may share a chunk with this entry, and
 * would wait for it to be over.
 */

import "./styles/tokens.css";
import "./styles/windowBackground.css";
import "./styles/start.css";

void import("./main");
