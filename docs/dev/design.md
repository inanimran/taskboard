# Design guide

Rules for every screen in `apps/frontend`. The aim is a calm, dense, desktop-first app: few sizes,
edges that line up, colour only where it means something. If a value is not listed here, use the
nearest one that is. Do not add new sizes for a single screen.

## Base

- `html` is 16px and Tailwind's `--spacing` is exactly 4px, so `h-7` is 28px. Never scale the root font
  size.
- `body` text is 13px. Every height, gap and icon is a whole number of pixels.
- Font: Inter, self-hosted from the build, so text looks and centres the same on every device.

## Text

| Utility | Size / line | Use |
|---|---|---|
| `text-2xs` | 11 / 16 | Pills, counts, keyboard hints, uppercase labels in the sidebar and menus |
| `text-xs` | 12 / 16 | Secondary text, small buttons, menu hints, timestamps |
| `text-sm` | 13 / 20 | Default: rows, cards, inputs, menus, buttons, notes |
| `text-base` | 14 / 20 | Dialog titles, section headings, app name |
| `text-lg` | 16 / 24 | First-level headings inside notes |
| `text-xl` | 20 / 28 | Page and board titles, task title in the pane |

Notes are for reading, so they are set in `text-base` with a 22px line. Nothing else uses that line height.

- No half pixels and no `text-[..px]`.
- Weights: 400 for text, 500 for controls and row titles, 600 for headings. Nothing else.
- Page headings are in sentence case. Uppercase labels in the sidebar and menus: `text-2xs`, weight 500, letter spacing 0.05em.
- Numbers that change or line up in columns use `tabular-nums`.

## Spacing

Steps: 2, 4, 6, 8, 12, 16, 20, 24, 32px (`0.5 1 1.5 2 3 4 5 6 8`). Not 10 or 14px.

- **Inside** small parts (pills, buttons, rows): 2 to 8px. **Between** parts: 8px or more.
- Icon to its text: 6px in buttons, 8px in sidebar and menu rows, 4px in pills.
- Related controls: 8px apart. Separate groups: 16px. Page sections: 24px.
- More space above a heading than below it: 24px above, 8px below.
- Cards: 12px sides, 8px top and bottom, 8px between cards. Panels and dialogs: 16px.
- Page content starts 20px from the sidebar.

## Controls

| Control | Height | Side padding | Text |
|---|---|---|---|
| Small button, filter, segmented tab | 24 | 8 | 12 |
| Default button, input, select | 28 | 12 (inputs 8) | 13 |
| Icon button | 28 x 28 (24 x 24 inside rows) | 0 | |
| Sidebar and menu row | 28 | 8 | 13 |
| List row | 32 | 8 | 13 |
| Pill | 20, with a 6px dot | 6 | 11 |
| Property row (task pane) | 24 (28 on touch), 104px name column | 6 (on hover) | 12 |
| Comment field | 36, grows to 160 | 12 | 13 |

- Text and the icon or dot beside it share a vertical centre, within half a pixel.

- Controls that sit side by side have the same height.
- Settings: the time format sits under the time zone as a segmented control (Automatic, 12-hour, 24-hour) with a small live example of the current time; choosing one saves at once.
- Settings: "New boards" lists the stages a new board starts with, one 28px field per row with its handle, stage circle
  and remove button. Every change saves at once; remove and reset have Undo.
- Anything clickable is at least 24 x 24, even if it looks smaller.
- One primary button per view or dialog. The rest are secondary or ghost.
- Key hints always use `Kbd` with the combo as text (`mod+k`), so Macs get symbols and the rest get `Ctrl K`; one combo is one piece, never a box per key.
- Inside anything with its own edge (button, field, menu, toast) use `variant="plain"`, on tooltips `inverse`. The soft chip, which has no outline, is only for help text on an open surface.

## Icons

- 16px in the sidebar, 14px in buttons, menus and property rows, 12px in pills. Nothing else.
- Icons in one column share a size, so the text beside them starts on the same line.
- Nudge by 1px when an icon looks off-centre although it measures right.
- `StageIcon` is 16px: dashed empty ring for the first stage, ring with clockwise pie at `index / (count - 1)` for middle stages, full disc for the last; a lone stage stays the empty ring. A task without a stage (a subtask) gets a plain empty ring. A green disc with a check (`done`) replaces it only next to a completed task, never on a stage itself.
- Next to a task (top left on board cards, far left on List rows) `StageIcon` sits in a 24px complete button: hover or focus fills the circle in a muted green with a check (green always means completed, whatever colours the stages have); click completes or reopens, and it never opens the task or starts a drag. Home rows have the same button (40px on touch), with the stage name as its tooltip.
- It uses the stage colour or ink-muted (first) or warning (others); pie fills animate 180ms on change, never on mount, and not with reduced motion.

- Menus and pickers open on whole rows, never with cut text. When there is more below, an 8px scrollbar is always visible at
  the menu's right edge, with no space beside it (`PopoverList`, `tb-menu-scroll`).

## Corners, borders, colour

- Radius: 4px small parts, 6px controls and rows, 8px cards, panels and dialogs, full for pills.
- Something nested inside a rounded box has a smaller radius than the box.
- Borders are 1px in `border`. Use `border-strong` only for inputs, hover and raised overlays. Prefer space to lines.
- Scrollbars are the app's own everywhere: a transparent track, no arrow buttons, a `border-strong` thumb,
  10px on pages and 8px in board columns, the task pane and menus; sideways bars have the same height. A
  column reserves its 8px gutter, so its cards keep their width when it starts to scroll.
- Colour carries meaning: accent for the primary action, today and selection; red for overdue, high
  priority and delete. Labels stay neutral with a coloured dot. `star` is the one warning-orange mark.
- Text contrast is at least 4.5:1 in both themes; icons at least 3:1, including on hover.
- People's avatars use eight calm tones, picked deterministically from the account id (FNV-1a, so a rename
  keeps the tone): Indigo, Blue, Teal, Green, Amber, Rose, Violet and Slate. Each tone has its own light and
  dark background, ink and border tokens (`--tb-avatar-0-*` to `--tb-avatar-7-*`), with text contrast above
  4.5:1 in both themes; status colours are never used for avatars. Turned-off people stay grey on
  `surface-subtle` with a dashed border, and an unassigned person is a dashed outline, not a tone.

## Depth

- Lighter means closer. In dark, every step up is lighter: `rail` (sidebar and top bar), `bg` (page),
  `column` (board columns), `surface` (cards, lists, pane), then `surface-subtle` for popovers, menus,
  dialogs and toasts, with `border-strong` so they sit above cards. In light, cards and raised overlays
  stay white over grey columns and page; a card is never darker than its column.
- Dialogs dim the page with 40% black and no blur, so the page behind stays readable.

## Board and List

- One 44px top bar holds the page: name (`text-base` 600), "17 open", star and menu on the left; Filter, Board/List, New
  task and Search on the right, all 28px high. There is no title block and no filter row; the first card starts at 100px.
- When the bar gets narrow, things fold in this order: the `F` hint, the Board/List words, the Filter and New task words,
  the open count, then star and help. The name is cut last. The task pane sits under the bar and never squeezes it.
- While the connection is gone, the bar has an "Offline" label in `warning` on `warning-soft`. Below 480px a line under
  the bar says it instead, and one under the header of the task pane where that covers the page.
- Filter (`F` or `/`) opens one popover: text on top, the filters below. Filters that cannot match anything are left
  out. Active filters are 24px chips in a 32px row under the bar, which opens and closes in 120 ms and stays while the page scrolls.
- Board columns are 320px (`20rem`), and never wider than the screen less 48px on a phone. The column, its drag preview
  and the loading placeholder share this width.
- Adding is a 24px plus in the stage header, or `C`; the field opens in place, stays for the next task, and goes when left
  empty. An empty stage shows "Add task"; while filtering, "No matching tasks" on Board and only the header in List.
- A card reads top to bottom: stage circle, id, then on the right repeat, robot (an agent changed it) and priority; the
  title, at most three lines; then pills in the order Needs you, due, subtasks, dependencies, labels. With three facts it names
  two labels, with four the labels fold into one pill of dots.
- List has one sticky 28px line of column names: Title, Due, properties, Labels. Header and rows share the widths in
  `COLUMN` (`ListView.tsx`). Due and Labels are as wide as their content; the title gets the rest. A list wider than the
  page scrolls the page itself sideways, or the names could not stick.
- A long title always keeps 96px. When its column gets narrow, "Needs you" shrinks to its icon first, then the dependency
  pill to its icon, then that pill goes (`foldMarks`). Property columns never take from the title.
- Nothing is locked in the interface; the owner and agents edit freely.

## States and motion

- Every control has hover, active, focus-visible and disabled (50% opacity) states.
- Open and close animations last 100 to 120 ms.
- What you or an agent changes moves once; refetched data, filters, typing and page changes never move anything.
  `useSettling` does this for Home, Board, List and Calendar; mutations and events note their tasks in `lib/motion.ts`.
- Finishing a task: the green check fills in 140 ms and the title goes to `ink-muted`; after 400 ms more the row closes in
  180 ms. Rows finished meanwhile, in any list, wait and close together. The write starts at once.
- A row that is leaving is inert, so a second click never lands on it or on the next task.
- A moved or deleted row closes at once and its new row opens in 180 ms. Undo opens it in its old place. Whatever
  arrives gets a 600 ms tint.
- A card slides to its new place: 160 ms by key or menu, 220 ms for an agent, not at all when either end is off screen.
  Dragging has its own motion and adds none: the held card leans up to 5 degrees towards the side it moves to.
- More than 20 rows at once only get the tint. The same goes for reduced motion, which keeps the hold.
- Loading keeps the previous content on screen; no spinner for work under about 300 ms.

## Keys

- One set of keys for the focused task on Home, Board, List, Calendar and in the pane. `lib/taskKeys.ts` is the only
  definition: `TaskKeys` runs it, and the shortcuts dialog, palette, tooltips, hint line and `aria-keyshortcuts` read it.
- `Enter` open, `E` complete or reopen, `T` `M` `W` today, tomorrow, next week, `D` date, `S` stage, `P` priority, `B` labels,
  `F2` title, `Shift+C` copy for agent, `Delete` delete with Undo. `X` selects, only in List.
- `H J K L` and the arrows only move the focus; the arrows only from a task, elsewhere they scroll. With the pane open it
  follows.
- `Shift` with an arrow moves the task: to the next stage or within it, in the calendar by a day or a week. In List,
  while rows are selected, `Shift` with up or down extends the selection instead.
- Keys do nothing while typing, with a menu, dialog or popover open, while a card is carried, or with another modifier.
- Menus open at the task with the first item focused, and give the focus back.
- The focus is never lost: when the focused task leaves its list it goes to the next one there, else the one before
  (`useKeptFocus`). A task moved by `S` or `Shift` with an arrow keeps it.
- New pages with tasks mark rows with `data-task-id` and lists with `data-task-list`, and call `useTaskSurface`.
- One line at the bottom left teaches four keys, `text-2xs` in `ink-muted`, 600 ms after a task got the keyboard focus.
  It has a 24px strip of its own under the page, so it covers nothing. The strip goes for good once each was used five
  times.

## Home

- An agenda, 768px wide. Order: date with the day ring, quick add, reminders, "Needs you", the agent line, then
  Overdue, Today, Next 7 days, No date, Done today. An empty block is absent, not an empty box.
- The agent line counts tasks agents changed since the last visit; a task whose only unseen agent change is an open
  question belongs under "Needs you" instead. The sidebar counts each task once across changes, questions and reminders.
- The day's headings are `text-base` 600; the blocks above it use `text-sm` 500 in `ink-secondary`, 20px apart, so
  the day's tasks stay the strongest. Counts are plain `text-xs`, never pills.
- A row never repeats what its heading says. Overdue shows the age, Today the time, Next 7 days a day only on its
  first row, Done today the time it was finished. Red stays on the Overdue heading.
- The stage circle completes and turns into the green check. Blue checkboxes select.
- Rows are 32px (40px on touch): stage circle, priority, id (64px, wider when an id needs it), title, subtask ring, date (80px), with
  16px between the circle, priority and id, and 12px before the title. The priority column stays when empty, so
  titles line up. The board name is the id's tooltip.
- Every quick add reads a date, time and repeat only at the end of the title, and leaves them there when the words
  before need them ("Prepare for Monday") or the one right before can be a part of when: a day, a time, an order such as
  "second", or a number up to 31 ("Call at 7 tomorrow"). Staying plain is the safe answer. The line below says what was read, with a small × that puts it back into the
  title; Backspace right behind it does the same. It stays plain until its words change.
- Below 448px the board picker of the quick add sits under the field, beside the line that says what will be set. That
  line scrolls sideways, so nothing below moves while typing. The board's name gives way first. With one board there is
  no picker.
- Below 448px the row stacks: stage circle and menu sit on the first line beside a title of up to two lines; a muted
  second line holds priority, due (overdue as "5 days late" in danger), board name (truncated first), subtask ring
  and "in parent", 10px apart and never wrapping. 11px top and bottom, 44px minimum on touch. Wide rows keep
  the single line above.
- The row under a moved pointer, or else the focused one, shows its actions over the date: 24px, `surface-active`,
  each with its key. Scrolling never brings them up. Narrow or on touch they are a visible menu button.
- The task keys act on that same row, and the focus goes there first.
- A focused row is tinted over its full width, with a 2px `accent` line at its left edge.
- Blocks that arrive or leave while the page is open take 160 ms, height and opacity. What is there on load just is.

## Rings

- Rings count, pies show stages. The subtask ring and the day ring are rings, `StageIcon` is a pie.
- The day ring (`DayRing`) is 16px, 2.5px stroke: done today of done plus still due today. Overdue tasks don't count.
  It grows over 240 ms and turns `success` once for 600 ms when it closes. With nothing due it is full, in `ink-muted`.
- It is the app's mark: in the sidebar with today's value, on the login page and favicon at a fixed three quarters.

## Calendar

- A day lists tasks with a time first, in the order they come, then the others by priority and title.
  `compareCalendarTasks` in `packages/core` is the only place that says so.
- Below 768px it is a list of days. The range and the previous, Today and next buttons stay in a row under the bar.

## Trash

- A second line says where an item belongs: a task its id and board, a stage its board, a comment its task and board.

## Toasts

- One at a time, bottom right, one line where possible. While the task pane is open it sits 16px left of the
  pane, or above the comment field on phones. Similar ones in a row become one, with one Undo for all.
  An unread error comes back after the toast that covered it.
- `Ctrl+Z` presses Undo on the toast that is up, except in text fields and dialogs.
- No toast where the page itself can say it: Home's quick add has a receipt line under the field.

## Task pane

- 440px wide from 1440px windows, 384px below, 304 to 720px by dragging. Content has 20px sides.
- It reads as a task, not a form: title, properties, notes, subtasks, history. The header and the comment field stay.
- Properties are a vertical two-column list of 24px rows (28px on touch) with no boxes at rest; hover shows a value is
  clickable and opens its menu or editor. Quiet names (`ink-muted`) sit in a 104px left column flush with the content
  edge, values (`ink`) align on the right. Only properties with a value are shown; Stage and Priority share the first
  row (the row is named Stage on a task, Priority on a subtask), and Due shares its row with Reminder and Repeat. The last row, "+ Add", lists the rest. A link opens on click
  and its name in the left column edits it.
- Every date picker is the shared Monday-first calendar in the task's time zone, with a typed `YYYY-MM-DD`
  field; only a task's due date has a time. "Add" and "Add subtask" share the same icon box, gap and 12px text.
- Pickers that choose several things share the left checkbox; linked task titles start after a fixed id column.
- Note hover in dark keeps a code block visible (the tint is lighter, `/25`).
- "Depends on" and "Required by" share the same two-column grid as the properties, with each linked task on its own
  borderless row.
- Notes are edited where they are read. The line with the cursor shows its Markdown, marks in `ink-muted`; code blocks
  and tables show it as a whole; everything else stays rendered. A click or Enter starts, Escape or leaving ends it.
  Their box shows a faint `surface-hover` on hover and a 1px `accent` line while editing, and moves nothing. At rest it is invisible.
- 32px between properties, notes, subtasks and history. Subtask counts come from the task's progress on
  cards, in List and in the pane, so nested subtasks count the same everywhere.
- Showing a line's Markdown moves nothing below it, unless the line then needs another row. The ``` lines of a code block get full rows while the cursor is in it. Blank lines share the normal
  space between two blocks (12px, 16px above a heading, 4px below it, 4px inside a list), however many there are. Only
  a blank line being written on gets a full row.
- Tables never break words and code never breaks lines; each scrolls sideways by itself. The text of a cell wraps at
  20rem, and the keyboard reaches what scrolls. The one with the cursor in it wraps its long lines instead, so the rest
  of the description never moves sideways; so does code of more than 500 lines. The id of a linked task never breaks at its hyphen.
- List text starts at 20px per level, after a dot, number or 14px checkbox. A checkbox fills green, and a click ticks it
  without editing.
- Lines an agent wrote since the last visit have a 2px `success` line in the gutter. It never moves the text.
- History is one list, oldest first: comments in 13px, changes in 12px sentences ("Claude changed Effort from 5 to
  8"). Agents have the robot icon, the owner a dot. Changes by one actor within 5 minutes are one sentence.
- A comment shows in History as soon as it leaves the field, in `ink-secondary` with "Sending…" where its time will be.
  Several can be on their way; they arrive in the order they were written. One that fails goes back into the field, above
  what was typed since.
- Save states ("Saving…", "Saved", "Unsaved") are in the pane header, so nothing in the text moves.

## Files

- Attachments are a section of their own between notes and subtasks, only there when something is in it: 44px rows (56px on
  touch) with a 32px picture or icon, name, and type and size in 11px. Download and Remove show on hover, always on touch.
- In a text, a picture has a 1px border on `surface-subtle`, so transparent ones stay visible, and is at most 220px
  high, 160px in comments. Its room is kept before it arrives. Files have the space of a paragraph (12px) around them,
  also without a blank line in the text. Any other file is a card where it has a line to itself, and
  a link with a paperclip inside a sentence or a table. A file that is gone says so in a small quiet chip.
- An upload row (`UploadRow`) is the same everywhere. Its two action columns stand at the right edge in every state,
  also when there is only one action; on touch (88px each) in a second line, with the status text on its left. Quiet while it runs, `danger` for a refusal, `warning` when it waits for a connection or a file.
- An upload is never part of the text. In the description its row stands in front of the next line, beside the text and
  not in it; a comment's rows are above its field. The link comes when the file is there.
- While files are dragged over a task, a 2px dashed `accent` line shows where they will go: the whole pane, or only the
  description or comment under the pointer. Nothing moves.
- `ImageViewer` shows the original, with the small one below it until it is there. A click switches between fitting and
  every pixel. Full screen on phones, with Previous and Next at the bottom.
- With files off nothing can be added. What is there shows as usual while it can still be read, without Remove, otherwise as a
  quiet chip that leads nowhere. A file of another workspace is "File removed" for everybody.
- The pane header shows one state: a save that failed, or else "Uploading…", or else the latest.

## Mentions

- `@` at the start of a word opens one shared list at the cursor in the description editor, comment fields (new
  and edit) and answers on Home. It flips near the edges and never covers the line being written.
- The list follows `PopoverList`: up to eight whole 28px rows, 8px scrollbar at the right edge. Each row shows
  the 16px stage circle, a fixed-width id column, title and, for another board, the board name, so titles align
  across boards. Matches rank by id and title as in the palette, then this board first, open before done and
  recently opened first.
- Up, Down, Enter and Tab pick; Escape closes only the list and keeps the text; a space after no match closes
  it; undo removes a picked mention in one step. Focus stays in the field, with combobox roles for screen readers.
- Rendered mentions are quiet inline links with no box or outer spacing at rest, a 12px stage circle (green check
  when done), the id in `ink-muted` and the title in `ink` shortened at a word within 60 characters, with the full title in a
  tooltip. Hover shows a faint fill that moves nothing and keyboard focus shows a ring; they wrap like text and
  keep the line height and baseline of both 13px and 14px text, so neighbouring lines never touch. Clicking one
  opens the task without editing. A deleted task stays a muted id with no link. While the cursor is on a note's
  line, it shows `@WEB-12`.
- Mentioned tasks carry a timeline line; mentions by the same actor from the same source task that follow each
  other fold into one line, opening the newest ("alex mentioned this in 3 comments on WEB-1 Rewrite homepage",
  or "in the description and 2 comments of WEB-2 …"). Clicking it opens that task, expands folded history if
  needed, scrolls to the comment and tints it once for 600 ms (`tb-row-settled`), and Back returns to the first
  task. Deleted comments leave no mention line; a deleted comment link shows a calm notice in History. Comment
  links use `?task=WEB-1&comment=<id>`.

## Settings and people

- Settings has up to three quiet groups: Personal (Account, Preferences, Agent keys) for everyone, Workspace (General,
  Members) for its owner and admins, and Server (Accounts, Workspaces) for the server's owner and admins. A group without
  rights is absent, and a single group has no heading. On desktop the list is a 176px sticky column beside the content; on
  phones it is a sticky tab row under the top bar, with a 1px line between groups. Members see Archived boards only when
  there are archived boards.
- What somebody cannot do is absent and explained in one line at the top, or disabled with the reason beside it ("Owner is
  active"). The two kinds of role are only named apart ("Member in Northstar Labs", "Server admin") where they differ.
- Settings that save at once (time zone, time format, appearance, default board, the workspace's time zone) show the new
  value at once. A failed save goes back and says so.
- Credential changes open small dialogs from short account rows. A dialog keeps its typed text when a request fails
  and closing it returns the focus to the control that opened it.
- People rows sit at 28px on desktop and stack their facts on phones; long usernames and emails truncate with the
  full value in a title. Only rows you can manage have a menu. Destructive confirmations focus Cancel first.
- Confirmations use `ConfirmDialog`, lists `PeopleRoster` and `RowMenu`. From 10 rows on a list gets a search and filter.
- A link page uses `AuthFrame`; its token is read from the address bar and removed from it at once.

## Workspaces

- Somebody in one workspace sees nothing of the idea: its name with the day ring at the top left, and tab titles with the
  app's name. A chevron is there only for who can create a workspace or bring one back.
- In several, a workspace's mark takes that place and the day ring moves to the Home row. The mark (`WorkspaceMark`) is a
  square with 4px corners and two initials, in the tones of people's avatars by its id; people stay circles. It is 20px in
  the sidebar and lists, 24px in the drawer and on a link page, 18px in a phone's top bar, 16px in the palette. Archived
  ones are dashed and grey.
- The switcher lists workspaces A to Z, eight rows at most, with a search from eight on. The current one keeps its place
  and has the check. In the drawer it folds out in place. Other workspaces never show counts or dots.
- Tab titles name the workspace only for somebody in several.
- Pages outside every workspace use `MinimalShell`: the app's name, Settings and the theme, no sidebar.
- When a workspace is lost, what was not saved is shown to copy (`AccessLostDialog`); only its button closes it.

## Deliberate exceptions

- Home rows and board List rows look different: Home is an agenda, List is for working in a board.

## Touch

On coarse pointers (`@media (pointer: coarse)` / Tailwind `pointer-coarse:`), every size grows from the
shared touch tokens in `styles.css`. Fine pointers (mouse, trackpad) never change, even in a narrow window.
Kanban cards keep their desktop size, text and column width; only their hit areas grow. Safe areas use
`env(safe-area-inset-*)` with `viewport-fit=cover`.

| Control / surface | Touch size | Text / icon |
|---|---|---|
| Icon button and header control (menu, close, filter, view switch, add, search, sidebar close/+) | 44 x 44 (Board/List is one 44 x 44 toggle on narrow touch; New task draws a 36 x 36 square) | 20px icon |
| Default button, input, select, segmented switch | 44 high | 16px fields, 15px controls |
| Top bar and task pane header | 52 high (plus top safe area) | 17px title, no left border full-width |
| Sidebar drawer and rows | 300px wide (max 85vw), 44 high rows | 15px text, 20px icons |
| Menu, select, popover, palette and mention rows | 44 high | 15px text, 18px icons |
| Property rows (task pane) | 44 min-height, 108px name column | 15px text, 18px icons |
| Home, List, subtask, settings and Trash rows | 44 min-height | 15px title, 13px secondary |
| Dense inline controls (stage circle, checkbox, chip remove, dep remove, comment actions) | >= 40 x 40 hit area, no overlap | compact visual |
| DayPicker cells | 40 x 40 | 15px numbers, 13px weekdays |
| Secondary / muted text | | >= 13px |
| Text fields and editors (incl. notes) | >= 44 min-height | >= 16px (prevents iOS zoom) |

Based on published guidance from Atlassian, Carbon, Vercel and notes on Refactoring UI, adjusted for a
dense desktop app.
