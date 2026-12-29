# herdr-multi-repo-ide

A 3-panel IDE layout for Herdr with a Finder-like file explorer and rich previews on the left, live terminal/agents in the center, and a pinnable/draggable Spaces & Agents sidebar on the right.

![herdr-multi-repo-ide](preview.png)

## What you see

- **Left panel (`multi-repo-explorer`, `min: 140px`):** Toggleable **Files** and **Changes** sidebar from the far-left top bar buttons next to the macOS traffic lights.
  - **Files:** Lazy directory tree with a Collapse All button (`−`), middle-truncated filenames (extensions always visible), right-click context menu (**New File**, **New Folder**, **Copy**, **Paste**, **Copy Path**, **Copy Relative Path**, **Open in Finder**, **Rename**, **Delete**), drag-and-drop move into any folder or root header/spacer, and full Finder-like keyboard navigation.
  - **Changes:** Automatic multi-repo `.git` scanner (pruned `find` skipping `node_modules`, `.scratch`, `vendor`, `.next`, `dist`, `.venv`) grouping uncommitted files per repository with branch name, file count, and refresh (`↻`).
- **Center workspace:** Active terminal pane paired with an auto-reused **left-side Preview pane** (`ide-pane` header showing middle-truncated basename + context menu):
  - **Preview | Edit | Diff** modes (Edit hidden for binary PDF/XLSX/DOCX/Images).
  - **Markdown:** Rich preview with auto-rendered inline **Mermaid** SVGs (via `mmdc`), pinch-to-zoom, two-finger trackpad pan at any zoom level, drag pan, and `+`/`−`/`Reset`/`↗` overlay controls.
  - **Edit:** Native editable editor with **Save** button and `Cmd+S`, returning to rendered Preview on save.
  - **CSV / TSV / XLSX:** Aligned table viewer with sticky header row, horizontal/vertical scroll, zebra striping, and clickable sheet tabs for `.xlsx`.
  - **DOCX:** Parsed to clean Markdown via built-in Python 3 stdlib.
  - **PDF:** Native macOS PDFKit rendering (incremental 30-page batches + **Load more** / **Load all**), **full-document text index** searchable via `Cmd+F` (jumps to and renders unrendered matching pages), zoom (`50%–250%`) + pinch-to-zoom.
  - **Images (`.png`, `.svg`, `.jpg`, `.jpeg`, `.webp`, `.gif`):** Centered scrollable viewer bypassing the 1 MiB text limit, zoom (`50%–300%`), pinch-to-zoom, and dimensions/size footer.
  - **Diff:** Resolves the nearest parent git repository (`git -C <file-dir> rev-parse --show-toplevel`) so diffs work cleanly in multi-repo workspaces.
- **Right sidebar (`ide-agents`, `308px`):** Minimal chrome header (`ide-chrome`) with a persistent **3-state top-right sidebar toggle** (`show → icon only 52px → hide → show`, rendering centered 32×32 program icon tiles with status badges in icon-only mode), left-aligned tree chevrons, `+` New Tab on space rows, **Pin Tab / Unpin Tab** (persisted, sorted to top with pin icon), pointer-state **drag-and-drop reordering** within pinned/unpinned groups, **Restart Tab**, **Rename tab**, **Close tab**, and **Copy / Paste / Quote Selection** at the top of the terminal right-click menu (`ide-menu`).
- **Terminal pane header (`ide-pane`):** Shows `[icon] <Provider>  <Tab Name>  [git...]  [folder] <full path from $HOME>` (no duplicate folder names), and middle-truncated preview filename (`basename`) with right-click context menu for preview panes.
- **Terminal `Cmd+Click` link handler (`multi-repo-explorer/link.js`):** Clicking verified local file paths (with optional `:line`/`:col` or OSC 8 `file://`) opens them directly in the **left Preview Split** instead of an external OS editor, falling through (`"pass"`) for remote or unresolved paths.
- **Top bar (`ide-tabs`):** Minimal bar with macOS traffic lights, **Files / Changes** toggles on the far left, horizontal tabs hidden (managed in the right sidebar), and right-sidebar restore button when collapsed.

## Shortcuts

| Key | Scope | Action |
|---|---|---|
| `cmd-b` | global | Toggle left Files/Changes panel |
| `cmd-shift-b` | global | Cycle right Spaces & Agents sidebar (`show → icon only → hide`) |
| `cmd-shift-n` | global | New space (frees `cmd-n` for New File) |
| `cmd-alt-t` | global | Reopen last closed Claude tab |
| `cmd-shift-q` | terminal | Quote Selection (formats selection as Markdown `> blockquote` + `\n\n` into input) |
| `↑` / `↓` / `←` / `→` | Files tree | Navigate rows, expand/collapse folders, jump to parent |
| `Space` | Files tree | Preview selected file (keeps tree focus) |
| `Enter` | Files tree | Rename selected file/folder (in-tree modal) |
| `Cmd+N` | Files tree | New File in selected folder / parent / root (in-tree modal) |
| `Cmd+C` / `Cmd+V` | Files tree | Copy & Paste file/folder (auto ` copy` suffix) |
| `Cmd+Delete` | Files tree | Open in-tree Delete confirmation (`Tab`/`←`/`→`, `Enter`, `Esc`) |
| `Cmd+S` | Preview (Edit) | Save file and return to Preview |
| `Cmd+F` | Preview (PDF) | Focus full-document PDF search |

## Built from

- `layouts/multi-repo-ide.json` — 3-panel layout (`title: "Multi-Repo IDE"`).
- `mods/multi-repo-explorer/` — Fork of `A-BigTree/herdr-modes` with Finder-like UX, in-tree modals, multi-repo Git scanner, Mermaid pan/zoom, CSV/TSV/XLSX/DOCX/PDF/Image previews.
- `mods/ide-agents/` — Fork of `enchang1017/herdr-mod/spaces-agents` with left chevrons, New Tab `+`, Pin/Unpin Tab, drag-and-drop tab reordering, and Restart Tab.
- `mods/ide-tabs/` — Cloned from `sheet-tabs`; left-aligned Files/Changes toggles, hidden horizontal tabs.
- `mods/ide-chrome/` — Cloned from `workspace-chrome`; top-right persistent toggle button.
- `mods/ide-menu/` — Cloned from `menu`; adds **Copy** and **Paste** at top of terminal right-click menu.
- `mods/ide-pane/` — Cloned from `prompt-pane`; displays middle-truncated preview filename (`basename`) with right-click context menu.
- `skills/coordinator-orchestration/SKILL.md` *(optional)* — Vendor-agnostic 1-Worker-per-Repo Coordinator skill with `WORKER_CLI="agy"` and On-Demand MCP Toggle.
- **Optional companion (`agent-radar`):** Not bundled here (unmodified upstream). Install `agent-radar` from `enchang1017/herdr-mod` and add a floating block on `work-body` if desired:
  ```json
  "floating": [{ "id": "agent-radar", "content": { "mod": "agent-radar", "props": { "float": true } }, "edge": "right", "align": "start", "peek": 42 }]
  ```

## Watch out (External access & dependencies)

- **No direct `fetch()` calls**, but the mods invoke local programs (`hc`, `git`, `sh`, `herdr-app`, `claude`, `python3`, `jq`, `find`, `shasum`, `rsync`, `kill`, `ps`, `pbcopy`, `open -R`, `stat`, `sips`, `mv`, `rm`, `cp`, `mkdir`).
- **Optional dependencies:**
  - `mmdc` (`@mermaid-js/mermaid-cli`) + Google Chrome for auto-rendering Mermaid SVGs.
  - macOS `swift` (PDFKit) for PDF rendering and full-text search.
  - `python3` stdlib for `.xlsx` / `.docx` extraction (`openpyxl` used if installed).
- **Files outside mod folders:**
  - Reads active workspace files/folders and `~/.claude/{sessions,herdr-usage,projects}/`.
  - Writes caches under `~/.config/herdr-app/cache/{multi-repo-explorer-mermaid,pdf-preview,office-preview,image-preview}/` and session state under `~/.config/herdr-app/data/ide-agents/`.
  - Watches and removes processed JSON notifications in `~/.config/herdr-app/inbox/`.

## Install (for agents & users)

1. Read this `RECIPE.md` and note the external programs/paths in **Watch out** before installing.
2. Copy files to `~/.config/herdr-app/` (never overwrite existing names without checking):
   ```sh
   APP="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
   cp layouts/multi-repo-ide.json "$APP/layouts/"
   cp -R mods/* "$APP/mods/"
   ```
3. Merge `keys.json` into `$APP/keys.json` (ask before replacing any conflicting key).
4. Validate every installed mod:
   ```sh
   for m in multi-repo-explorer ide-agents ide-tabs ide-chrome ide-menu ide-pane; do
     herdr-app check "$APP/mods/$m"
   done
   ```
5. Switch layout:
   ```sh
   herdr-app do layout.switch '{"name":"multi-repo-ide"}'
   ```

## Done when

- `herdr-app check` passes for all 6 mods with zero `*.error` files.
- `multi-repo-ide` shows Files/Changes toggles on the far left, preview splits left of the active terminal, and Spaces & Agents sits on the right with a persistent top-right toggle button.
- Clicking a `.md`, `.csv`, `.xlsx`, `.docx`, `.pdf`, or image file opens its native preview in the left center pane with middle-truncated filename in the header.
- Right-clicking a tab in `ide-agents` offers **Pin Tab**, **Rename tab**, **Restart Tab**, and **Close tab**.
- Right-clicking a terminal pane shows **Copy** and **Paste** at the top.
