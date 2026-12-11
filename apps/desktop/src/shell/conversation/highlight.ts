/**
 * Syntax colouring for a closed code block, as the drawing asks for it: the
 * grammar a fence names (`grammars.ts`), and the colouring, made in a render
 * worker (`render/colourCode.ts`, `render/renderService.ts`) and drawn once it
 * arrives (`render/useRendered.ts`, `useColouring`).
 */

export { grammarFor, type GrammarId } from "./grammars";
export type { Colouring, Token } from "./render/colourCode";
