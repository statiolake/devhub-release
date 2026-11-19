/**
 * The page beyond a window: rows of its buffer above and below Neovim's
 * view, laid out as Neovim lays them out (a wrapped line's rows, a closed
 * fold's one, filler rows), so the display can move past Neovim's grid at
 * once — the wheel's first frame, a flick, a trackpad's momentum — without
 * waiting for Neovim to scroll and draw (`smoothScroll.ts`'s `page`).
 *
 * Neovim still owns the view: it is led there as before, and its rows take
 * the page's place as they come. The page is only ever shown where Neovim's
 * grid (the canvas) and the ghost do not reach, ghosted — its text in the
 * window's colours, faint and blurred, without highlights — and past what
 * was fetched as neutral bars. Its rows are screen rows counted by Neovim
 * (`nvim_win_text_height`), so a row of it is exactly where Neovim's row
 * will be: when the real rows come they replace it in place, nothing moves.
 *
 * Why not a taller grid (a window Neovim thinks is screens tall, clipped
 * by DevHub): it would have every highlight right, but Neovim's own
 * semantics would no longer be the window's — `scrolloff`, `H`/`L`/`M`,
 * `<C-d>`'s half window, `winline()`, the statusline's place, every plugin
 * reading `winheight()` — and the command line and floats would sit in a
 * grid DevHub would have to cut apart. The page leaves Neovim's window as
 * the person sees it and costs one cheap request when the view moves.
 */

/** One screen row of the page: its gutter (a line number) and its text. */
export interface PageRow {
  readonly gutter: string;
  readonly text: string;
}

/** What `PAGE_LUA` answers: the view it was taken at and the rows around it. */
export interface PageAnswer {
  readonly topline: number;
  /** The gutter's width in cells (`textoff`). */
  readonly textoff: number;
  /** Rows above the view's top, nearest first. */
  readonly above: readonly PageRow[];
  /** Rows from the view's top down (the view's own rows first). */
  readonly below: readonly PageRow[];
  /** The buffer's first row / last row is among them. */
  readonly bof: boolean;
  readonly eof: boolean;
}

/** A page as kept: an answer and the rows its window had scrolled when it was taken. */
export interface Page extends PageAnswer {
  /** The window's `scrolledRows` at the page's view. */
  readonly base: number;
}

/** How many windows of rows a page holds each way past the view. */
export const PAGE_SCREENS = 2;

/** How many windows of placeholder bars go past a page's rows (not at the buffer's end). */
export const BAR_SCREENS = 1;

/**
 * The page's rows each way from the window's top now, as `ScrollView.page`
 * takes them (rows, not pixels): `scrolled` is the window's `scrolledRows`
 * now, `textRows` its text area's height. Past the buffer's end Neovim can
 * scroll until its last row is at the top (`<C-e>`); never past its first.
 */
export function pageExtent(
  page: Page,
  scrolled: number,
  textRows: number,
): { above: number; below: number } {
  const s = scrolled - page.base;
  const bars = BAR_SCREENS * textRows;
  const top = page.above.length + (page.bof ? 0 : bars);
  const end = page.eof
    ? page.below.length - 1 + textRows
    : page.below.length + bars;
  return {
    above: Math.max(0, top + s),
    below: Math.max(0, end - s - textRows),
  };
}

/** The page's row `k` rows below its view's top (negative: above): a row, a bar, or blank (past the end). */
export function pageRow(page: Page, k: number): PageRow | "bar" | "blank" {
  if (k >= 0) {
    const row = page.below[k];
    if (row) return row;
    return page.eof ? "blank" : "bar";
  }
  const row = page.above[-k - 1];
  if (row) return row;
  return page.bof ? "blank" : "bar";
}

/** The rows a page spans from its view's top: `from` (negative) to `to` (exclusive). */
export function pageSpan(
  page: Page,
  textRows: number,
): { from: number; to: number } {
  const ext = pageExtent(page, page.base, textRows);
  return { from: -ext.above, to: textRows + ext.below };
}

/**
 * Whether a page should be fetched again: none yet, or Neovim's view has
 * moved half the page's reach from where it was taken (the display would
 * soon run past it).
 */
export function pageStale(
  page: Page | undefined,
  scrolled: number,
  textRows: number,
): boolean {
  if (!page) return true;
  return (
    Math.abs(scrolled - page.base) >= Math.max(1, (PAGE_SCREENS * textRows) / 2)
  );
}

/** Takes a `PAGE_LUA` answer apart, or undefined if it is not one. */
export function pageAnswer(raw: unknown): PageAnswer | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const rows = (v: unknown): PageRow[] | undefined =>
    Array.isArray(v)
      ? v.map((x) => {
          const [gutter, text] = Array.isArray(x) ? x : [];
          return {
            gutter: typeof gutter === "string" ? gutter : "",
            text: typeof text === "string" ? text : "",
          };
        })
      : // An empty Lua table comes as a map.
        typeof v === "object" && v !== null
        ? []
        : undefined;
  const above = rows(r.above);
  const below = rows(r.below);
  if (typeof r.topline !== "number" || !above || !below) return undefined;
  return {
    topline: r.topline,
    textoff: typeof r.textoff === "number" ? r.textoff : 0,
    above,
    below,
    bof: r.bof === true,
    eof: r.eof === true,
  };
}

/**
 * The page around window `win`'s view: `n` screen rows each way past it,
 * the view's own rows too. Each row is Neovim's: a line's rows split at
 * the window's width (`nvim_win_text_height` says how many; their text is
 * cut by display cells, tabs expanded), a closed fold its fold text, a
 * filler or virtual row blank, a view inside a line (`skipcol`, filler not
 * shown) starting at its row.
 */
export const PAGE_LUA = `
local win, n = ...
if not vim.api.nvim_win_is_valid(win) then return vim.NIL end
return vim.api.nvim_win_call(win, function()
  local v = vim.fn.winsaveview()
  local info = vim.fn.getwininfo(win)[1]
  local textoff = info.textoff
  local width = math.max(1, vim.api.nvim_win_get_width(0) - textoff)
  local h = vim.api.nvim_win_get_height(0)
  local last = vim.fn.line('$')
  local wrap = vim.wo.wrap
  local num = vim.wo.number or vim.wo.relativenumber
  local ts = vim.bo.tabstop
  local function gutter(l)
    if not num or textoff < 2 then return '' end
    local s = tostring(l)
    return string.rep(' ', math.max(0, textoff - 1 - #s)) .. s
  end
  -- A line's text as display cells, cut into rows of the window's width.
  local function cut(text, rows, from)
    local out, row, w, col = {}, {}, 0, 0
    local chars = vim.fn.split(text, '\\\\zs')
    for i = 1, math.min(#chars, (rows + 1) * width + (from or 0)) do
      local c = chars[i]
      local cw = c == '\\t' and (ts - col % ts) or vim.fn.strdisplaywidth(c)
      if c == '\\t' then c = string.rep(' ', cw) end
      col = col + cw
      if wrap and w + cw > width then
        out[#out + 1] = table.concat(row)
        row, w = {}, 0
        if #out >= rows then break end
      end
      row[#row + 1] = c
      w = w + cw
    end
    if #out < rows then out[#out + 1] = table.concat(row) end
    while #out < rows do out[#out + 1] = '' end
    if not wrap then
      local s = vim.fn.strcharpart(table.concat(out), v.leftcol, width)
      return { s }
    end
    return out
  end
  -- A line's block (a closed fold is one): its rows, and the next line.
  local function block(l)
    local s, e = l, l
    local fs = vim.fn.foldclosed(l)
    if fs ~= -1 then s, e = fs, vim.fn.foldclosedend(l) end
    local hh = vim.api.nvim_win_text_height(0, { start_row = s - 1, end_row = e - 1 })
    local fill = vim.api.nvim_win_text_height(0, { start_row = s - 1, end_row = s - 1 }).fill
    local rows = {}
    for _ = 1, fill do rows[#rows + 1] = { '', '' } end
    local own = hh.all - fill
    if fs ~= -1 then
      rows[#rows + 1] = { gutter(s), vim.fn.foldtextresult(s) }
    else
      local t = cut(vim.fn.getline(s), math.max(1, own))
      for i = 1, math.max(1, own) do rows[#rows + 1] = { i == 1 and gutter(s) or '', t[i] or '' } end
    end
    return s, e, rows, fill
  end
  local above, below = {}, {}
  -- The view's top line: the rows of it the view does not show are above.
  local s0, e0, rows0, fill0 = block(v.topline)
  local hidden = fill0 - (v.topfill or 0)
  if (v.skipcol or 0) > 0 then
    local own = vim.api.nvim_win_text_height(0, { start_row = s0 - 1, end_row = s0 - 1 })
    local shown = vim.api.nvim_win_text_height(0,
      { start_row = s0 - 1, end_row = s0 - 1, start_vcol = v.skipcol }).all
    hidden = own.all - shown
  end
  hidden = math.max(0, math.min(#rows0 - 1, hidden))
  for i = hidden, 1, -1 do above[#above + 1] = rows0[i] end
  for i = hidden + 1, #rows0 do below[#below + 1] = rows0[i] end
  local l = e0 + 1
  while l <= last and #below < h + n do
    local _, e, rows = block(l)
    for _, r in ipairs(rows) do below[#below + 1] = r end
    l = e + 1
  end
  local eof = l > last
  l = s0 - 1
  while l >= 1 and #above < n do
    local s, _, rows = block(l)
    for i = #rows, 1, -1 do above[#above + 1] = rows[i] end
    l = s - 1
  end
  local bof = l < 1
  return { topline = v.topline, textoff = textoff, above = above, below = below, bof = bof, eof = eof }
end)
`;
