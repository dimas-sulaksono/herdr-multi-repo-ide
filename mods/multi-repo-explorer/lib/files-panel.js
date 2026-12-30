import { View, div, image, svg } from "gpui-kit";
import {
  Editor,
  EditorState,
  Input,
  InputState,
  Scrollbar,
  ScrollHandle,
  TextView,
  h_flex,
  v_flex,
  v_virtual_list,
} from "gpui-base";
import {
  DEFAULT_BASES,
  EMPTY_TREE,
  MAX_FILES,
  READ,
  collectChanges,
  markOf,
  parsePorcelain,
} from "./git-changes.js";
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  focused,
  home,
  nextCommand,
  notify,
  pickFolder,
  openOverlay,
  panes,
  props,
  readTextFile,
  run,
  setShared,
  settings,
  shared,
  spaces,
  theme,
  watchFolder,
  window,
  writeTextFile,
} from "herdr";
import { resolveLink } from "./links.js";
import { locate, locationKey } from "./location.js";
import { diagramId, splitMermaid } from "./mermaid.js";
import { buildTree, treeRows } from "./tree.js";
import { repoCommitBox } from "./git-commit.js";
import {
  COMMIT_DETAIL_FORMAT,
  DEFAULT_GRAPH_LIMIT,
  GRAPH_LOG_FORMAT,
  commitDetailView,
  graphSection,
  parseCommitDetail,
  parseGraphLog,
} from "./git-graph.js";
import {
  IMAGE_CACHE_DIR,
  OFFICE_CACHE_DIR,
  PDF_CACHE_DIR,
  delimiterOf,
  imagePreview,
  isDelimited,
  isDocx,
  isImage,
  isOfficeOrPdf,
  isPdf,
  isXlsx,
  parseDelimited,
  pdfCacheKey,
  pdfPreview,
  tablePreview,
  withAlpha,
} from "./table-pdf.js";

const BASE_KEY = "multi-repo-explorer.base";
const MMDC_KEY = "multi-repo-explorer.mmdc";
const PREVIEW_KEY = "multi-repo-explorer.preview";
const TREE_REFRESH_KEY = "multi-repo-explorer.treeRefresh";
const TREE_FOCUS_KEY = "multi-repo-explorer.treeFocus";
const DELETE_REQUEST_KEY = "multi-repo-explorer.deleteRequest";
const FORM_REQUEST_KEY = "multi-repo-explorer.formRequest";
const EXPAND_FOLDER_KEY = "multi-repo-explorer.expandFolder";
const CLIPBOARD_KEY = "multi-repo-explorer.clipboard";
const GRAPH_HEIGHT_KEY = "multi-repo-explorer.graphHeight";
const ROOT_KEY = "multi-repo-explorer.filesRoot";

function middleTruncate(name, maxLen = 28) {
  const s = String(name ?? "");
  if (s.length <= maxLen) return s;
  const dot = s.lastIndexOf(".");
  if (dot > 0 && dot < s.length - 1 && s.length - dot <= 10) {
    const ext = s.slice(dot);
    const stemBudget = Math.max(4, maxLen - ext.length - 1);
    return `${s.slice(0, stemBudget)}…${ext}`;
  }
  const half = Math.max(4, Math.floor((maxLen - 1) / 2));
  return `${s.slice(0, half)}…${s.slice(-(maxLen - 1 - half))}`;
}
const PER_FOLDER = 500;
const TOTAL = 5000;
const TEXT_CAP = 400000;
const DIFF_LINES = 1500;
const DIFF_WIDTH = 4000;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const DIAGRAM_DIR = "cache/multi-repo-explorer-mermaid";
const DIAGRAM_CONFIG = {
  dark: { htmlLabels: false, theme: "dark", darkMode: true },
  light: { htmlLabels: false, theme: "default" },
};
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WEB = /^https?:|mailto:/i;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;
const baseName = (path) => {
  const s = String(path ?? "").replace(/[\\/]+$/, "");
  return s ? s.split(/[\\/]/).pop() : "";
};
const extOf = (path) => (path.includes(".") ? path.split(".").pop() : "txt");
const isMarkdown = (path) => ["md", "markdown"].includes(extOf(path));
const rowHeight = (size) => Math.ceil(size * 1.8);
const charWidth = (size) => size * 0.64;

function icon(name, size, color) {
  return svg(`mods/multi-repo-explorer/icons/${name}.svg`).size(size).flex_none().text_color(color);
}

function statusColor(status, t) {
  return status === "A" || status === "?" ? t.ansi2 : status === "D" || status === "U" ? t.ansi1 : t.blocked;
}

function darkTheme(t) {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(t.background ?? ""));
  if (!match) return true;
  return (0.299 * parseInt(match[1], 16) + 0.587 * parseInt(match[2], 16) + 0.114 * parseInt(match[3], 16)) / 255 < 0.5;
}

function viewBoxOf(svg) {
  const match = /viewBox="([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/.exec(String(svg ?? ""));
  const box = match ? { w: Number(match[3]), h: Number(match[4]) } : { w: 0, h: 0 };
  return box.w > 0 && box.h > 0 ? box : { w: 320, h: 200 };
}

function fitSvg(svg, width, height) {
  const end = svg.indexOf(">");
  const root = svg.slice(0, end).replace(/\s(?:width|height|style)="[^"]*"/g, "");
  return `<svg width="${Math.round(width)}" height="${Math.round(height)}"${root.slice(4)}${svg.slice(end)}`;
}

function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) if (glyph.length === 1) columns += 1;
  return columns;
}

const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd(s.length - 1 - ((s.length - 1) % 4) + 4));

function diffRows(lines) {
  let old = 0;
  let next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) {
      old = Number(match[1]);
      next = Number(match[2]);
      return { kind: "@", text: line };
    }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") {
      old += 1;
      return { kind, number: next++, text: untab(line.slice(1)) || " " };
    }
    return { kind: "", text: line };
  });
}

function openExternal(url) {
  if (!WEB.test(url)) return;
  const platform = window()?.platform;
  const command = platform === "windows" ? "cmd" : platform === "linux" ? "xdg-open" : "open";
  const args = platform === "windows" ? ["/c", "start", "", url] : [url];
  exec(command, args).catch(() => {});
}

const isWindows = () => window()?.platform === "windows";
const psQuote = (value) => "'" + String(value ?? "").replace(/['‘’‚‛]/g, "$&$&") + "'";
const utf8Bytes = (str) => {
  const out = [];
  for (let i = 0; i < str.length; i += 1) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return out;
};
const toBase64 = (str) => {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes = utf8Bytes(String(str ?? ""));
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += chars[(n >> 18) & 63];
    out += chars[(n >> 12) & 63];
    out += i + 1 < bytes.length ? chars[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? chars[n & 63] : "=";
  }
  return out;
};
const psExpr = (str) => `[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${toBase64(str)}'))`;
const psRun = (script, on) =>
  exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " + script], { on });
const isInvalidName = (name) => !name || name.includes("/") || name.includes("\\") || name === "." || name === "..";
const lastSepIndex = (p) => Math.max(String(p ?? "").lastIndexOf("/"), String(p ?? "").lastIndexOf("\\"));
const parentOf = (p) => {
  const idx = lastSepIndex(p);
  return idx > 0 ? p.slice(0, idx) : "";
};
const joinFs = (base, rel) => {
  const b = String(base ?? "").replace(/[\\/]+$/, "");
  const r = String(rel ?? "").replace(/^[\\/]+/, "");
  if (!b) return r;
  if (!r) return b;
  return `${b}/${r}`;
};
const isNotFoundError = (err) => /Cannot find path|ItemNotFoundException|No such file or directory|PathNotFound/i.test(String(err ?? ""));

async function writeClipboard(text) {
  const plat = window()?.platform;
  if (plat === "windows") return psRun(`Set-Clipboard -Value (${psExpr(text)})`);
  if (plat === "linux") return exec("sh", ["-c", 'printf %s "$1" | (xclip -selection clipboard 2>/dev/null || wl-copy)', "copy", text]);
  return exec("sh", ["-c", 'printf %s "$1" | pbcopy', "copy", text]);
}

async function execFs(winScript, posixCmd, posixArgs, on) {
  if (!on && isWindows()) return psRun(winScript, on);
  try {
    return await exec(posixCmd, posixArgs, { on });
  } catch (e) {
    if (on && String(e).includes("program not found")) return psRun(winScript, on);
    throw e;
  }
}

const fsMkdir = (fullPath, on) =>
  execFs(`New-Item -ItemType Directory -Path ${psQuote(fullPath)} -Force -ErrorAction Stop | Out-Null`, "mkdir", ["-p", fullPath], on);
const fsExists = (fullPath, on) =>
  execFs(`if (Test-Path -LiteralPath ${psQuote(fullPath)}) { exit 0 } else { exit 1 }`, "test", ["-e", fullPath], on);
const fsCreateFile = (fullPath, on) =>
  execFs(
    `$p = ${psQuote(fullPath)}; $d = [IO.Path]::GetDirectoryName($p); if ($d) { New-Item -ItemType Directory -Path $d -Force -ErrorAction Stop | Out-Null }; New-Item -ItemType File -Path $p -Force -ErrorAction Stop | Out-Null`,
    "sh",
    ["-c", 'mkdir -p "$(dirname "$1")" && : > "$1"', "create", fullPath],
    on,
  );
const fsMove = (srcFull, destFull, on) =>
  execFs(
    `$s = ${psQuote(srcFull)}; $d = ${psQuote(destFull)}; if (Test-Path -LiteralPath $d) { [Console]::Error.WriteLine('Target already exists.'); exit 1 }; Move-Item -LiteralPath $s -Destination $d -ErrorAction Stop`,
    "mv",
    ["-n", srcFull, destFull],
    on,
  );
const fsDelete = (fullPath, on) =>
  execFs(`Remove-Item -LiteralPath ${psQuote(fullPath)} -Recurse -Force -ErrorAction Stop`, "rm", ["-rf", fullPath], on);
const fsCopyPaste = (srcFull, destDir, stem, ext, origName, on) =>
  execFs(
    `$src = ${psQuote(srcFull)}; $dir = ${psQuote(destDir)}; $stem = ${psExpr(stem)}; $ext = ${psExpr(ext)}; $orig = ${psExpr(origName)}; $cand = Join-Path $dir $orig; if (Test-Path -LiteralPath $cand) { $cand = Join-Path $dir ($stem + ' copy' + $ext); $n = 2; while (Test-Path -LiteralPath $cand) { $cand = Join-Path $dir ($stem + ' copy ' + $n + $ext); $n++ } }; Copy-Item -LiteralPath $src -Destination $cand -Recurse -Force -ErrorAction Stop; [Console]::Out.Write($cand)`,
    "sh",
    [
      "-c",
      [
        'src="$1"; dir="$2"; stem="$3"; ext="$4"; orig="$5"',
        'cand="$dir/$orig"',
        'if [ -e "$cand" ]; then',
        '  cand="$dir/$stem copy$ext"',
        '  n=2',
        '  while [ -e "$cand" ]; do cand="$dir/$stem copy $n$ext"; n=$((n + 1)); done',
        'fi',
        'cp -R "$src" "$cand" && printf "%s" "$cand"',
      ].join("\n"),
      "paste",
      srcFull,
      destDir,
      stem,
      ext,
      origName,
    ],
    on,
  );

async function directory(path, on) {
  const windowsDirectory = async () => {
    const r = await psRun("& { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } " + psQuote(path), on);
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && isWindows()) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try {
    r = await exec("sh", ["-c", script, "files", path], { on });
  } catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0");
  const out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class RepoPanel extends View {
  init(_props, cx) {
    const panel = props()?.panel;
    this.tab =
      panel === "base" ? "base"
      : panel === "diagram" ? "diagram"
      : panel === "preview" ? "preview"
      : panel === "context" ? "context"
      : panel === "rename" ? "rename"
      : panel === "delete" ? "delete"
      : panel === "new-file" ? "new-file"
      : panel === "new-folder" ? "new-folder"
      : props()?.tab === "changes" ? "changes"
      : "files";
    this.saved = new Map();
    this.entries = new Map();
    this.folders = new Set();
    this.pending = new Set();
    this.marks = new Map();
    this.changes = {};
    this.multiRepos = [];
    this.graphRepos = [];
    this.graph = {
      open: true,
      repoRoot: null,
      pickerOpen: false,
      commits: [],
      maxLanes: 1,
      selectedHash: null,
      limit: DEFAULT_GRAPH_LIMIT,
      hasMore: false,
      loading: false,
      busyOp: null,
      error: null,
      height: Math.max(120, Math.min(720, Number(shared(GRAPH_HEIGHT_KEY)) || 280)),
      resizing: false,
    };
    this.graphResize = { active: false, startY: 0, startH: 280 };
    this.repoCommits = new Map();
    this.multiFolded = new Set();
    this.folded = new Set();
    this.modes = {};
    this.opened = null;
    this.selectedPath = null;
    this.selectedIsDir = false;
    this.treeFocus = cx.focus_handle();
    this.deleteDialogFocus = cx.focus_handle();
    this.formInput = InputState.new({ placeholder: "Name" });
    this.inlineDelete = null;
    this.inlineForm = null;
    this.drag = { src: null, srcDir: false, over: null, startY: 0, moved: false };
    this.lastDeleteSeq = shared(DELETE_REQUEST_KEY)?.seq ?? 0;
    this.lastFormSeq = shared(FORM_REQUEST_KEY)?.seq ?? 0;
    this.lastTreeFocus = shared(TREE_FOCUS_KEY) ?? 0;
    this.lastTreeRefresh = shared(TREE_REFRESH_KEY) ?? 0;
    this.lastExpandSeq = shared(EXPAND_FOLDER_KEY)?.seq ?? 0;
    this.preview = null;
    this.previewSeq = null;
    this.previewSource = null;
    this.revealed = null;
    this.mmdc = null;
    this.mmdcPath = null;
    this.mmdcShell = null;
    this.mmdcArgs = null;
    this.diagrams = {};
    this.diagramSize = {};
    this.diagramZoom = {};
    this.overDiagram = null;
    this.pdfZoom = 1;
    this.imgZoom = 1;
    this.imgFit = false;
    this.imgViewportW = 0;
    this.imgViewportH = 0;
    this.pdfSearch = null;
    this.scroll = ScrollHandle.new();
    this.loading = false;
    this.windowActive = window()?.active;
    this.basePick = { root: props()?.root ?? null, on: props()?.on ?? null, refs: [], error: null };
    if (checking()) return;
    if (this.tab === "base") this.loadRefs(cx);
    else if (this.tab === "diagram") this.loadDiagram(cx);
    else if (this.tab === "context") {
      this.ctxMenu = {
        fullPath: props()?.fullPath ?? "",
        relPath: props()?.relPath ?? "",
        base: props()?.base ?? "",
        isDir: Boolean(props()?.isDir),
        fromChanges: Boolean(props()?.fromChanges),
        fromHeader: Boolean(props()?.fromHeader),
        focus: cx.focus_handle(),
      };
      this.ctxMenu.focus.focus();
    } else if (this.tab === "new-file" || this.tab === "new-folder") {
      const placeholder = this.tab === "new-file" ? "filename.md" : "folder-name";
      const inputState = InputState.new({ placeholder });
      inputState.focus?.();
      this.createCtx = { kind: this.tab, dirFull: props()?.fullPath ?? "", dirRel: props()?.relPath ?? "", base: props()?.base ?? "", inputState, error: null };
    } else if (this.tab === "rename") {
      const fullPath = props()?.fullPath ?? "";
      const name = baseName(fullPath);
      const inputState = InputState.new({ value: name, placeholder: "New name" });
      inputState.focus?.();
      this.renameCtx = { fullPath, relPath: props()?.relPath ?? "", base: props()?.base ?? "", name, inputState, error: null };
    } else if (this.tab === "delete") {
      this.deleteCtx = { fullPath: props()?.fullPath ?? "", relPath: props()?.relPath ?? "", base: props()?.base ?? "", name: baseName(props()?.fullPath ?? ""), focus: cx.focus_handle(), activeBtn: "delete", error: null };
      cx.bind_keys?.([
        { keystroke: "tab", action: "delete-dialog::toggle", context: "DeleteDialog" },
        { keystroke: "shift-tab", action: "delete-dialog::toggle", context: "DeleteDialog" },
      ]);
      this.deleteCtx.focus.focus();
    } else if (this.tab === "preview") {
      const p = props() ?? {};
      const initial = shared(PREVIEW_KEY)?.seq === p.seq ? shared(PREVIEW_KEY) : p;
      this.syncPreviewPayload(initial, cx);
    } else {
      this.refresh(cx);
      cx.timer.every(500, (cx) => this.refreshIfDue(cx));
      if (this.tab === "files") {
        cx.bind_keys?.([
          { keystroke: "tab", action: "delete-dialog::toggle", context: "DeleteDialog" },
          { keystroke: "shift-tab", action: "delete-dialog::toggle", context: "DeleteDialog" },
        ]);
        cx.spawn(async (cx) => {
          for (;;) {
            const cmd = await nextCommand().catch(() => null);
            if (!cmd) break;
            if (cmd === "goto" || cmd === "multi-repo-explorer.goto") {
              run("layout.select", { stack: "panel-body", child: "files" });
              run("layout.show", { id: "panel" });
              this.openGoToDialog();
              cx.notify();
            } else if (cmd === "open-folder" || cmd === "multi-repo-explorer.open-folder") {
              run("layout.select", { stack: "panel-body", child: "files" });
              run("layout.show", { id: "panel" });
              this.openFolderPicker(cx);
            } else if (cmd === "focus") {
              cx.timer.after(25, () => {
                this.treeFocus?.focus();
              });
              cx.notify();
            }
          }
        });
      }
    }
  }

  location() {
    const override = this.tab === "files" ? shared(ROOT_KEY) : null;
    if (override?.cwd) return { cwd: override.cwd, on: null };
    return locate({ spaces: spaces(), panes: panes(), focused: focused() });
  }

  current(context) {
    if (this.tab === "preview") return this.context === context;
    return this.context === context && locationKey(this.location()) === context.key;
  }

  syncPreviewPayload(payload, cx) {
    if (!payload?.path || !payload?.base) return;
    if (payload.seq && payload.seq === this.previewSeq) return;
    this.previewSeq = payload.seq ?? Date.now();
    this.previewSource = {
      sourceTab: payload.sourceTab ?? "files",
      diffRef: payload.diffRef ?? null,
      untracked: Boolean(payload.untracked),
      dirty: payload.dirty,
      commitHash: payload.commitHash ?? null,
    };
    this.context = {
      cwd: payload.base,
      on: payload.on ?? null,
      key: `preview:${payload.base}:${payload.on ?? ""}`,
    };
    this.loadLocalPreview(payload.path, payload.mode, cx);
  }

  repoKey(root, on) {
    return JSON.stringify([on ?? null, root]);
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false;
    const context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    if (this.root && this.tab === "changes") {
      const override = (shared(BASE_KEY) ?? {})[this.repoKey(this.root, context.on)] ?? null;
      if (this.changes.override !== undefined && this.changes.override !== override) context.dirtyAt = Date.now() + 1;
    }
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async (cx) => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  async loadFolder(path, context) {
    const entries = await directory(path ? joinFs(context.cwd, path) : context.cwd, context.on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(
      path,
      entries
        .slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used)))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)),
    );
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  pruneFolder(path) {
    for (const folder of [...this.folders]) {
      if (folder !== path && !folder.startsWith(`${path}/`)) continue;
      this.folders.delete(folder);
      this.entries.delete(folder);
    }
  }

  async readMarks(root, context) {
    const r = await exec("git", [...READ, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"], {
      cwd: root,
      on: context.on,
    });
    if (r.code !== 0) throw new Error(r.stderr);
    const marks = new Map();
    for (const [path, xy] of parsePorcelain(r.stdout)) marks.set(path, markOf(xy));
    return marks;
  }

  async resolveBase(git, hasHead, override) {
    if (!hasHead) return { ref: EMPTY_TREE, label: "(empty repo)" };
    const exists = async (ref) => (await git(["rev-parse", "--verify", "--quiet", ref]).catch(() => null))?.code === 0;
    if (override) {
      if (await exists(override)) return { ref: override, label: override };
      const overrides = shared(BASE_KEY) ?? {};
      delete overrides[this.repoKey(this.root, this.context?.on)];
      setShared(BASE_KEY, overrides);
    }
    for (const ref of DEFAULT_BASES) {
      if (!(await exists(ref))) continue;
      const fork = await git(["merge-base", "HEAD", ref]).catch(() => null);
      if (fork?.code === 0) return { ref: fork.stdout.trim(), label: ref };
    }
    return { ref: EMPTY_TREE, label: "(empty repo)" };
  }

  async readChanges(root, context) {
    const git = (args) => exec("git", [...READ, ...args], { cwd: root, on: context.on });
    const head = await git(["rev-parse", "--verify", "HEAD"]).catch(() => null);
    if (!this.current(context)) return;
    const sha = head?.code === 0 ? head.stdout.trim() : "";
    const override = (shared(BASE_KEY) ?? {})[this.repoKey(root, context.on)] ?? null;
    const stamp = JSON.stringify([sha, override]);
    if (this.changes.stamp !== stamp) {
      const base = await this.resolveBase(git, Boolean(sha), override);
      if (!this.current(context)) return;
      this.changes = { ...this.changes, ...base, stamp, override };
    }
    const [names, untracked, stats] = await Promise.all([
      git(["diff", "--name-status", "-M", "-z", this.changes.ref]),
      git(["ls-files", "--others", "--exclude-standard", "-z"]),
      git(["diff", "--numstat", "-M", "-z", this.changes.ref]),
    ]);
    if (!this.current(context)) return;
    for (const r of [names, untracked, stats]) if (r.code !== 0) throw new Error(r.stderr);
    const { files, limited } = collectChanges({
      nameStatus: names.stdout,
      untracked: untracked.stdout,
      numstat: stats.stdout,
      limit: MAX_FILES,
    });
    this.changes = { ...this.changes, files, limited };
  }

  refresh(cx, force = false) {
    const found = this.location();
    const next = locationKey(found);
    const visiting = next !== this.context?.key;
    if (visiting) {
      const saved = this.saved.get(next);
      this.context?.watch?.pending?.cancel();
      this.closeFile();
      this.changes = {};
      this.multiRepos = [];
      this.revealed = null;
      if (this.context?.key) this.saved.set(this.context.key, { folders: this.folders });
      this.context = { key: next, ...found, dirtyAt: 0 };
      this.entries = new Map();
      this.folders = new Set(saved?.folders ?? []);
      this.pending = new Set();
      this.marks = new Map();
      this.root = null;
      this.error = null;
      this.limited = false;
      this.loading = false;
    }
    const context = this.context;
    const now = Date.now();
    if (!context.cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    const started = now;
    this.loading = true;
    this.limited = false;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: context.cwd, on: context.on }).catch(() => null);
        if (!this.current(context)) return;
        this.root = top?.code === 0 ? top.stdout.trim() : null;
        if (this.root) {
          this.watch(this.root, context, cx);
          const marks = await this.readMarks(this.root, context);
          if (!this.current(context)) return;
          this.marks = marks;
          if (this.tab === "changes") {
            this.multiRepos = [];
            await this.readChanges(this.root, context);
            if (!this.current(context)) return;
            if (this.graph?.open && (this.graph.repoRoot !== this.root || !this.graph.commits.length)) {
              this.graph.repoRoot = this.root;
              this.loadGraph(cx, false);
            }
          }
        } else {
          this.marks = new Map();
          this.changes = {};
          if (this.tab === "changes") {
            const repos = await this.scanChildRepos(context);
            if (!this.current(context)) return;
            this.multiRepos = repos;
            if (this.graph?.open) {
              const chosen = this.activeGraphRepo();
              if (chosen && (this.graph.repoRoot !== chosen || !this.graph.commits.length)) {
                this.graph.repoRoot = chosen;
                this.loadGraph(cx, false);
              }
            }
          }
        }
        if (this.tab === "files") {
          for (const path of ["", ...this.folders]) {
            if (!this.current(context)) return;
            try {
              await this.loadFolder(path, context);
            } catch (err) {
              if (!path) throw err;
              // Drop stale/deleted expanded subfolders (incl. macOS "Cannot list this folder") instead of aborting.
              this.pruneFolder(path);
            }
          }
        }
        this.error = null;
        if (context.dirtyAt <= started) context.dirtyAt = 0;
      } catch (e) {
        if (this.current(context)) this.error = String(e);
      } finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) {
        if (folder !== path && !folder.startsWith(`${path}/`)) continue;
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async (cx) => {
          try {
            await this.loadFolder(path, context);
          } catch (e) {
            if (isNotFoundError(e)) this.pruneFolder(path);
            else if (this.current(context)) this.error = String(e);
          } finally {
            if (this.context === context) this.pending.delete(path);
            cx.notify();
          }
        });
      }
    }
    cx.notify();
  }

  base() {
    if (this.tab === "preview") return this.context?.cwd;
    return this.tab === "changes" ? this.root : this.context?.cwd;
  }

  modeFor(path) {
    if (isOfficeOrPdf(path)) return "preview";
    return this.modes[extOf(path)] ?? (this.tab === "files" || isMarkdown(path) ? "preview" : "diff");
  }

  openFile(path, mode, cx) {
    if (this.tab === "preview") {
      this.loadLocalPreview(path, mode, cx);
      return;
    }
    const base = this.base();
    if (!base) return;
    const on = this.context?.on ?? null;
    const changed = this.tab === "changes" ? (this.changes.files ?? []).find((file) => file.path === path) : null;
    const resolvedMode = mode ?? this.modeFor(path);
    const payload = {
      path,
      base,
      on,
      mode: resolvedMode,
      sourceTab: this.tab,
      diffRef: this.tab === "changes" ? this.changes.ref ?? null : null,
      untracked: changed?.status === "?",
      dirty: this.tab === "files" ? this.marks.has(path) : true,
      seq: Date.now(),
    };
    setShared(PREVIEW_KEY, payload);
    const activeTab = (spaces().find((s) => s.active)?.tabs ?? []).find((tab) => tab.active)?.id;
    const activePane = activeTab ? panes().find((p) => p.tab === activeTab && p.focused)?.pane : null;
    const existing = activeTab ? panes().find((p) => p.tab === activeTab && p.mod === "multi-repo-explorer") : null;
    if (existing) {
      // Keep focus on the left Files tree when selecting a file from the explorer
      // so pressing Enter/Return immediately renames it (macOS Finder behavior).
      setShared(PREVIEW_KEY, payload);
    } else {
      run("pane.split", {
        direction: "right",
        mod: "multi-repo-explorer",
        props: { panel: "preview", ...payload },
      });
      if (activeTab) {
        cx.timer.after(80, () => {
          const created = panes().find((p) => p.tab === activeTab && p.mod === "multi-repo-explorer");
          if (created) {
            if (activePane) run("pane.swap", { pane: created.pane, target: activePane });
            else run("pane.swap", { pane: created.pane, direction: "left" });
          }
          this.treeFocus?.focus();
        });
      }
    }
    cx.notify();
  }

  loadLocalPreview(path, mode, cx) {
    this.preview?.state?.release();
    this.opened = path;
    this.preview = { path, mode: mode ?? this.modeFor(path), text: null, state: null, rows: [], longest: 0, gutter: 4, note: null };
    const context = this.context;
    const base = this.base();
    const on = context?.on;
    cx.spawn(async (cx) => {
      try {
        if (this.preview.mode === "commit") await this.loadCommitDetail(path, base, context);
        else if (this.preview.mode === "commit-diff") await this.loadCommitFileDiff(path, this.previewSource?.commitHash, base, context);
        else if (this.preview.mode === "preview") await this.loadPreview(path, base, on, context, cx);
        else if (this.preview.mode === "edit") await this.loadEdit(path, base, on, context);
        else await this.loadDiff(path, base, context);
      } catch (e) {
        if (this.preview?.path === path && this.current(context)) this.preview.note = `Unable to load: ${e}`;
      }
      cx.notify();
    });
    cx.notify();
  }

  closeFile() {
    this.preview?.state?.release();
    this.preview = null;
    this.opened = null;
  }

  setMode(mode, cx) {
    if (!this.preview) return;
    this.modes[extOf(this.preview.path)] = mode;
    this.openFile(this.preview.path, mode, cx);
  }

  async loadPreview(path, base, on, context, cx) {
    if (isImage(path)) {
      await this.loadImagePreview(path, base, on, context);
      return;
    }
    if (isPdf(path)) {
      await this.loadPdfPreview(path, base, on, context);
      return;
    }
    if (isXlsx(path)) {
      await this.loadXlsxPreview(path, base, on, context);
      return;
    }
    if (isDocx(path)) {
      await this.loadDocxPreview(path, base, on, context);
      return;
    }
    const text = await readTextFile(`${base}/${path}`, { on });
    if (this.preview?.path !== path || !this.current(context)) return;
    if (text === null) {
      this.preview.note = "File not found or unreadable";
      return;
    }
    if (text.includes("\0")) {
      this.preview.note = "Binary file, no text preview";
      return;
    }
    if (isDelimited(path)) {
      this.preview.table = parseDelimited(text, delimiterOf(path));
      return;
    }
    const body = text.length > TEXT_CAP ? `${text.slice(0, TEXT_CAP)}\n\n… (file truncated)` : text;
    if (isMarkdown(path)) {
      this.preview.text = body;
      this.preview.segments = splitMermaid(body);
      if (this.preview.segments.some((segment) => segment.kind === "mermaid")) {
        if (this.mmdc === true) this.autoRenderDiagrams(cx);
        else this.checkMmdc(cx);
      }
      return;
    }
    const t = theme();
    const ext = extOf(path);
    this.preview.state = EditorState.new({
      language: LANG[ext] ?? ext,
      readonly: true,
      value: body,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
    });
  }

  async loadImagePreview(path, base, on, context) {
    if (on) {
      this.preview.note = "Image preview is currently supported for local files only.";
      return;
    }
    const fullPath = `${base}/${path}`;
    const ext = extOf(path) || "png";
    const st = await exec("stat", ["-f", "%z:%m", fullPath]).catch(() => null);
    if (this.preview?.path !== path || !this.current(context)) return;
    if (st?.code !== 0) {
      this.preview.note = "Image file not found or unreadable.";
      return;
    }
    const [bytesStr] = st.stdout.trim().split(":");
    const bytes = Number(bytesStr) || 0;
    const key = pdfCacheKey(fullPath, st.stdout.trim());
    const cacheDir = `${appHome()}/${IMAGE_CACHE_DIR}`;
    const cacheFile = `${cacheDir}/${key}.${ext}`;
    await exec("sh", ["-c", 'mkdir -p "$1" && [ -f "$3" ] || ln -sf "$2" "$3"', "img", cacheDir, fullPath, cacheFile]);
    let w = null;
    let h = null;
    if (ext === "svg") {
      const svgText = await this.readLocalLarge(fullPath);
      const vb = svgText?.match(/viewBox=["']([-\d.\s,]+)["']/i)?.[1]?.trim().split(/[\s,]+/).map(Number);
      if (vb?.length === 4 && vb[2] > 0 && vb[3] > 0) {
        w = Math.round(vb[2]);
        h = Math.round(vb[3]);
      }
    } else if (window()?.platform === "macos") {
      const info = await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", fullPath]).catch(() => null);
      if (info?.code === 0) {
        const mw = info.stdout.match(/pixelWidth:\s*(\d+)/);
        const mh = info.stdout.match(/pixelHeight:\s*(\d+)/);
        if (mw && mh) {
          w = Number(mw[1]);
          h = Number(mh[1]);
        }
      }
    }
    if (this.preview?.path !== path || !this.current(context)) return;
    this.imgZoom = 1;
    this.imgFit = false;
    this.preview.img = { src: `${IMAGE_CACHE_DIR}/${key}.${ext}`, bytes, w, h, ext };
  }

  async readLocalLarge(filePath) {
    const r = await exec("cat", [filePath]).catch(() => null);
    return r?.code === 0 ? r.stdout : null;
  }

  async loadPdfPreview(path, base, on, context) {
    if (on) {
      this.preview.note = "PDF preview is currently supported for local files only.";
      return;
    }
    if (window()?.platform !== "macos") {
      this.preview.note = "PDF preview requires macOS PDFKit.";
      return;
    }
    const fullPath = `${base}/${path}`;
    const st = await exec("stat", ["-f", "%z:%m", fullPath]).catch(() => null);
    if (this.preview?.path !== path || !this.current(context)) return;
    if (st?.code !== 0) {
      this.preview.note = "PDF file not found or unreadable.";
      return;
    }
    const key = pdfCacheKey(fullPath, st.stdout.trim());
    const outDir = `${appHome()}/${PDF_CACHE_DIR}/${key}`;
    let metaText = await this.readLocalLarge(`${outDir}/meta.json`);
    let meta = null;
    if (metaText !== null) {
      try {
        const parsed = JSON.parse(metaText);
        if (parsed?.v === 3) meta = parsed;
      } catch {
        meta = null;
      }
    }
    if (!meta) {
      const script = `${appHome()}/mods/multi-repo-explorer/lib/pdf-render.swift`;
      const r = await exec("swift", [script, fullPath, outDir, "30", "1"], { timeout: 60000 });
      if (this.preview?.path !== path || !this.current(context)) return;
      if (r.code !== 0) {
        this.preview.note = `Unable to render PDF: ${String(r.stderr || r.stdout || `exit ${r.code}`).trim()}`;
        return;
      }
      meta = JSON.parse(r.stdout);
    }
    if (this.preview?.path !== path || !this.current(context)) return;
    this.preview.pdf = {
      key,
      fullPath,
      outDir,
      total: meta.total ?? 0,
      rendered: meta.rendered ?? 0,
      pages: meta.pages ?? [],
      texts: meta.texts ?? [],
      loadingMore: false,
    };
    this.ensurePdfSearch();
  }

  async loadXlsxPreview(path, base, on, context) {
    if (on) {
      this.preview.note = "XLSX preview is currently supported for local files only.";
      return;
    }
    const fullPath = `${base}/${path}`;
    const st = await exec("stat", ["-f", "%z:%m", fullPath]).catch(() => null);
    if (this.preview?.path !== path || !this.current(context)) return;
    if (st?.code !== 0) {
      this.preview.note = "XLSX file not found or unreadable.";
      return;
    }
    const key = pdfCacheKey(fullPath, st.stdout.trim());
    const outFile = `${appHome()}/${OFFICE_CACHE_DIR}/${key}.json`;
    let raw = await this.readLocalLarge(outFile);
    if (raw === null) {
      const script = `${appHome()}/mods/multi-repo-explorer/lib/office-extract.py`;
      const r = await exec("python3", [script, "xlsx", fullPath, outFile, "500"], { timeout: 60000 });
      if (this.preview?.path !== path || !this.current(context)) return;
      if (r.code !== 0) {
        this.preview.note = `Unable to read XLSX: ${String(r.stderr || r.stdout || `exit ${r.code}`).trim()}`;
        return;
      }
      raw = await this.readLocalLarge(outFile);
    }
    const parsed = JSON.parse(raw || "{}");
    const sheets = Array.isArray(parsed.sheets) ? parsed.sheets : [];
    if (!sheets.length) {
      this.preview.note = "Workbook contains no readable sheets.";
      return;
    }
    this.preview.xlsx = { sheets, active: 0 };
  }

  async loadDocxPreview(path, base, on, context) {
    if (on) {
      this.preview.note = "DOCX preview is currently supported for local files only.";
      return;
    }
    const fullPath = `${base}/${path}`;
    const st = await exec("stat", ["-f", "%z:%m", fullPath]).catch(() => null);
    if (this.preview?.path !== path || !this.current(context)) return;
    if (st?.code !== 0) {
      this.preview.note = "DOCX file not found or unreadable.";
      return;
    }
    const key = pdfCacheKey(fullPath, st.stdout.trim());
    const outFile = `${appHome()}/${OFFICE_CACHE_DIR}/${key}.md`;
    let md = await this.readLocalLarge(outFile);
    if (md === null) {
      const script = `${appHome()}/mods/multi-repo-explorer/lib/office-extract.py`;
      const r = await exec("python3", [script, "docx", fullPath, outFile], { timeout: 60000 });
      if (this.preview?.path !== path || !this.current(context)) return;
      if (r.code !== 0) {
        this.preview.note = `Unable to read DOCX: ${String(r.stderr || r.stdout || `exit ${r.code}`).trim()}`;
        return;
      }
      md = await this.readLocalLarge(outFile);
    }
    if (this.preview?.path !== path || !this.current(context)) return;
    const body = md && md.trim() ? md : "_(Empty document)_";
    this.preview.text = body;
    this.preview.segments = [{ kind: "text", text: body }];
  }

  loadMorePdf(count, cx, targetPage = null) {
    const pdf = this.preview?.pdf;
    if (!pdf || pdf.loadingMore || pdf.rendered >= pdf.total) return;
    const startPage = pdf.rendered + 1;
    const batch = targetPage ? Math.max(count, targetPage - pdf.rendered) : count;
    const context = this.context;
    const path = this.preview.path;
    pdf.loadingMore = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const script = `${appHome()}/mods/multi-repo-explorer/lib/pdf-render.swift`;
        const r = await exec("swift", [script, pdf.fullPath, pdf.outDir, String(batch), String(startPage)], { timeout: 120000 });
        if (this.preview?.path !== path || !this.current(context)) return;
        if (r.code === 0) {
          const meta = JSON.parse(r.stdout);
          this.preview.pdf = {
            ...pdf,
            total: meta.total ?? pdf.total,
            rendered: meta.rendered ?? pdf.rendered,
            pages: meta.pages ?? pdf.pages,
            texts: meta.texts ?? pdf.texts,
            loadingMore: false,
          };
          if (targetPage && this.pdfSearch) {
            this.pdfSearch.scroll.scroll_to_item(targetPage - 1);
          }
        } else {
          pdf.loadingMore = false;
          notify({ title: "PDF render failed", body: String(r.stderr || r.stdout).trim(), level: "error" });
        }
      } catch (e) {
        if (this.preview?.pdf) this.preview.pdf.loadingMore = false;
        notify({ title: "PDF render failed", body: String(e?.message ?? e), level: "error" });
      }
      cx.notify();
    });
  }

  ensurePdfSearch() {
    if (this.pdfSearch) return this.pdfSearch;
    const inputState = InputState.new({ placeholder: "Search PDF…" });
    const search = {
      inputState,
      query: "",
      activeMatch: 0,
      scroll: ScrollHandle.new(),
      step: (delta, pageIndices, cx) => {
        if (!pageIndices.length) return;
        search.activeMatch = (search.activeMatch + delta + pageIndices.length) % pageIndices.length;
        const pageIdx = pageIndices[search.activeMatch];
        const pdf = this.preview?.pdf;
        if (pdf && pageIdx >= pdf.rendered) {
          this.loadMorePdf(30, cx, pageIdx + 1);
        } else {
          search.scroll.scroll_to_item(pageIdx);
        }
        cx.notify();
      },
      clear: (cx) => {
        inputState.set_value("");
        search.query = "";
        search.activeMatch = 0;
        cx.notify();
      },
    };
    inputState.on("change", (_e, cx) => {
      search.query = inputState.value();
      search.activeMatch = 0;
      cx.notify();
    });
    inputState.on("submit", (_e, cx) => {
      const pdf = this.preview?.pdf;
      if (!pdf) return;
      const q = inputState.value().trim().toLowerCase();
      if (!q) return;
      const texts = Array.isArray(pdf.texts) && pdf.texts.length ? pdf.texts : (pdf.pages ?? []).map((pg) => String(pg.text ?? ""));
      const matches = texts
        .map((txt, idx) => (String(txt ?? "").toLowerCase().includes(q) ? idx : -1))
        .filter((idx) => idx >= 0);
      if (matches.length) search.step(1, matches, cx);
    });
    this.pdfSearch = search;
    return search;
  }

  async loadEdit(path, base, on, context) {
    if (on) {
      this.preview.note = "Editing remote files is not supported yet.";
      return;
    }
    const text = await readTextFile(`${base}/${path}`);
    if (this.preview?.path !== path || !this.current(context)) return;
    if (text === null) {
      this.preview.note = "File not found or unreadable";
      return;
    }
    if (text.includes("\0")) {
      this.preview.note = "Binary file, cannot edit as text";
      return;
    }
    const t = theme();
    const ext = extOf(path);
    this.preview.rawText = text;
    this.preview.saving = false;
    this.preview.state = EditorState.new({
      language: LANG[ext] ?? ext,
      readonly: false,
      value: text,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
    });
  }

  saveEdit(cx) {
    const p = this.preview;
    if (!p || p.mode !== "edit" || !p.state || p.saving) return;
    const context = this.context;
    const base = this.base();
    if (!base || context?.on) return;
    const fullPath = `${base}/${p.path}`;
    const updated = p.state.value();
    p.saving = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await writeTextFile(fullPath, updated, p.rawText ?? null);
        if (this.preview?.path === p.path && this.current(context)) {
          this.preview.rawText = updated;
          this.preview.saving = false;
          this.modes[extOf(p.path)] = "preview";
          notify({ title: "Saved", body: p.path, level: "success", timeout: 2000 });
          this.loadLocalPreview(p.path, "preview", cx);
        }
      } catch (e) {
        if (this.preview?.path === p.path && this.current(context)) {
          this.preview.saving = false;
          notify({ title: "Save failed", body: String(e?.message ?? e), level: "error" });
        }
      }
      cx.notify();
    });
  }

  async scanChildRepos(context) {
    // Generic pruned scan: works for any workspace layout and stays fast on large trees.
    const script = [
      'find "$1" -maxdepth 5',
      '\\( -name node_modules -o -name .scratch -o -name vendor -o -name .next -o -name dist -o -name .venv \\) -prune',
      '-o -name .git -print -prune 2>/dev/null | sort',
    ].join(" ");
    const found = await exec("sh", ["-c", script, "scan", context.cwd], { on: context.on }).catch(() => null);
    if (!found || found.code !== 0) return [];
    const roots = found.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((gitPath) => gitPath.replace(/\/\.git\/?$/, ""));
    const results = [];
    const allRepos = [];
    const BATCH = 6;
    for (let i = 0; i < roots.length; i += BATCH) {
      if (!this.current(context)) return results;
      const chunk = roots.slice(i, i + BATCH);
      const scanned = await Promise.all(
        chunk.map(async (root) => {
          const [statusRes, branchRes] = await Promise.all([
            exec("git", [...READ, "status", "--porcelain=v1", "-z", "--untracked-files=normal"], { cwd: root, on: context.on }).catch(() => null),
            exec("git", [...READ, "rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, on: context.on }).catch(() => null),
          ]);
          const rel = root.startsWith(`${context.cwd}/`) ? root.slice(context.cwd.length + 1) : root;
          const branch = branchRes?.code === 0 ? branchRes.stdout.trim() : "HEAD";
          allRepos.push({ root, rel, name: baseName(root), branch });
          if (!statusRes || statusRes.code !== 0) return null;
          const entries = parsePorcelain(statusRes.stdout);
          if (!entries.size) return null;
          const files = [...entries.entries()].map(([path, xy]) => ({
            path,
            status: xy === "??" ? "?" : markOf(xy),
            staged: xy !== "??" && xy[0] !== " " && xy[0] !== "!",
          }));
          return { root, rel, name: baseName(root), branch, files };
        }),
      );
      for (const item of scanned) {
        if (!item) continue;
        if (!this.repoCommits.has(item.root)) {
          this.repoCommits.set(item.root, {
            input: InputState.new({ placeholder: `Message (⌘Enter to commit on "${item.branch}")` }),
            busy: false,
            error: null,
            menuOpen: false,
          });
        }
        results.push(item);
      }
    }
    allRepos.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    this.graphRepos = allRepos;
    return results;
  }

  activeGraphRepo() {
    if (this.root) return this.root;
    if (this.graph?.repoRoot) return this.graph.repoRoot;
    return this.multiRepos?.[0]?.root ?? this.graphRepos?.[0]?.root ?? null;
  }

  loadGraph(cx, resetLimit = false) {
    const repoRoot = this.activeGraphRepo();
    const g = this.graph;
    if (!g || !repoRoot) return;
    if (resetLimit) g.limit = DEFAULT_GRAPH_LIMIT;
    g.repoRoot = repoRoot;
    g.loading = true;
    g.error = null;
    const context = this.context;
    const on = context?.on ?? null;
    const limit = g.limit;
    cx.spawn(async (cx) => {
      try {
        const res = await exec(
          "git",
          ["-C", repoRoot, ...READ, "log", "--all", "--topo-order", "--decorate=short", "-n", String(limit + 1), `--format=${GRAPH_LOG_FORMAT}`],
          { on },
        ).catch((e) => ({ code: 1, stderr: String(e) }));
        if (this.graph.repoRoot !== repoRoot) return;
        if (!res || res.code !== 0) {
          this.graph.error = String(res?.stderr || "Unable to read git log").trim();
          this.graph.commits = [];
          this.graph.hasMore = false;
        } else {
          const parsed = parseGraphLog(res.stdout);
          this.graph.hasMore = parsed.commits.length > limit;
          this.graph.commits = parsed.commits.slice(0, limit);
          this.graph.maxLanes = parsed.maxLanes;
        }
      } finally {
        if (this.graph.repoRoot === repoRoot) this.graph.loading = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  runGraphGitOp(op, cx) {
    const repoRoot = this.activeGraphRepo();
    if (!repoRoot || this.graph.busyOp) return;
    const args = op === "fetch"
      ? ["-C", repoRoot, "fetch", "--all", "--prune"]
      : op === "pull"
        ? ["-C", repoRoot, "pull", "--ff-only"]
        : ["-C", repoRoot, "push"];
    const label = op === "fetch" ? "Fetch" : op === "pull" ? "Pull" : "Push";
    this.graph.busyOp = op;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await exec("git", args, { on: this.context?.on ?? null, timeout: 60000 }).catch((e) => ({ code: 1, stderr: String(e) }));
        if (res?.code === 0) {
          const msg = String(res.stdout || res.stderr || "Done").trim().split("\n").pop() || "Done";
          notify({ title: `${label} OK (${baseName(repoRoot)})`, body: msg.slice(0, 140), level: "success", timeout: 2600 });
          this.loadGraph(cx, false);
          this.refresh(cx, true);
        } else {
          const err = String(res?.stderr || res?.stdout || `exit ${res?.code}`).trim();
          notify({ title: `${label} failed (${baseName(repoRoot)})`, body: err.slice(0, 220), level: "error", timeout: 4500 });
        }
      } finally {
        this.graph.busyOp = null;
        cx.notify();
      }
    });
  }

  openPreviewPayload(payload, cx) {
    setShared(PREVIEW_KEY, payload);
    const activeTab = (spaces().find((s) => s.active)?.tabs ?? []).find((tab) => tab.active)?.id;
    const activePane = activeTab ? panes().find((p) => p.tab === activeTab && p.focused)?.pane : null;
    const existing = activeTab ? panes().find((p) => p.tab === activeTab && p.mod === "multi-repo-explorer") : null;
    if (existing) {
      setShared(PREVIEW_KEY, payload);
    } else {
      run("pane.split", {
        direction: "right",
        mod: "multi-repo-explorer",
        props: { panel: "preview", ...payload },
      });
      if (activeTab) {
        cx.timer.after(80, () => {
          const created = panes().find((p) => p.tab === activeTab && p.mod === "multi-repo-explorer");
          if (created) {
            if (activePane) run("pane.swap", { pane: created.pane, target: activePane });
            else run("pane.swap", { pane: created.pane, direction: "left" });
          }
        });
      }
    }
    cx.notify();
  }

  openCommit(commit, cx) {
    const repoRoot = this.activeGraphRepo();
    if (!repoRoot || !commit?.hash) return;
    this.graph.selectedHash = commit.hash;
    this.openPreviewPayload({
      path: commit.hash,
      base: repoRoot,
      on: this.context?.on ?? null,
      mode: "commit",
      sourceTab: "changes",
      commitHash: commit.hash,
      seq: Date.now(),
    }, cx);
  }

  async loadCommitDetail(hash, base, context) {
    const on = context?.on ?? null;
    const [showRes, remoteRes] = await Promise.all([
      exec("git", ["-C", base, ...READ, "show", "--numstat", `--format=${COMMIT_DETAIL_FORMAT}`, hash], { on }).catch(() => null),
      exec("git", ["-C", base, ...READ, "remote", "get-url", "origin"], { on }).catch(() => null),
    ]);
    if (this.preview?.path !== hash || !this.current(context)) return;
    if (!showRes || showRes.code !== 0) {
      this.preview.note = String(showRes?.stderr || "Unable to load commit details.").trim();
      return;
    }
    const detail = parseCommitDetail(showRes.stdout);
    if (!detail) {
      this.preview.note = "Unable to parse commit details.";
      return;
    }
    this.preview.commit = detail;
    this.preview.remoteUrl = remoteRes?.code === 0 ? remoteRes.stdout.trim() : "";
  }

  async loadCommitFileDiff(filePath, hash, base, context) {
    if (!hash) {
      this.preview.note = "Missing commit hash.";
      return;
    }
    const r = await exec(
      "git",
      ["-C", base, ...READ, "show", "--no-ext-diff", "--no-textconv", "--no-color", "--pretty=format:", hash, "--", filePath],
      { on: context?.on ?? null },
    ).catch((e) => ({ code: 1, stderr: String(e) }));
    if (this.preview?.path !== filePath || !this.current(context)) return;
    if (!r || r.code !== 0) {
      this.preview.note = String(r?.stderr || "Unable to load commit diff.").trim();
      return;
    }
    const all = r.stdout.replace(/\n$/, "").split("\n");
    const first = all.findIndex((line) => line.startsWith("@@"));
    const lines = first < 0 ? ["No text diff"] : all.slice(first);
    const rows = diffRows(
      lines.slice(0, DIFF_LINES).map((line) => (line.length > DIFF_WIDTH ? `${line.slice(0, DIFF_WIDTH)}… (line truncated)` : line)),
    );
    this.preview.rows = rows;
    this.preview.longest = Math.max(0, ...rows.map((row) => displayColumns(row.text)));
    this.preview.gutter = Math.max(4, String(Math.max(0, ...rows.map((row) => row.number ?? 0))).length);
  }

  stageFile(repoRoot, filePath, currentlyStaged, cx) {
    if (!repoRoot || !filePath) return;
    const args = currentlyStaged
      ? ["-C", repoRoot, "restore", "--staged", "--", filePath]
      : ["-C", repoRoot, "add", "--", filePath];
    cx.spawn(async (cx) => {
      const res = await exec("git", args, { on: this.context?.on ?? null }).catch((e) => ({ code: 1, stderr: String(e) }));
      if (res?.code !== 0) {
        notify({ title: "Stage failed", body: String(res?.stderr || res?.stdout || "git error").trim().slice(0, 180), level: "error" });
        return;
      }
      const st = this.repoCommits.get(repoRoot);
      if (st) st.error = null;
      this.refresh(cx, true);
    });
  }

  stageAll(repoRoot, cx) {
    const st = this.repoCommits.get(repoRoot);
    if (!repoRoot || st?.busy) return;
    if (st) st.menuOpen = false;
    cx.spawn(async (cx) => {
      const res = await exec("git", ["-C", repoRoot, "add", "-A"], { on: this.context?.on ?? null }).catch((e) => ({ code: 1, stderr: String(e) }));
      if (res?.code !== 0) {
        notify({ title: "Stage All failed", body: String(res?.stderr || res?.stdout || "git error").trim().slice(0, 180), level: "error" });
        return;
      }
      if (st) st.error = null;
      this.refresh(cx, true);
    });
  }

  unstageAll(repoRoot, cx) {
    const st = this.repoCommits.get(repoRoot);
    if (!repoRoot || st?.busy) return;
    if (st) st.menuOpen = false;
    cx.spawn(async (cx) => {
      const res = await exec("git", ["-C", repoRoot, "restore", "--staged", "."], { on: this.context?.on ?? null }).catch((e) => ({ code: 1, stderr: String(e) }));
      if (res?.code !== 0) {
        notify({ title: "Unstage failed", body: String(res?.stderr || res?.stdout || "git error").trim().slice(0, 180), level: "error" });
        return;
      }
      if (st) st.error = null;
      this.refresh(cx, true);
    });
  }

  commitRepo(repoRoot, cx) {
    const st = this.repoCommits.get(repoRoot);
    if (!repoRoot || !st || st.busy) return;
    const msg = String(st.input?.value?.() ?? "").trim();
    if (!msg) {
      st.error = "Enter a commit message.";
      cx.notify();
      return;
    }
    const repoObj = (this.multiRepos ?? []).find((r) => r.root === repoRoot);
    const stagedCount = repoObj ? repoObj.files.filter((f) => f.staged).length : 0;
    if (!this.root && stagedCount === 0) {
      st.error = "No staged files. Click + or ⌄ Stage All first.";
      cx.notify();
      return;
    }
    st.busy = true;
    st.error = null;
    st.menuOpen = false;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await exec("git", ["-C", repoRoot, "commit", "-m", msg], { on: this.context?.on ?? null }).catch((e) => ({ code: 1, stderr: String(e) }));
        if (res?.code === 0) {
          st.input?.set_value?.("");
          notify({ title: `Committed (${baseName(repoRoot)})`, body: msg.slice(0, 120), level: "success", timeout: 2600 });
          this.refresh(cx, true);
          if (this.graph?.open) {
            this.graph.repoRoot = repoRoot;
            this.loadGraph(cx, true);
          }
        } else {
          const err = String(res?.stderr || res?.stdout || `exit ${res?.code}`).trim();
          st.error = err.split("\n")[0] || "Commit failed";
          notify({ title: `Commit failed (${baseName(repoRoot)})`, body: err.slice(0, 220), level: "error", timeout: 4500 });
        }
      } finally {
        st.busy = false;
        cx.notify();
      }
    });
  }

  renderGraph(t) {
    const repoRoot = this.activeGraphRepo();
    const repos = this.root
      ? [{ root: this.root, rel: baseName(this.root), name: baseName(this.root), branch: this.changes.label ?? "" }]
      : (this.graphRepos?.length ? this.graphRepos : (this.multiRepos ?? []));
    const repoObj = repos.find((r) => r.root === repoRoot) ?? null;
    const repoName = repoObj?.name ?? (repoRoot ? baseName(repoRoot) : "");
    return graphSection(
      {
        ...this.graph,
        repoRoot,
        repoName,
        repos,
      },
      t,
      {
        onToggle: (cx) => {
          this.graph.open = !this.graph.open;
          if (this.graph.open && !this.graph.commits.length) this.loadGraph(cx, false);
          else cx.notify();
        },
        onTogglePicker: (cx) => {
          this.graph.pickerOpen = !this.graph.pickerOpen;
          cx.notify();
        },
        onSelectRepo: (root, cx) => {
          this.graph.pickerOpen = false;
          this.graph.repoRoot = root;
          this.graph.selectedHash = null;
          this.loadGraph(cx, true);
        },
        onSelectCommit: (commit, cx) => this.openCommit(commit, cx),
        onLoadMore: (cx) => {
          this.graph.limit += DEFAULT_GRAPH_LIMIT;
          this.loadGraph(cx, false);
        },
        onRefresh: (cx) => this.loadGraph(cx, false),
        onGitOp: (op, cx) => this.runGraphGitOp(op, cx),
        onResizeStart: (e, cx) => {
          this.graph.resizing = true;
          this.graphResize = { active: true, startY: e.position?.y ?? 0, startH: this.graph.height ?? 280 };
          cx.notify();
        },
      },
    );
  }

  openRepoFile(repo, file, cx) {
    const payload = {
      path: file.path,
      base: repo.root,
      on: this.context?.on ?? null,
      mode: "diff",
      sourceTab: "files",
      diffRef: null,
      untracked: file.status === "?" || file.status === "U",
      dirty: true,
      seq: Date.now(),
    };
    this.opened = `${repo.root}/${file.path}`;
    setShared(PREVIEW_KEY, payload);
    const activeTab = (spaces().find((s) => s.active)?.tabs ?? []).find((tab) => tab.active)?.id;
    const activePane = activeTab ? panes().find((p) => p.tab === activeTab && p.focused)?.pane : null;
    const existing = activeTab ? panes().find((p) => p.tab === activeTab && p.mod === "multi-repo-explorer") : null;
    if (existing) {
      // Keep focus on the left Files tree when selecting a file from the explorer
      // so pressing Enter/Return immediately renames it (macOS Finder behavior).
      setShared(PREVIEW_KEY, payload);
    } else {
      run("pane.split", {
        direction: "right",
        mod: "multi-repo-explorer",
        props: { panel: "preview", ...payload },
      });
      if (activeTab) {
        cx.timer.after(80, () => {
          const created = panes().find((p) => p.tab === activeTab && p.mod === "multi-repo-explorer");
          if (created) {
            if (activePane) run("pane.swap", { pane: created.pane, target: activePane });
            else run("pane.swap", { pane: created.pane, direction: "left" });
          }
          this.treeFocus?.focus();
        });
      }
    }
    cx.notify();
  }

  async loadDiff(path, base, context) {
    const on = context?.on;
    let lines;
    const fullPath = `${base}/${path}`;
    const lastSlash = fullPath.lastIndexOf("/");
    const fileDir = lastSlash > 0 ? fullPath.slice(0, lastSlash) : base;
    const top = await exec("git", ["-C", fileDir, "rev-parse", "--show-toplevel"], { on }).catch(() => null);
    if (top?.code !== 0 || !top?.stdout?.trim()) {
      if (this.preview?.path === path && this.current(context)) {
        this.preview.note = "Not inside a git repository (no HEAD to diff against).";
      }
      return;
    }
    const repoRoot = top.stdout.trim();
    const relPath = fullPath.startsWith(`${repoRoot}/`) ? fullPath.slice(repoRoot.length + 1) : path;
    const sourceTab = this.tab === "preview" ? (this.previewSource?.sourceTab ?? "files") : this.tab;
    const isUntracked = this.tab === "preview"
      ? Boolean(this.previewSource?.untracked)
      : sourceTab === "changes" && (this.changes.files ?? []).find((file) => file.path === path)?.status === "?";
    if (isUntracked) {
      if (isOfficeOrPdf(path)) {
        if (this.preview?.path === path && this.current(context)) {
          this.preview.note = "Binary office/PDF file, no text diff.";
        }
        return;
      }
      const text = await readTextFile(fullPath, { on }).catch(() => null);
      if (text === null || text.includes("\0")) lines = ["Binary file, no text diff"];
      else {
        const body = text.slice(0, TEXT_CAP).replace(/\n$/, "").split("\n").slice(0, DIFF_LINES);
        lines = [`@@ -0,0 +1,${body.length} @@`, ...body.map((line) => `+${line}`)];
      }
    } else {
      const ref = this.tab === "preview" ? this.previewSource?.diffRef : this.changes.ref;
      const against = sourceTab === "changes" && ref ? [ref] : ["HEAD"];
      const r = await exec("git", ["-C", repoRoot, ...READ, "diff", ...against, "--no-ext-diff", "--no-textconv", "--no-color", "--", relPath], {
        on,
      });
      if (r.code !== 0) {
        const err = String(r.stderr ?? "").trim();
        if (/not a git repository|unknown revision|ambiguous argument 'HEAD'|no such object|does not have any commits/i.test(err) || r.code === 128 || r.code === 129) {
          if (this.preview?.path === path && this.current(context)) {
            this.preview.note = "Not inside a git repository (no HEAD to diff against).";
          }
          return;
        }
        throw new Error(err || `git diff exited ${r.code}`);
      }
      const all = r.stdout.replace(/\n$/, "").split("\n");
      const first = all.findIndex((line) => line.startsWith("@@"));
      const cleanFiles = sourceTab === "files" && (this.tab === "preview" ? !this.previewSource?.dirty : !this.marks.has(path));
      if (first < 0) lines = [cleanFiles ? "No uncommitted changes" : "No text diff"];
      else lines = all.slice(first);
    }
    if (this.preview?.path !== path || !this.current(context)) return;
    const rows = diffRows(
      lines.slice(0, DIFF_LINES).map((line) => (line.length > DIFF_WIDTH ? `${line.slice(0, DIFF_WIDTH)}… (line truncated)` : line)),
    );
    this.preview.rows = rows;
    this.preview.longest = Math.max(0, ...rows.map((row) => displayColumns(row.text)));
    this.preview.gutter = Math.max(4, String(Math.max(0, ...rows.map((row) => row.number ?? 0))).length);
  }

  async findMmdc() {
    if (window()?.platform === "windows") {
      const r = await exec("where.exe", ["mmdc"]).catch(() => null);
      if (r?.code === 0) {
        const lines = r.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        const cmd = lines.find((line) => /\.cmd$/i.test(line)) ?? lines.find((line) => /\.exe$/i.test(line)) ?? lines[0];
        if (cmd) return { path: cmd, shell: null };
      }
      const probe = await psRun(
        "$c = @(\"$env:APPDATA\\npm\\mmdc.cmd\", \"$env:USERPROFILE\\.local\\bin\\mmdc.cmd\", \"$env:USERPROFILE\\scoop\\shims\\mmdc.cmd\"); $found = $c | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1; if ($found) { [Console]::Out.Write($found) }",
        null,
      ).catch(() => null);
      const found = probe?.stdout?.trim();
      return found ? { path: found, shell: null } : null;
    }
    const first = (result) =>
      result?.stdout.split("\n").map((line) => line.trim()).find((line) => /(^|[/\\])mmdc(\.cmd)?$/.test(line)) ?? null;
    const found = first(await exec("sh", ["-c", "command -v mmdc"]).catch(() => null));
    if (found) return { path: found, shell: null };
    const nvm = first(await exec("sh", ["-c", 'ls -1 "$HOME"/.nvm/versions/node/*/bin/mmdc 2>/dev/null | tail -n 1']).catch(() => null));
    if (nvm) return { path: nvm, shell: null };
    const shell = (await exec("sh", ["-c", 'printf %s "$SHELL"']).catch(() => null))?.stdout.trim();
    if (!shell) return null;
    const viaShell = first(await exec(shell, ["-ic", "command -v mmdc"], { timeout: 20000 }).catch(() => null));
    return viaShell ? { path: viaShell, shell } : null;
  }

  runMmdc(args, options) {
    const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
    if (!this.mmdcShell) return exec(this.mmdcPath, args, options);
    return exec(this.mmdcShell, ["-ic", [this.mmdcPath, ...args].map(quote).join(" ")], options);
  }

  async checkMmdc(cx) {
    if (this.mmdc === true) return;
    try {
      const use = async (candidate) => {
        this.mmdcPath = candidate.path;
        this.mmdcShell = candidate.shell;
        return (await this.runMmdc(["--version"], { timeout: 20000 }).catch(() => null))?.code === 0;
      };
      const saved = shared(MMDC_KEY);
      let found = saved?.path ? saved : null;
      if (!(found && (await use(found)))) {
        found = await this.findMmdc();
        if (found && (await use(found))) setShared(MMDC_KEY, found);
        else found = null;
      }
      this.mmdcPath = found?.path ?? null;
      this.mmdcShell = found?.shell ?? null;
      this.mmdc = Boolean(found);
      if (this.mmdc) {
        this.mmdcArgs = await this.puppeteerArgs();
        this.autoRenderDiagrams(cx);
      }
    } catch {
      this.mmdc = false;
      this.mmdcPath = null;
      this.mmdcShell = null;
    }
    cx.notify();
  }

  autoRenderDiagrams(cx) {
    if (!this.mmdc || !this.preview?.segments) return;
    for (const segment of this.preview.segments) {
      if (segment.kind !== "mermaid") continue;
      const id = diagramId(segment.code);
      if (!this.diagrams[id]) this.renderDiagram(segment.code, cx, false);
    }
  }

  async puppeteerArgs() {
    const plat = window()?.platform;
    let executablePath = null;
    if (plat === "macos") {
      const chrome = await exec("sh", ["-c", `test -x "${CHROME}"`]).catch(() => null);
      if (chrome?.code === 0) executablePath = CHROME;
    } else if (plat === "windows") {
      const probe = await psRun(
        "$c = @('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',\"$env:LOCALAPPDATA\\Google\\Chrome\\Application\\chrome.exe\",'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe','C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'); $found = $c | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1; if ($found) { [Console]::Out.Write($found) }",
        null,
      ).catch(() => null);
      executablePath = probe?.stdout?.trim() || null;
    }
    if (!executablePath) return [];
    const dir = joinFs(appHome(), DIAGRAM_DIR);
    await fsMkdir(dir, null);
    const path = joinFs(dir, "puppeteer.json");
    await writeTextFile(path, JSON.stringify({ executablePath }), await readTextFile(path));
    return ["-p", "puppeteer.json"];
  }

  async renderDiagram(code, cx, popup = true) {
    const id = diagramId(code);
    const name = `${darkTheme(theme()) ? "dark" : "light"}-${id}`;
    this.diagrams[id] = "rendering";
    cx.notify();
    try {
      const dir = joinFs(appHome(), DIAGRAM_DIR);
      await fsMkdir(dir, null);
      if ((await readTextFile(`${dir}/${name}.svg`)) === null) {
        const write = async (file, text) => writeTextFile(`${dir}/${file}`, text, await readTextFile(`${dir}/${file}`));
        await write(`${name}.mmd`, `${code}\n`);
        await write(`${name}.json`, JSON.stringify(DIAGRAM_CONFIG[name.startsWith("dark") ? "dark" : "light"]));
        const r = await this.runMmdc(
          ["-i", `${name}.mmd`, "-o", `${name}.svg`, "-b", "transparent", "-c", `${name}.json`, ...(this.mmdcArgs ?? [])],
          { cwd: dir, timeout: 60000 },
        );
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "mmdc failed").trim().split("\n").pop());
      }
      const box = viewBoxOf(await readTextFile(`${dir}/${name}.svg`));
      const shown = await this.fitted(name, box.w);
      this.diagramSize[name] = { file: shown.file, w: shown.w, h: shown.h };
      this.diagrams[id] = `done:${name}`;
    } catch (e) {
      this.diagrams[id] = `error:${String(e)}`;
    }
    cx.notify();
    if (popup && String(this.diagrams[id]).startsWith("done:")) this.openDiagram(name);
  }

  async fitted(name, maxWidth) {
    const dir = `${appHome()}/${DIAGRAM_DIR}`;
    const svg = await readTextFile(`${dir}/${name}.svg`);
    if (svg === null) throw new Error("Diagram file not found");
    const box = viewBoxOf(svg);
    const width = Math.max(80, Math.min(box.w, maxWidth));
    const height = Math.max(24, (width * box.h) / box.w);
    const file = `${name}-${Math.round(width)}`;
    await writeTextFile(`${dir}/${file}.svg`, fitSvg(svg, width, height), await readTextFile(`${dir}/${file}.svg`));
    return { file, w: width, h: height };
  }

  openDiagram(name) {
    const box = this.diagramSize[name] ?? { w: 800, h: 500 };
    const width = Math.max(480, Math.min(box.w, 1800, (1100 * box.w) / box.h));
    const height = Math.max(360, (width * box.h) / box.w);
    openOverlay({
      mod: "multi-repo-explorer",
      kind: "window",
      key: `multi-repo-explorer-diagram-${name}`,
      width: Math.round(width + 32),
      height: Math.round(height + 68),
      props: { panel: "diagram", name, maxWidth: Math.round(width) },
    });
  }

  async loadDiagram(cx) {
    try {
      const name = String(props()?.name ?? "");
      this.diagram = await this.fitted(name, Math.max(320, Number(props()?.maxWidth) || 1000));
    } catch (e) {
      this.diagram = { error: String(e) };
    }
    cx.notify();
  }

  diagramWindow(t) {
    const d = this.diagram;
    return v_flex()
      .id("multi-repo-explorer-diagram-window")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .child(
        h_flex()
          .h(36)
          .flex_none()
          .px(12)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child("mermaid diagram · drag title bar to move"))
          .child(
            div()
              .id("multi-repo-explorer-diagram-close")
              .size(20)
              .flex()
              .items_center()
              .justify_center()
              .rounded(4)
              .text_size(14)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click(() => {
                const id = props()?.overlay;
                if (id) closeOverlay(id);
              })
              .child("×"),
          ),
      )
      .child(
        h_flex()
          .flex_1()
          .min_h(0)
          .w_full()
          .p(12)
          .justify_center()
          .items_start()
          .overflow_x_scrollbar()
          .overflow_y_scrollbar()
          .when(!d, (el) => el.child(div().p(12).text_color(t.dim).child("Loading…")))
          .when(Boolean(d?.error), (el) => el.child(div().p(12).text_color(t.ansi1).child(d.error)))
          .when(Boolean(d?.file), (el) => el.child(image(`${DIAGRAM_DIR}/${d.file}.svg`).w(d.w).h(d.h).flex_none())),
      );
  }

  diagramView(id) {
    if (!this.diagramZoom[id]) {
      this.diagramZoom[id] = { scale: 1, x: 0, y: 0, dragging: false, startX: 0, startY: 0, origX: 0, origY: 0 };
    }
    return this.diagramZoom[id];
  }

  zoomDiagram(id, nextScale, anchorX, anchorY, cx) {
    const z = this.diagramView(id);
    const clamped = Math.max(0.3, Math.min(4, nextScale));
    if (Math.abs(clamped - z.scale) < 0.001) return;
    const ratio = clamped / z.scale;
    if (Number.isFinite(anchorX) && Number.isFinite(anchorY)) {
      z.x = anchorX - (anchorX - z.x) * ratio;
      z.y = anchorY - (anchorY - z.y) * ratio;
    }
    z.scale = clamped;
    cx.notify();
  }

  resetDiagram(id, cx) {
    const z = this.diagramView(id);
    z.scale = 1;
    z.x = 0;
    z.y = 0;
    z.dragging = false;
    cx.notify();
  }

  diagramControls(id, t, extra = null) {
    const z = this.diagramView(id);
    const stop = (_e, cx) => cx.stop_propagation();
    const btn = (btnId, label, title, onClick) =>
      div()
        .id(btnId)
        .h(22)
        .min_w(22)
        .px(5)
        .flex()
        .items_center()
        .justify_center()
        .rounded(5)
        .text_size(11)
        .text_color(t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(title)
        .on_mouse_down("left", stop)
        .on_click(onClick)
        .child(label);
    return h_flex()
      .absolute()
      .top(6)
      .right(6)
      .p(2)
      .gap(2)
      .items_center()
      .rounded(6)
      .bg(`${t.popover}dd`)
      .border_1()
      .border_color(t.border)
      .on_mouse_down("left", stop)
      .child(btn(`bfp-zoom-out-${id}`, "−", "Zoom out", (_e, cx) => this.zoomDiagram(id, z.scale / 1.2, null, null, cx)))
      .child(btn(`bfp-zoom-reset-${id}`, `${Math.round(z.scale * 100)}%`, "Reset zoom (double-click)", (_e, cx) => this.resetDiagram(id, cx)))
      .child(btn(`bfp-zoom-in-${id}`, "+", "Zoom in", (_e, cx) => this.zoomDiagram(id, z.scale * 1.2, null, null, cx)))
      .when(Boolean(extra), (el) => el.child(btn(`bfp-zoom-open-${id}`, "↗", "Open in window", extra)));
  }

  interactiveDiagram(id, file, baseW, baseH, height, t, onOpenWindow = null) {
    const z = this.diagramView(id);
    const w = baseW * z.scale;
    const h = baseH * z.scale;
    return div()
      .id(`multi-repo-explorer-diagram-canvas-${id}`)
      .relative()
      .w_full()
      .h(height)
      .flex_none()
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .overflow_hidden()
      .hover((s) => s.border_color(t.muted))
      .on_hover((hovered) => {
        if (hovered) this.overDiagram = id;
        else if (this.overDiagram === id) this.overDiagram = null;
      })
      .tooltip("Pinch to zoom · two-finger swipe or drag to pan · double-click to reset")
      .on_pinch((e, cx) => {
        cx.stop_propagation();
        const factor = Math.max(0.5, Math.min(2, 1 + (e.delta ?? 0)));
        const ax = e.local_position?.x ?? baseW / 2;
        const ay = e.local_position?.y ?? baseH / 2;
        this.zoomDiagram(id, z.scale * factor, ax, ay, cx);
      })
      .on_scroll_wheel((e, cx) => {
        const dx = e.delta?.x ?? (e.delta_lines?.x ?? 0) * 16;
        const dy = e.delta?.y ?? (e.delta_lines?.y ?? 0) * 16;
        if (e.modifiers?.control || e.modifiers?.platform) {
          cx.stop_propagation();
          const factor = Math.exp(-dy * 0.008);
          const ax = e.local_position?.x ?? baseW / 2;
          const ay = e.local_position?.y ?? baseH / 2;
          this.zoomDiagram(id, z.scale * factor, ax, ay, cx);
          return;
        }
        cx.stop_propagation();
        z.x += dx;
        z.y += dy;
        cx.notify();
      })
      .on_mouse_down("left", (e, cx) => {
        if (e.click_count === 2) {
          cx.stop_propagation();
          this.resetDiagram(id, cx);
          return;
        }
        z.dragging = true;
        z.startX = e.position?.x ?? 0;
        z.startY = e.position?.y ?? 0;
        z.origX = z.x;
        z.origY = z.y;
      })
      .on_mouse_move((e, cx) => {
        if (!z.dragging) return;
        if (e.pressed_button && e.pressed_button !== "left") {
          z.dragging = false;
          return;
        }
        z.x = z.origX + ((e.position?.x ?? 0) - z.startX);
        z.y = z.origY + ((e.position?.y ?? 0) - z.startY);
        cx.notify();
      })
      .on_mouse_up("left", () => {
        z.dragging = false;
      })
      .child(
        image(`${DIAGRAM_DIR}/${file}.svg`)
          .absolute()
          .left(8 + z.x)
          .top(8 + z.y)
          .w(w)
          .h(h)
          .flex_none(),
      )
      .child(this.diagramControls(id, t, onOpenWindow));
  }

  diagramBlock(segment, t) {
    const id = diagramId(segment.code);
    const state = this.diagrams[id] ?? "idle";
    const frame = (child) =>
      h_flex()
        .w_full()
        .flex_none()
        .min_h(44)
        .px(10)
        .gap(8)
        .items_center()
        .justify_center()
        .rounded(8)
        .border_1()
        .border_color(t.border)
        .child(child);
    if (state.startsWith("done:")) {
      const name = state.slice(5);
      const shown = this.diagramSize[name] ?? { file: `${name}-320`, w: 320, h: 200 };
      const height = Math.max(160, Math.min(520, shown.h + 16));
      return this.interactiveDiagram(id, shown.file, shown.w, shown.h, height, t, () => this.openDiagram(name));
    }
    if (state === "rendering") return frame(div().text_size(12).text_color(t.dim).child("Rendering…"));
    if (state.startsWith("error:"))
      return frame(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(8)
          .items_center()
          .child(div().flex_1().min_w(0).text_size(12).text_color(t.ansi1).child(state.slice(6)))
          .child(this.action(`multi-repo-explorer-diagram-retry-${id}`, "Retry", (cx) => this.renderDiagram(segment.code, cx))),
      );
    return frame(
      h_flex()
        .flex_1()
        .min_w(0)
        .gap(8)
        .items_center()
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.dim).child("mermaid diagram"))
        .child(this.action(`multi-repo-explorer-diagram-render-${id}`, "Render", (cx) => this.renderDiagram(segment.code, cx))),
    );
  }

  action(id, label, onClick) {
    const t = theme();
    return div()
      .id(id)
      .h(24)
      .px(10)
      .flex_none()
      .flex()
      .items_center()
      .rounded(6)
      .bg(t.selected)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => onClick(cx))
      .child(div().text_size(11.5).text_color(t.foreground).child(label));
  }

  followLink(url, cx) {
    const link = resolveLink(url, this.preview?.path ?? "");
    if (link.kind === "file") this.openFile(link.path, "preview", cx);
    else if (link.kind === "web") openExternal(url);
  }

  pickBase() {
    openOverlay({
      mod: "multi-repo-explorer",
      kind: "popup",
      width: 260,
      height: 320,
      props: { panel: "base", root: this.root, on: this.context?.on ?? null },
    });
  }

  async loadRefs(cx) {
    try {
      const r = await exec(
        "git",
        ["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"],
        { cwd: this.basePick.root ?? undefined, on: this.basePick.on },
      );
      this.basePick.refs = r.code === 0 ? r.stdout.split("\n").filter(Boolean).slice(0, 200) : [];
      if (r.code !== 0) this.basePick.error = r.stderr;
    } catch (e) {
      this.basePick.error = String(e);
    }
    cx.notify();
  }

  chooseBase(ref) {
    const overrides = shared(BASE_KEY) ?? {};
    const key = this.repoKey(this.basePick.root, this.basePick.on);
    if (ref) overrides[key] = ref;
    else delete overrides[key];
    setShared(BASE_KEY, overrides);
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  openFileContextMenu(path, isDir = false, opts = {}) {
    const base = this.context?.cwd;
    if (!base) return;
    const fromChanges = Boolean(opts.fromChanges);
    const fullPath = path ? `${base}/${path}` : base;
    const hasClip = Boolean(shared(CLIPBOARD_KEY)?.fullPath);
    const isRoot = !path;
    const rowsCount = fromChanges ? 4 : (isDir ? 2 : 0) + (hasClip ? 1 : 0) + (isRoot ? 3 : 7);
    const sepCount = fromChanges ? 1 : isRoot ? 1 : (isDir ? 1 : 0) + 2;
    const height = Math.max(42, rowsCount * 31 + sepCount * 9 + 14);
    openOverlay({
      mod: "multi-repo-explorer",
      kind: "popup",
      width: 210,
      height,
      props: { panel: "context", fullPath, relPath: path, base, isDir, fromChanges },
    });
  }

  revealInFiles(relPath, isDir = false) {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
    const clean = String(relPath ?? "").replace(/^\/+|\/+$/g, "");
    if (!clean) return;
    setShared(EXPAND_FOLDER_KEY, { path: clean, isDir: Boolean(isDir), select: true, reveal: true, seq: Date.now() });
    run("layout.select", { stack: "panel-body", child: "files" });
    run("layout.show", { id: "panel" });
  }

  copyItem(fullPath, relPath, isDir) {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
    const name = baseName(fullPath);
    setShared(CLIPBOARD_KEY, { fullPath, relPath, name, isDir: Boolean(isDir) });
    notify({ title: "Copied", body: name, level: "info", timeout: 1600 });
  }

  pasteItem(targetFull, targetRel, isDir, cx) {
    const id = props()?.overlay;
    const src = shared(CLIPBOARD_KEY);
    if (!src?.fullPath) {
      if (id) closeOverlay(id);
      return;
    }
    const destDir = isDir ? targetFull : (parentOf(targetFull) || targetFull);
    const destDirRel = isDir ? targetRel : (targetRel.includes("/") ? targetRel.slice(0, targetRel.lastIndexOf("/")) : "");
    const origName = src.name || baseName(src.fullPath);
    const dot = !src.isDir ? origName.lastIndexOf(".") : -1;
    const stem = dot > 0 ? origName.slice(0, dot) : origName;
    const ext = dot > 0 ? origName.slice(dot) : "";
    const on = this.context?.on ?? null;
    // IMPORTANT: await exec() BEFORE closeOverlay(id) — closing a mod overlay cancels pending calls.
    cx.spawn(async () => {
      try {
        const res = await fsCopyPaste(src.fullPath, destDir, stem, ext, origName, on);
        if (res.code !== 0 || !res.stdout) {
          notify({ title: "Paste failed", body: String(res.stderr || res.stdout || `exit ${res.code}`).trim(), level: "error" });
        } else {
          if (destDirRel) setShared(EXPAND_FOLDER_KEY, { path: destDirRel, seq: Date.now() });
          setShared(TREE_REFRESH_KEY, Date.now());
          notify({ title: "Pasted", body: baseName(res.stdout), level: "success", timeout: 1800 });
        }
      } catch (e) {
        notify({ title: "Paste failed", body: String(e?.message ?? e), level: "error" });
      } finally {
        if (id) closeOverlay(id);
      }
    });
  }

  openCreateDialog(kind, dirFull, dirRel, base) {
    if (this.tab !== "files") {
      const id = props()?.overlay;
      setShared(FORM_REQUEST_KEY, { kind, fullPath: dirFull, relPath: dirRel, base, seq: Date.now() });
      if (id) closeOverlay(id);
      return;
    }
    this.formInput.set_value("");
    this.inlineForm = { kind, fullPath: dirFull, relPath: dirRel, base, name: "", inputState: this.formInput, error: null };
    this.formInput.focus?.();
  }

  submitCreate(cx) {
    const ctx = this.createCtx;
    if (!ctx) return;
    const name = ctx.inputState.value().trim();
    if (isInvalidName(name)) {
      ctx.error = "Enter a valid name (no '/' or '\\').";
      cx.notify();
      return;
    }
    const targetFull = joinFs(ctx.dirFull, name);
    const targetRel = ctx.dirRel ? `${ctx.dirRel}/${name}` : name;
    const on = this.context?.on ?? null;
    cx.spawn(async (cx) => {
      if (ctx.kind === "new-folder") {
        const r = await fsMkdir(targetFull, on).catch((e) => ({ code: 1, stderr: String(e) }));
        if (r.code !== 0) {
          ctx.error = String(r.stderr || r.stdout || "Failed to create folder").trim();
          cx.notify();
          return;
        }
        if (ctx.dirRel) setShared(EXPAND_FOLDER_KEY, { path: ctx.dirRel, seq: Date.now() });
        setShared(TREE_REFRESH_KEY, Date.now());
        notify({ title: "Folder created", body: targetRel, level: "success", timeout: 1800 });
      } else {
        const exists = await fsExists(targetFull, on).catch(() => ({ code: 1 }));
        if (exists?.code === 0) {
          ctx.error = `'${name}' already exists.`;
          cx.notify();
          return;
        }
        const r = await fsCreateFile(targetFull, on).catch((e) => ({ code: 1, stderr: String(e) }));
        if (r.code !== 0) {
          ctx.error = String(r.stderr || r.stdout || "Failed to create file").trim();
          cx.notify();
          return;
        }
        if (ctx.dirRel) setShared(EXPAND_FOLDER_KEY, { path: ctx.dirRel, seq: Date.now() });
        setShared(TREE_REFRESH_KEY, Date.now());
        const openMode = isOfficeOrPdf(targetRel) ? "preview" : "edit";
        const payload = {
          path: targetRel,
          base: ctx.base,
          on: null,
          mode: openMode,
          sourceTab: "files",
          diffRef: null,
          untracked: true,
          dirty: true,
          seq: Date.now(),
        };
        setShared(PREVIEW_KEY, payload);
        const activeTab = (spaces().find((s) => s.active)?.tabs ?? []).find((tab) => tab.active)?.id;
        const activePane = activeTab ? panes().find((p) => p.tab === activeTab && p.focused)?.pane : null;
        const existing = activeTab ? panes().find((p) => p.tab === activeTab && p.mod === "multi-repo-explorer") : null;
        if (!existing) {
          run("pane.split", { direction: "right", mod: "multi-repo-explorer", props: { panel: "preview", ...payload } });
          if (activeTab) {
            cx.timer.after(80, () => {
              const created = panes().find((p) => p.tab === activeTab && p.mod === "multi-repo-explorer");
              if (created) {
                if (activePane) run("pane.swap", { pane: created.pane, target: activePane });
                else run("pane.swap", { pane: created.pane, direction: "left" });
              }
            });
          }
        }
        notify({ title: "File created", body: targetRel, level: "success", timeout: 1800 });
      }
      const id = props()?.overlay;
      if (id) closeOverlay(id);
    });
  }

  closeDialogAndRefocus() {
    setShared(TREE_FOCUS_KEY, Date.now());
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  createDialog(t) {
    const ctx = this.createCtx;
    const isFile = ctx.kind === "new-file";
    const close = () => this.closeDialogAndRefocus();
    return v_flex()
      .id(`bfp-${ctx.kind}-dialog`)
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); close(); }
        else if (e.key === "enter") { cx.stop_propagation(); this.submitCreate(cx); }
      })
      .child(div().text_size(13.5).font_semibold().child(isFile ? "New File" : "New Folder"))
      .child(Input.new(ctx.inputState).h(30).text_size(12.5))
      .when(Boolean(ctx.error), (el) => el.child(div().text_size(11.5).text_color(t.ansi1).child(ctx.error)))
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(
            div().id("bfp-create-cancel").h(28).px(12).flex().items_center().rounded(6)
              .text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(close).child("Cancel"),
          )
          .child(
            div().id("bfp-create-ok").h(28).px(14).flex().items_center().rounded(6)
              .bg(t.accent).text_size(12).font_medium().text_color("#ffffff").cursor_pointer()
              .on_click((_e, cx) => this.submitCreate(cx)).child("Create"),
          ),
      );
  }

  openRenameDialog(fullPath, relPath, base) {
    if (this.tab !== "files") {
      const id = props()?.overlay;
      setShared(FORM_REQUEST_KEY, { kind: "rename", fullPath, relPath, base, seq: Date.now() });
      if (id) closeOverlay(id);
      return;
    }
    const name = baseName(fullPath);
    this.formInput.set_value(name);
    this.inlineForm = { kind: "rename", fullPath, relPath, base, name, inputState: this.formInput, error: null };
    this.formInput.focus?.();
  }

  filesRootOverride() {
    const o = shared(ROOT_KEY);
    return o?.cwd ? o : null;
  }

  setFilesRoot(path, cx) {
    setShared(ROOT_KEY, path ? { cwd: path, seq: Date.now() } : null);
    cx?.notify();
  }

  openFolderPicker(cx) {
    cx.spawn(async (cx) => {
      try {
        const dir = await pickFolder({ prompt: "Open folder in Files" });
        if (dir) this.setFilesRoot(dir, cx);
      } catch (e) {
        notify({ title: "Open Folder failed", body: String(e?.message ?? e), level: "error" });
      }
    });
  }

  openGoToDialog() {
    if (this.tab !== "files") return;
    const current = this.context?.cwd ?? "";
    this.formInput.set_value(current);
    this.inlineForm = { kind: "goto", fullPath: current, relPath: "", base: current, name: "", inputState: this.formInput, error: null };
    this.formInput.focus?.();
  }

  resolveGoToPath(raw) {
    const h = home();
    let p = String(raw ?? "").trim();
    if (p === "~") p = h;
    else if (p.startsWith("~/") || p.startsWith("~\\")) p = `${h}${p.slice(1)}`;
    else if (!/^([\\/]|[A-Za-z]:[\\/]?)/.test(p)) p = `${this.context?.cwd ?? h}/${p}`;
    if (p.startsWith("/")) {
      const out = [];
      for (const s of p.split("/")) {
        if (!s || s === ".") continue;
        if (s === "..") out.pop();
        else out.push(s);
      }
      return `/${out.join("/")}`;
    }
    return p.replace(/[\\/]+$/, "") || p;
  }

  submitGoTo(cx) {
    const ctx = this.inlineForm;
    if (!ctx) return;
    const raw = String(ctx.inputState.value() ?? "").trim();
    if (!raw) {
      this.setFilesRoot(null, cx);
      this.closeInlineForm(cx);
      return;
    }
    const target = this.resolveGoToPath(raw);
    cx.spawn(async (cx) => {
      try {
        await directory(target, null);
      } catch {
        if (this.inlineForm) this.inlineForm.error = `Folder not found: ${target}`;
        cx.notify();
        return;
      }
      this.setFilesRoot(target, cx);
      this.closeInlineForm(cx);
    });
  }

  closeInlineForm(cx) {
    this.inlineForm = null;
    this.treeFocus?.focus();
    cx?.notify();
  }

  submitInlineForm(cx) {
    const ctx = this.inlineForm;
    if (!ctx) return;
    if (ctx.kind === "goto") {
      this.submitGoTo(cx);
      return;
    }
    const val = ctx.inputState.value().trim();
    if (isInvalidName(val)) {
      ctx.error = "Enter a valid name (no '/' or '\\').";
      cx.notify();
      return;
    }
    const on = this.context?.on ?? null;
    if (ctx.kind === "rename") {
      if (val === ctx.name) {
        this.closeInlineForm(cx);
        return;
      }
      const parent = parentOf(ctx.fullPath);
      const newFull = joinFs(parent, val);
      const relSlash = ctx.relPath.lastIndexOf("/");
      const newRel = relSlash >= 0 ? `${ctx.relPath.slice(0, relSlash)}/${val}` : val;
      cx.spawn(async (cx) => {
        const r = await fsMove(ctx.fullPath, newFull, on).catch((e) => ({ code: 1, stderr: String(e) }));
        if (r.code !== 0) {
          if (this.inlineForm) this.inlineForm.error = String(r.stderr || r.stdout || "Rename failed").trim();
          cx.notify();
          return;
        }
        const pv = shared(PREVIEW_KEY);
        if (pv?.base && pv?.path) {
          const pvFull = joinFs(pv.base, pv.path);
          if (pvFull === ctx.fullPath) setShared(PREVIEW_KEY, { ...pv, path: newRel, seq: Date.now() });
          else if (pvFull.startsWith(`${ctx.fullPath}/`)) {
            setShared(PREVIEW_KEY, { ...pv, path: `${newRel}/${pvFull.slice(ctx.fullPath.length + 1)}`, seq: Date.now() });
          }
        }
        if (this.selectedPath === ctx.relPath) this.selectedPath = newRel;
        this.inlineForm = null;
        this.refresh(cx, true);
        notify({ title: "Renamed", body: `${ctx.name} → ${val}`, level: "success", timeout: 2000 });
        this.treeFocus?.focus();
        cx.notify();
      });
      return;
    }
    const targetFull = joinFs(ctx.fullPath, val);
    const targetRel = ctx.relPath ? `${ctx.relPath}/${val}` : val;
    cx.spawn(async (cx) => {
      if (ctx.kind === "new-folder") {
        const r = await fsMkdir(targetFull, on).catch((e) => ({ code: 1, stderr: String(e) }));
        if (r.code !== 0) {
          if (this.inlineForm) this.inlineForm.error = String(r.stderr || r.stdout || "Failed to create folder").trim();
          cx.notify();
          return;
        }
        if (ctx.relPath) this.folders.add(ctx.relPath);
        this.inlineForm = null;
        this.refresh(cx, true);
        notify({ title: "Folder created", body: targetRel, level: "success", timeout: 1800 });
        this.treeFocus?.focus();
        cx.notify();
      } else {
        const exists = await fsExists(targetFull, on).catch(() => ({ code: 1 }));
        if (exists?.code === 0) {
          if (this.inlineForm) this.inlineForm.error = `'${val}' already exists.`;
          cx.notify();
          return;
        }
        const r = await fsCreateFile(targetFull, on).catch((e) => ({ code: 1, stderr: String(e) }));
        if (r.code !== 0) {
          if (this.inlineForm) this.inlineForm.error = String(r.stderr || r.stdout || "Failed to create file").trim();
          cx.notify();
          return;
        }
        if (ctx.relPath) this.folders.add(ctx.relPath);
        this.selectedPath = targetRel;
        this.selectedIsDir = false;
        this.inlineForm = null;
        this.refresh(cx, true);
        const openMode = isOfficeOrPdf(targetRel) ? "preview" : "edit";
        const payload = {
          path: targetRel,
          base: ctx.base,
          on: null,
          mode: openMode,
          sourceTab: "files",
          diffRef: null,
          untracked: true,
          dirty: true,
          seq: Date.now(),
        };
        setShared(PREVIEW_KEY, payload);
        const activeTab = (spaces().find((s) => s.active)?.tabs ?? []).find((tab) => tab.active)?.id;
        const activePane = activeTab ? panes().find((p) => p.tab === activeTab && p.focused)?.pane : null;
        const existing = activeTab ? panes().find((p) => p.tab === activeTab && p.mod === "multi-repo-explorer") : null;
        if (!existing) {
          run("pane.split", { direction: "right", mod: "multi-repo-explorer", props: { panel: "preview", ...payload } });
          if (activeTab) {
            cx.timer.after(80, () => {
              const created = panes().find((p) => p.tab === activeTab && p.mod === "multi-repo-explorer");
              if (created) {
                if (activePane) run("pane.swap", { pane: created.pane, target: activePane });
                else run("pane.swap", { pane: created.pane, direction: "left" });
              }
              this.treeFocus?.focus();
            });
          }
        }
        notify({ title: "File created", body: targetRel, level: "success", timeout: 1800 });
        this.treeFocus?.focus();
        cx.notify();
      }
    });
  }

  inlineFormModal(t) {
    const ctx = this.inlineForm;
    if (!ctx) return null;
    const title = ctx.kind === "goto" ? "Go to folder" : ctx.kind === "rename" ? "Rename" : ctx.kind === "new-file" ? "New File" : "New Folder";
    const okLabel = ctx.kind === "goto" ? "Go" : ctx.kind === "rename" ? "Rename" : "Create";
    const close = (_e, cx) => this.closeInlineForm(cx);
    return div()
      .id("bfp-inline-form-backdrop")
      .absolute()
      .inset_0()
      .flex()
      .items_center()
      .justify_center()
      .p(12)
      .bg("#00000080")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(
        v_flex()
          .id("bfp-inline-form-dialog")
          .w_full()
          .max_w(300)
          .p(14)
          .gap(10)
          .rounded(10)
          .bg(t.popover)
          .border_1()
          .border_color(t.border)
          .text_color(t.foreground)
          .on_key_down((e, cx) => {
            const k = String(e.key ?? "").toLowerCase();
            if (k === "escape") {
              cx.stop_propagation();
              this.closeInlineForm(cx);
            } else if (k === "enter" || k === "return") {
              cx.stop_propagation();
              this.submitInlineForm(cx);
            }
          })
          .child(div().text_size(13).font_semibold().child(title))
          .child(Input.new(ctx.inputState).h(30).text_size(12.5))
          .when(Boolean(ctx.error), (el) => el.child(div().text_size(11.5).text_color(t.ansi1).child(ctx.error)))
          .child(
            h_flex()
              .gap(8)
              .justify_end()
              .child(
                div()
                  .id("bfp-form-cancel")
                  .h(26)
                  .px(10)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .text_size(12)
                  .text_color(t.muted)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click(close)
                  .child("Cancel"),
              )
              .child(
                div()
                  .id("bfp-form-ok")
                  .h(26)
                  .px(12)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .bg(t.accent)
                  .text_size(12)
                  .font_medium()
                  .text_color("#ffffff")
                  .cursor_pointer()
                  .on_click((_e, cx) => this.submitInlineForm(cx))
                  .child(okLabel),
              ),
          ),
      );
  }

  openDeleteDialog(fullPath, relPath, base) {
    // If invoked from a context-menu overlay copy, signal the Files sidebar copy
    // to open the in-tree modal (avoids closeOverlay forcing focus to the terminal pane).
    if (this.tab !== "files") {
      const id = props()?.overlay;
      setShared(DELETE_REQUEST_KEY, { fullPath, relPath, base, seq: Date.now() });
      if (id) closeOverlay(id);
      return;
    }
    this.inlineDelete = {
      fullPath,
      relPath,
      base,
      name: baseName(fullPath),
      activeBtn: "delete",
      error: null,
    };
    this.deleteDialogFocus?.focus();
  }

  closeInlineDelete(cx) {
    this.inlineDelete = null;
    this.treeFocus?.focus();
    cx?.notify();
  }

  confirmInlineDelete(cx) {
    const ctx = this.inlineDelete;
    if (!ctx) return;
    const on = this.context?.on ?? null;
    cx.spawn(async (cx) => {
      const r = await fsDelete(ctx.fullPath, on).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code !== 0) {
        if (this.inlineDelete) this.inlineDelete.error = String(r.stderr || r.stdout || "Delete failed").trim();
        cx.notify();
        return;
      }
      this.pruneFolder(ctx.relPath);
      const pv = shared(PREVIEW_KEY);
      if (pv?.base && pv?.path) {
        const pvFull = joinFs(pv.base, pv.path);
        if (pvFull === ctx.fullPath || pvFull.startsWith(`${ctx.fullPath}/`)) {
          setShared(PREVIEW_KEY, null);
          const pvPane = panes().find((p) => p.mod === "multi-repo-explorer");
          if (pvPane) run("pane.close", { pane: pvPane.pane });
        }
      }
      if (this.selectedPath === ctx.relPath) this.selectedPath = null;
      this.inlineDelete = null;
      this.refresh(cx, true);
      notify({ title: "Deleted", body: ctx.name, level: "success", timeout: 2000 });
      this.treeFocus?.focus();
      cx.notify();
    });
  }

  inlineDeleteModal(t) {
    const ctx = this.inlineDelete;
    if (!ctx) return null;
    const isCancel = ctx.activeBtn === "cancel";
    const isDelete = !isCancel;
    const close = (_e, cx) => this.closeInlineDelete(cx);
    return div()
      .id("bfp-inline-delete-backdrop")
      .absolute()
      .inset_0()
      .flex()
      .items_center()
      .justify_center()
      .p(12)
      .bg("#00000080")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(
        v_flex()
          .id("bfp-delete-dialog")
          .key_context("DeleteDialog")
          .track_focus(this.deleteDialogFocus)
          .tab_stop(false)
          .w_full()
          .max_w(300)
          .p(14)
          .gap(10)
          .rounded(10)
          .bg(t.popover)
          .border_1()
          .border_color(t.border)
          .text_color(t.foreground)
          .on_action("delete-dialog::toggle", (_e, cx) => {
            cx.stop_propagation();
            ctx.activeBtn = isDelete ? "cancel" : "delete";
            this.deleteDialogFocus?.focus();
            cx.notify();
          })
          .on_key_down((e, cx) => {
            const k = String(e.key ?? "").toLowerCase();
            if (k === "escape") {
              cx.stop_propagation();
              this.closeInlineDelete(cx);
            } else if (k === "tab" || k === "left" || k === "right") {
              cx.stop_propagation();
              ctx.activeBtn = isDelete ? "cancel" : "delete";
              this.deleteDialogFocus?.focus();
              cx.notify();
            } else if (k === "enter" || k === "return") {
              cx.stop_propagation();
              if (isCancel) this.closeInlineDelete(cx);
              else this.confirmInlineDelete(cx);
            }
          })
          .child(div().text_size(13).font_semibold().truncate().child(`Delete '${ctx.name}'?`))
          .child(div().text_size(12).text_color(t.muted).child("This cannot be undone."))
          .when(Boolean(ctx.error), (el) => el.child(div().text_size(11.5).text_color(t.ansi1).child(ctx.error)))
          .child(
            h_flex()
              .gap(8)
              .justify_end()
              .child(
                div()
                  .id("bfp-delete-cancel")
                  .h(26)
                  .px(10)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .border_2()
                  .border_color(isCancel ? t.accent : t.border)
                  .text_size(12)
                  .text_color(isCancel ? t.foreground : t.muted)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click(close)
                  .child("Cancel"),
              )
              .child(
                div()
                  .id("bfp-delete-confirm")
                  .h(26)
                  .px(12)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .border_2()
                  .border_color(isDelete ? t.foreground : (t.ansi1 ?? t.blocked))
                  .bg(t.ansi1 ?? t.blocked)
                  .text_size(12)
                  .font_medium()
                  .text_color("#ffffff")
                  .cursor_pointer()
                  .on_click((_e, cx) => this.confirmInlineDelete(cx))
                  .child("Delete"),
              ),
          ),
      );
  }

  submitRename(cx) {
    const ctx = this.renameCtx;
    if (!ctx) return;
    const nextName = ctx.inputState.value().trim();
    if (isInvalidName(nextName)) {
      ctx.error = "Enter a valid file or folder name (no '/' or '\\').";
      cx.notify();
      return;
    }
    if (nextName === ctx.name) {
      const id = props()?.overlay;
      if (id) closeOverlay(id);
      return;
    }
    const parent = parentOf(ctx.fullPath);
    const newFull = joinFs(parent, nextName);
    const relSlash = ctx.relPath.lastIndexOf("/");
    const newRel = relSlash >= 0 ? `${ctx.relPath.slice(0, relSlash)}/${nextName}` : nextName;
    const on = this.context?.on ?? null;
    cx.spawn(async (cx) => {
      const r = await fsMove(ctx.fullPath, newFull, on).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code !== 0) {
        ctx.error = String(r.stderr || r.stdout || "Rename failed").trim();
        cx.notify();
        return;
      }
      setShared(TREE_REFRESH_KEY, Date.now());
      const pv = shared(PREVIEW_KEY);
      if (pv?.base && pv?.path) {
        const pvFull = joinFs(pv.base, pv.path);
        if (pvFull === ctx.fullPath) {
          setShared(PREVIEW_KEY, { ...pv, path: newRel, seq: Date.now() });
        } else if (pvFull.startsWith(`${ctx.fullPath}/`)) {
          const rest = pvFull.slice(ctx.fullPath.length + 1);
          setShared(PREVIEW_KEY, { ...pv, path: `${newRel}/${rest}`, seq: Date.now() });
        }
      }
      notify({ title: "Renamed", body: `${ctx.name} → ${nextName}`, level: "success", timeout: 2000 });
      const id = props()?.overlay;
      if (id) closeOverlay(id);
    });
  }

  confirmDelete(cx) {
    const ctx = this.deleteCtx;
    if (!ctx) return;
    const on = this.context?.on ?? null;
    cx.spawn(async (cx) => {
      const r = await fsDelete(ctx.fullPath, on).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code !== 0) {
        ctx.error = String(r.stderr || r.stdout || "Delete failed").trim();
        cx.notify();
        return;
      }
      setShared(TREE_REFRESH_KEY, Date.now());
      const pv = shared(PREVIEW_KEY);
      if (pv?.base && pv?.path) {
        const pvFull = joinFs(pv.base, pv.path);
        if (pvFull === ctx.fullPath || pvFull.startsWith(`${ctx.fullPath}/`)) {
          setShared(PREVIEW_KEY, null);
          const pvPane = panes().find((p) => p.mod === "multi-repo-explorer");
          if (pvPane) run("pane.close", { pane: pvPane.pane });
        }
      }
      notify({ title: "Deleted", body: ctx.name, level: "success", timeout: 2000 });
      const id = props()?.overlay;
      if (id) closeOverlay(id);
    });
  }

  renameDialog(t) {
    const ctx = this.renameCtx;
    const close = () => this.closeDialogAndRefocus();
    return v_flex()
      .id("bfp-rename-dialog")
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); close(); }
        else if (e.key === "enter") { cx.stop_propagation(); this.submitRename(cx); }
      })
      .child(div().text_size(13.5).font_semibold().child("Rename"))
      .child(Input.new(ctx.inputState).h(30).text_size(12.5))
      .when(Boolean(ctx.error), (el) => el.child(div().text_size(11.5).text_color(t.ansi1).child(ctx.error)))
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(
            div().id("bfp-rename-cancel").h(28).px(12).flex().items_center().rounded(6)
              .text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(close).child("Cancel"),
          )
          .child(
            div().id("bfp-rename-ok").h(28).px(14).flex().items_center().rounded(6)
              .bg(t.accent).text_size(12).font_medium().text_color("#ffffff").cursor_pointer()
              .on_click((_e, cx) => this.submitRename(cx)).child("Rename"),
          ),
      );
  }

  deleteDialog(t) {
    const ctx = this.deleteCtx;
    const isCancel = ctx.activeBtn === "cancel";
    const isDelete = !isCancel;
    const close = () => this.closeDialogAndRefocus();
    return v_flex()
      .id("bfp-delete-dialog")
      .key_context("DeleteDialog")
      .track_focus(ctx.focus)
      .tab_stop(false)
      .size_full()
      .p(16)
      .gap(12)
      .bg(t.popover)
      .text_color(t.foreground)
      .on_action("delete-dialog::toggle", (_e, cx) => {
        cx.stop_propagation();
        ctx.activeBtn = ctx.activeBtn === "cancel" ? "delete" : "cancel";
        ctx.focus.focus();
        cx.notify();
      })
      .on_key_down((e, cx) => {
        const k = String(e.key ?? "").toLowerCase();
        if (k === "escape") {
          cx.stop_propagation();
          close();
        } else if (k === "tab" || k === "left" || k === "right") {
          cx.stop_propagation();
          ctx.activeBtn = isDelete ? "cancel" : "delete";
          ctx.focus.focus();
          cx.notify();
        } else if (k === "enter" || k === "return") {
          cx.stop_propagation();
          if (isCancel) close();
          else this.confirmDelete(cx);
        }
      })
      .child(div().text_size(13.5).font_semibold().child(`Delete '${ctx.name}'?`))
      .child(div().text_size(12.5).text_color(t.muted).child("This cannot be undone."))
      .when(Boolean(ctx.error), (el) => el.child(div().text_size(11.5).text_color(t.ansi1).child(ctx.error)))
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(
            div()
              .id("bfp-delete-cancel")
              .h(28)
              .px(12)
              .flex()
              .items_center()
              .rounded(6)
              .border_2()
              .border_color(isCancel ? t.accent : t.border)
              .text_size(12)
              .text_color(isCancel ? t.foreground : t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(close)
              .child("Cancel"),
          )
          .child(
            div()
              .id("bfp-delete-confirm")
              .h(28)
              .px(14)
              .flex()
              .items_center()
              .rounded(6)
              .border_2()
              .border_color(isDelete ? t.foreground : (t.ansi1 ?? t.blocked))
              .bg(t.ansi1 ?? t.blocked)
              .text_size(12)
              .font_medium()
              .text_color("#ffffff")
              .cursor_pointer()
              .on_click((_e, cx) => this.confirmDelete(cx))
              .child("Delete"),
          ),
      );
  }

  copyToClipboard(text, label) {
    const id = props()?.overlay;
    writeClipboard(text).then((r) => {
      if (r.code === 0) notify({ title: label, body: text, level: "success", timeout: 1800 });
      else notify({ title: "Copy failed", body: String(r.stderr || r.stdout || `exit ${r.code}`).trim(), level: "error" });
    }).catch((e) => {
      notify({ title: "Copy failed", body: String(e?.message ?? e), level: "error" });
    }).finally(() => {
      if (id) closeOverlay(id);
    });
  }

  openInTerminal(fullPath, isDir) {
    const id = props()?.overlay;
    const dir = isDir ? fullPath : (String(fullPath).replace(/[\\/][^\\/]*$/, "") || fullPath);
    try {
      run("tab.new", { folder: dir, name: baseName(dir) || dir });
    } catch (e) {
      notify({ title: "Open in Terminal failed", body: String(e?.message ?? e), level: "error" });
    }
    if (id) closeOverlay(id);
  }

  revealInFinder(fullPath) {
    const id = props()?.overlay;
    const plat = window()?.platform;
    const failLabel = plat === "windows" ? "Open in Explorer failed" : plat === "linux" ? "Open in File Manager failed" : "Open in Finder failed";
    const promise = plat === "windows"
      ? exec("explorer.exe", ["/select," + String(fullPath ?? "").replace(/\//g, "\\")])
      : plat === "linux"
        ? exec("xdg-open", [parentOf(fullPath) || fullPath])
        : exec("open", ["-R", fullPath]);
    promise.then((r) => {
      // explorer.exe often exits with code 1 even when it opens the folder successfully.
      if (plat !== "windows" && r.code !== 0) notify({ title: failLabel, body: String(r.stderr || r.stdout || `exit ${r.code}`).trim(), level: "error" });
    }).catch((e) => {
      notify({ title: failLabel, body: String(e?.message ?? e), level: "error" });
    }).finally(() => {
      if (id) closeOverlay(id);
    });
  }

  fileContextMenu(t) {
    const { fullPath, relPath, base, isDir, fromChanges, fromHeader, focus } = this.ctxMenu ?? {};
    const isRoot = !relPath;
    const clip = shared(CLIPBOARD_KEY);
    const hasClip = Boolean(clip?.fullPath);
    const plat = window()?.platform;
    const revealLabel = plat === "windows" ? "Open in Explorer" : plat === "linux" ? "Open in File Manager" : "Open in Finder";
    const close = () => {
      const id = props()?.overlay;
      if (id) closeOverlay(id);
    };
    const item = (id, label, onClick, danger = false) =>
      h_flex()
        .id(id)
        .h(31)
        .px(8)
        .gap(8)
        .items_center()
        .rounded(7)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(onClick)
        .child(div().flex_1().min_w(0).truncate().text_color(danger ? (t.ansi1 ?? t.blocked) : t.foreground).child(label));
    return v_flex()
      .id("multi-repo-explorer-context")
      .track_focus(focus)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(12.5)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          cx.stop_propagation();
          close();
        }
      })
      .when(Boolean(fromHeader), (el) =>
        el
          .child(item("bfp-ctx-copy-path", "Copy Path", () => this.copyToClipboard(fullPath, "Copied Path")))
          .child(item("bfp-ctx-copy-rel", "Copy Relative Path", () => this.copyToClipboard(relPath, "Copied Relative Path")))
          .child(item("bfp-ctx-reveal", revealLabel, () => this.revealInFinder(fullPath))),
      )
      .when(!fromHeader && Boolean(fromChanges), (el) =>
        el
          .child(item("bfp-ctx-show-files", "Show in Files", () => this.revealInFiles(relPath, isDir)))
          .child(div().mx(7).my(4).h(1).bg(t.border))
          .child(item("bfp-ctx-copy-path", "Copy Path", () => this.copyToClipboard(fullPath, "Copied Path")))
          .child(item("bfp-ctx-copy-rel", "Copy Relative Path", () => this.copyToClipboard(relPath, "Copied Relative Path")))
          .child(item("bfp-ctx-reveal", revealLabel, () => this.revealInFinder(fullPath))),
      )
      .when(!fromHeader && !fromChanges && Boolean(isDir), (el) =>
        el
          .child(item("bfp-ctx-new-file", "New File", () => this.openCreateDialog("new-file", fullPath, relPath, base)))
          .child(item("bfp-ctx-new-folder", "New Folder", () => this.openCreateDialog("new-folder", fullPath, relPath, base))),
      )
      .when(!fromHeader && !fromChanges && Boolean(isDir), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
      .when(!fromHeader && !fromChanges && !isRoot, (el) => el.child(item("bfp-ctx-copy", "Copy", () => this.copyItem(fullPath, relPath, isDir))))
      .when(!fromHeader && !fromChanges && hasClip, (el) => el.child(item("bfp-ctx-paste", "Paste", (_e, cx) => this.pasteItem(fullPath, relPath, isDir, cx))))
      .when(!fromHeader && !fromChanges && isRoot, (el) =>
        el
          .child(item("bfp-ctx-copy-path", "Copy Path", () => this.copyToClipboard(fullPath, "Copied Path")))
          .child(item("bfp-ctx-reveal", revealLabel, () => this.revealInFinder(fullPath)))
          .child(item("bfp-ctx-terminal", "Open in Terminal", () => this.openInTerminal(fullPath, true))),
      )
      .when(!fromHeader && !fromChanges && !isRoot, (el) =>
        el
          .child(div().mx(7).my(4).h(1).bg(t.border))
          .child(item("bfp-ctx-copy-path", "Copy Path", () => this.copyToClipboard(fullPath, "Copied Path")))
          .child(item("bfp-ctx-copy-rel", "Copy Relative Path", () => this.copyToClipboard(relPath, "Copied Relative Path")))
          .child(item("bfp-ctx-reveal", revealLabel, () => this.revealInFinder(fullPath)))
          .child(item("bfp-ctx-terminal", "Open in Terminal", () => this.openInTerminal(fullPath, isDir)))
          .child(div().mx(7).my(4).h(1).bg(t.border))
          .child(item("bfp-ctx-rename", "Rename", () => this.openRenameDialog(fullPath, relPath, base)))
          .child(item("bfp-ctx-delete", "Delete", () => this.openDeleteDialog(fullPath, relPath, base), true)),
      );
  }

  canDropInto(srcRel, destDirRel) {
    if (!srcRel) return false;
    if (destDirRel === srcRel) return false;
    if (destDirRel && destDirRel.startsWith(`${srcRel}/`)) return false;
    const srcParent = srcRel.includes("/") ? srcRel.slice(0, srcRel.lastIndexOf("/")) : "";
    return srcParent !== destDirRel;
  }

  moveItem(srcRel, destDirRel, cx) {
    const base = this.context?.cwd;
    if (!base || !this.canDropInto(srcRel, destDirRel)) return;
    const name = baseName(srcRel);
    const srcFull = joinFs(base, srcRel);
    const destFull = destDirRel ? joinFs(joinFs(base, destDirRel), name) : joinFs(base, name);
    const destRel = destDirRel ? `${destDirRel}/${name}` : name;
    const on = this.context?.on ?? null;
    cx.spawn(async (cx) => {
      const exists = await fsExists(destFull, on).catch(() => ({ code: 1 }));
      if (exists?.code === 0) {
        notify({ title: "Move blocked", body: `'${name}' already exists in target folder.`, level: "warning", timeout: 2400 });
        return;
      }
      const r = await fsMove(srcFull, destFull, on).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code !== 0) {
        notify({ title: "Move failed", body: String(r.stderr || r.stdout || `exit ${r.code}`).trim(), level: "error" });
        return;
      }
      const pv = shared(PREVIEW_KEY);
      if (pv?.base && pv?.path) {
        const pvFull = `${pv.base}/${pv.path}`;
        if (pvFull === srcFull) setShared(PREVIEW_KEY, { ...pv, path: destRel, seq: Date.now() });
        else if (pvFull.startsWith(`${srcFull}/`)) {
          setShared(PREVIEW_KEY, { ...pv, path: `${destRel}/${pvFull.slice(srcFull.length + 1)}`, seq: Date.now() });
        }
      }
      if (this.selectedPath === srcRel) this.selectedPath = destRel;
      if (destDirRel) this.folders.add(destDirRel);
      this.refresh(cx, true);
      notify({ title: "Moved", body: `${name} → ${destDirRel || "/"}`, level: "success", timeout: 1800 });
      this.treeFocus?.focus();
      cx.notify();
    });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const open = this.folders.has(path);
      const mark = this.marks.get(path);
      const isDragSrc = this.drag?.moved && this.drag.src === path;
      const isDropTarget = this.drag?.moved && entry.dir && this.drag.over === path && this.canDropInto(this.drag.src, path);
      out.push(
        h_flex()
          .id(`multi-repo-explorer-file-${path}`)
          .h(26)
          .flex_none()
          .pl(8 + depth * 14)
          .pr(8)
          .gap(6)
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .when(this.opened === path || this.selectedPath === path, (el) => el.bg(t.selected))
          .when(isDragSrc, (el) => el.opacity(0.45))
          .when(isDropTarget, (el) => el.bg(withAlpha(t.accent, "28")).border_1().border_color(t.accent))
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", (e) => {
            this.selectedPath = path;
            this.selectedIsDir = Boolean(entry.dir);
            this.treeFocus?.focus();
            this.drag = { src: path, srcDir: Boolean(entry.dir), over: null, startY: e.position?.y ?? 0, moved: false };
          })
          .on_mouse_move((e, cx) => {
            if (!this.drag?.src) return;
            if (e.pressed_button !== "left") {
              this.drag = { src: null, srcDir: false, over: null, startY: 0, moved: false };
              return;
            }
            const dy = Math.abs((e.position?.y ?? 0) - this.drag.startY);
            if (!this.drag.moved && dy >= 5) {
              this.drag.moved = true;
              cx.notify();
            }
            if (this.drag.moved && entry.dir && this.canDropInto(this.drag.src, path) && this.drag.over !== path) {
              this.drag.over = path;
              cx.notify();
            }
          })
          .on_mouse_up("left", (_e, cx) => {
            const { src, moved } = this.drag ?? {};
            this.drag = { src: null, srcDir: false, over: null, startY: 0, moved: false };
            if (moved && src && entry.dir && this.canDropInto(src, path)) {
              cx.stop_propagation();
              this.moveItem(src, path, cx);
              cx.notify();
            }
          })
          .on_click((_e, cx) => {
            if (this.drag?.moved) return;
            this.selectedPath = path;
            this.selectedIsDir = Boolean(entry.dir);
            this.treeFocus?.focus();
            if (entry.dir) this.toggle(path, cx);
            else this.openFile(path, null, cx);
          })
          .on_mouse_down("right", (_e, cx) => {
            cx.stop_propagation();
            this.selectedPath = path;
            this.selectedIsDir = Boolean(entry.dir);
            this.treeFocus?.focus();
            this.openFileContextMenu(path, entry.dir);
          })
          .when(entry.dir, (el) => el.child(icon(open ? "chevron-down" : "chevron-right", 12, t.dim)))
          .when(!entry.dir, (el) => el.child(div().w(12).flex_none()))
          .child(icon(entry.dir ? "folder" : "file", 14, t.muted))
          .child(div().flex_1().min_w(0).truncate().tooltip(entry.name).child(middleTruncate(entry.name, 26)))
          .when(Boolean(mark), (el) => el.child(div().text_size(11).text_color(statusColor(mark, t)).child(mark))),
      );
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  visibleTreeItems(prefix = "", out = []) {
    if (out.length >= TOTAL) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      out.push({ path, dir: Boolean(entry.dir), parent: prefix });
      if (entry.dir && this.folders.has(path)) this.visibleTreeItems(path, out);
    }
    return out;
  }

  filesTree(t) {
    if (this.pendingRevealPath) {
      const items = this.visibleTreeItems("", []);
      const idx = items.findIndex((it) => it.path === this.pendingRevealPath);
      if (idx >= 0) {
        this.pendingRevealPath = null;
        this.scroll.scroll_to_item(idx);
      }
    }
    const empty = !this.entries.get("")?.length;
    return v_flex()
      .id("multi-repo-explorer-tree")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .track_scroll(this.scroll)
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.openFileContextMenu("", true);
      })
      .p(6)
      .children(this.rows("", 0, [], t))
      .when(Boolean(this.error) || empty, (el) =>
        el.child(
          div()
            .p(8)
            .text_size(12)
            .text_color(t.dim)
            .child(this.error || (this.loading ? "Loading…" : this.context?.cwd ? "No files" : "No directory")),
        ),
      )
      .when(this.limited, (el) => el.child(div().p(8).text_size(11).text_color(t.dim).child("Up to 500 entries per folder, 5,000 total")))
      .child(
        div()
          .id("multi-repo-explorer-root-drop")
          .flex_1()
          .min_h(80)
          .rounded(6)
          .when(Boolean(this.drag?.moved && this.drag.over === "" && this.canDropInto(this.drag.src, "")), (el) =>
            el.bg(withAlpha(t.accent, "18")).border_1().border_color(t.accent),
          )
          .on_mouse_move((e, cx) => {
            if (!this.drag?.moved || e.pressed_button !== "left") return;
            if (this.canDropInto(this.drag.src, "") && this.drag.over !== "") {
              this.drag.over = "";
              cx.notify();
            }
          })
          .on_mouse_up("left", (_e, cx) => {
            const { src, moved } = this.drag ?? {};
            if (moved && src && this.canDropInto(src, "")) {
              this.drag = { src: null, srcDir: false, over: null, startY: 0, moved: false };
              cx.stop_propagation();
              this.moveItem(src, "", cx);
              cx.notify();
            }
          }),
      );
  }

  changeRow(row, t) {
    const n = row.node;
    const pending = !n.dir && this.marks.has(n.path);
    return h_flex()
      .id(`multi-repo-explorer-change-${n.path}`)
      .h(26)
      .flex_none()
      .pl(8 + row.depth * 14)
      .pr(8)
      .gap(6)
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .when(this.opened === n.path, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => (n.dir ? this.fold(n.path, cx) : this.openFile(n.path, n.status === "D" ? "diff" : null, cx)))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        const cwd = this.context?.cwd ?? "";
        const full = this.root ? `${this.root}/${n.path}` : "";
        const rel = cwd && full.startsWith(`${cwd}/`) ? full.slice(cwd.length + 1) : n.path;
        this.openFileContextMenu(rel.replace(/\/+$/, ""), Boolean(n.dir), { fromChanges: Boolean(cwd && full.startsWith(`${cwd}/`)) });
      })
      .when(n.dir, (el) => el.child(icon(this.folded.has(n.path) ? "chevron-right" : "chevron-down", 12, t.dim)))
      .when(!n.dir, (el) => el.child(div().w(12).text_size(11).flex_none().text_color(statusColor(n.status, t)).child(n.status === "?" ? "A" : n.status)))
      .child(icon(n.dir ? "folder" : "file", 14, t.muted))
      .child(div().flex_1().min_w(0).truncate().child(n.oldPath ? `${baseName(n.oldPath)} → ${n.name}` : n.name))
      .when(n.dir, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(n.count))))
      .when(!n.dir && n.add > 0, (el) => el.child(div().text_size(11).text_color(t.ansi2).child(`+${n.add}`)))
      .when(!n.dir && n.del > 0, (el) => el.child(div().text_size(11).text_color(t.ansi1).child(`−${n.del}`)))
      .when(pending, (el) => el.child(div().size(5).flex_none().rounded_full().bg(t.working)));
  }

  fold(path, cx) {
    if (this.folded.has(path)) this.folded.delete(path);
    else this.folded.add(path);
    cx.notify();
  }

  totals() {
    return (this.changes.files ?? []).reduce(
      (sum, file) => ({ add: sum.add + file.add, del: sum.del + file.del }),
      { add: 0, del: 0 },
    );
  }

  multiRepoTree(t) {
    const repos = this.multiRepos ?? [];
    if (!repos.length) {
      const message = this.error ? String(this.error) : this.loading ? "Scanning repositories…" : "No uncommitted changes in child repositories";
      return v_flex()
        .id("multi-repo-explorer-changes")
        .flex_1()
        .min_h(0)
        .p(8)
        .text_size(12)
        .text_color(t.dim)
        .child(message);
    }
    const items = [];
    for (const repo of repos) {
      const folded = this.multiFolded.has(repo.root);
      items.push(
        h_flex()
          .id(`bfp-repo-${repo.rel}`)
          .h(28)
          .flex_none()
          .px(6)
          .gap(6)
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            if (this.graph && this.graph.repoRoot !== repo.root) {
              this.graph.repoRoot = repo.root;
              if (this.graph.open) this.loadGraph(cx, true);
            }
            if (this.multiFolded.has(repo.root)) this.multiFolded.delete(repo.root);
            else this.multiFolded.add(repo.root);
            cx.notify();
          })
          .on_mouse_down("right", (_e, cx) => {
            cx.stop_propagation();
            this.openFileContextMenu(repo.rel, true, { fromChanges: true });
          })
          .child(icon(folded ? "chevron-right" : "chevron-down", 12, t.dim))
          .child(div().flex_1().min_w(0).truncate().font_medium().text_size(12.5).text_color(t.foreground).child(repo.name))
          .child(div().flex_none().max_w(90).truncate().text_size(11).text_color(t.dim).child(repo.branch))
          .child(div().flex_none().text_size(11).text_color(t.muted).child(String(repo.files.length)))
          .child(
            div()
              .id(`bfp-repo-open-${repo.rel}`)
              .size(20)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(4)
              .cursor_pointer()
              .hover((s) => s.bg(t.selected))
              .tooltip("Show in Files")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.revealInFiles(repo.rel, true);
              })
              .child(icon("folder", 12, t.dim)),
          ),
      );
      if (!folded) {
        const st = this.repoCommits.get(repo.root);
        if (st) {
          const stagedCount = repo.files.filter((f) => f.staged).length;
          items.push(
            repoCommitBox(
              repo,
              {
                inputState: st.input,
                message: st.input?.value?.() ?? "",
                stagedCount,
                totalCount: repo.files.length,
                busy: Boolean(st.busy),
                error: st.error,
                menuOpen: Boolean(st.menuOpen),
              },
              t,
              {
                onCommit: (cx) => this.commitRepo(repo.root, cx),
                onStageAll: (cx) => this.stageAll(repo.root, cx),
                onUnstageAll: (cx) => this.unstageAll(repo.root, cx),
                onToggleMenu: (cx) => {
                  st.menuOpen = !st.menuOpen;
                  cx.notify();
                },
              },
            ),
          );
        }
        for (const file of repo.files) {
          const full = `${repo.root}/${file.path}`;
          const isDir = file.path.endsWith("/");
          const cleanFile = file.path.replace(/\/+$/, "");
          const letter = file.status === "?" || file.status === "U" ? "U" : file.status;
          items.push(
            h_flex()
              .id(`bfp-repo-file-${full}`)
              .h(26)
              .flex_none()
              .pl(22)
              .pr(8)
              .gap(6)
              .items_center()
              .rounded(6)
              .cursor_pointer()
              .when(this.opened === full, (el) => el.bg(t.selected))
              .hover((s) => s.bg(t.hover))
              .tooltip(file.path)
              .on_click((_e, cx) => (isDir ? this.revealInFiles(`${repo.rel}/${cleanFile}`, true) : this.openRepoFile(repo, file, cx)))
              .on_mouse_down("right", (_e, cx) => {
                cx.stop_propagation();
                this.openFileContextMenu(`${repo.rel}/${cleanFile}`, isDir, { fromChanges: true });
              })
              .child(div().w(12).flex_none().text_size(11).text_color(statusColor(letter, t)).child(letter))
              .child(icon(isDir ? "folder" : "file", 13, t.muted))
              .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(middleTruncate(baseName(file.path), 24)))
              .child(
                div()
                  .id(`bfp-stage-${full}`)
                  .size(18)
                  .flex_none()
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(4)
                  .text_size(11.5)
                  .font_semibold()
                  .text_color(file.staged ? t.ansi2 : t.dim)
                  .when(file.staged, (el) => el.bg(withAlpha(t.ansi2, "20")))
                  .hover((s) => s.bg(t.selected).text_color(t.foreground))
                  .tooltip(file.staged ? "Staged — click to unstage" : "Click to stage")
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    if (this.graph) this.graph.repoRoot = repo.root;
                    this.stageFile(repo.root, cleanFile, Boolean(file.staged), cx);
                  })
                  .child(file.staged ? "✓" : "+"),
              ),
          );
        }
      }
    }
    return v_flex()
      .id("multi-repo-explorer-changes")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .track_scroll(this.scroll)
      .p(6)
      .gap(1)
      .children(items);
  }

  changesTree(t) {
    if (!this.root) return this.multiRepoTree(t);
    const rows = treeRows(buildTree(this.changes.files ?? []), this.folded);
    const context = this.context;
    if (context && this.revealed !== context.key) {
      this.revealed = context.key;
      const prefix = this.root && context.cwd?.startsWith(`${this.root}/`) ? `${context.cwd.slice(this.root.length + 1)}/` : null;
      const index = rows.findIndex((row) => prefix && row.node.path.startsWith(prefix));
      if (index >= 0) this.scroll.scroll_to_item(index);
    }
    const message = this.error
      ? String(this.error)
      : this.loading
        ? "Loading…"
        : this.root
          ? this.changes.stamp
            ? "No changes against base branch"
            : ""
          : "Not a git repository";
    return v_flex()
      .id("multi-repo-explorer-changes")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .track_scroll(this.scroll)
      .p(6)
      .children(rows.map((row) => this.changeRow(row, t)))
      .when(!rows.length && message, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child(message)))
      .when(Boolean(this.changes.limited), (el) =>
        el.child(div().p(8).text_size(11).text_color(t.dim).child(`Showing first ${MAX_FILES} files`)),
      );
  }

  panelHeader(t) {
    const changes = this.tab === "changes";
    const multi = changes && !this.root;
    const files = multi
      ? (this.multiRepos ?? []).reduce((sum, r) => sum + r.files.length, 0)
      : (this.changes.files ?? []).length;
    const { add, del } = this.totals();
    return h_flex()
      .h(42)
      .flex_none()
      .px(14)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .when(!changes, (el) =>
        el
          .when(Boolean(this.drag?.moved && this.drag.over === "" && this.canDropInto(this.drag.src, "")), (h) =>
            h.bg(withAlpha(t.accent, "24")),
          )
          .on_mouse_move((e, cx) => {
            if (!this.drag?.moved || e.pressed_button !== "left") return;
            if (this.canDropInto(this.drag.src, "") && this.drag.over !== "") {
              this.drag.over = "";
              cx.notify();
            }
          })
          .on_mouse_up("left", (_e, cx) => {
            const { src, moved } = this.drag ?? {};
            if (moved && src && this.canDropInto(src, "")) {
              this.drag = { src: null, srcDir: false, over: null, startY: 0, moved: false };
              cx.stop_propagation();
              this.moveItem(src, "", cx);
              cx.notify();
            }
          })
          .on_mouse_down("right", (_e, cx) => {
            cx.stop_propagation();
            this.openFileContextMenu("", true);
          }),
      )
      .when(!changes, (el) =>
        el.child(
          div()
            .id("better-files-preview-open-folder")
            .size(22)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(5)
            .text_color(t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip("Open Folder…")
            .on_click((_e, cx) => this.openFolderPicker(cx))
            .child(icon("folder", 14, t.muted)),
        ),
      )
      .child(div().font_semibold().child(changes ? "Changes" : "Files"))
      .when(changes, (el) => el.child(div().text_size(11).text_color(t.muted).child(String(files))))
      .when(changes && !multi, (el) =>
        el
          .child(
            div()
              .id("multi-repo-explorer-base-chip")
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(11)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .tooltip("Comparison base, click to switch")
              .on_click(() => this.pickBase())
              .child(this.changes.label ?? "…"),
          )
          .child(div().text_size(11).text_color(t.ansi2).child(`+${add}`))
          .child(div().text_size(11).text_color(t.ansi1).child(`−${del}`)),
      )
      .when(multi, (el) => el.child(div().flex_1().min_w(0).truncate().text_right().text_size(11).text_color(t.dim).child(`${(this.multiRepos ?? []).length} repos`)))
      .when(changes, (el) => {
        const repos = this.multiRepos ?? [];
        const allCollapsed = multi
          ? repos.length > 0 && repos.every((r) => this.multiFolded.has(r.root))
          : false;
        return el
          .when(multi && repos.length > 0, (rEl) =>
            rEl.child(
              div()
                .id("multi-repo-explorer-collapse-repos")
                .size(22)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(5)
                .text_size(12.5)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip(allCollapsed ? "Expand all repositories" : "Collapse all repositories")
                .on_click((_e, cx) => {
                  if (allCollapsed) this.multiFolded.clear();
                  else for (const r of repos) this.multiFolded.add(r.root);
                  cx.notify();
                })
                .child(icon(allCollapsed ? "expand-all" : "collapse-all", 14, t.muted)),
            ),
          )
          .child(
            div()
              .id("multi-repo-explorer-refresh")
              .size(22)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(5)
              .text_size(13)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Refresh changes")
              .on_click((_e, cx) => this.refresh(cx, true))
              .child("↻"),
          );
      })
      .when(!changes, (el) =>
        el
          .child(
            div()
              .id("multi-repo-explorer-root-label")
              .flex_1()
              .min_w(0)
              .truncate()
              .text_right()
              .text_size(12)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .tooltip("Click: Go to folder (⌘⇧G / Ctrl+Shift+G) · Right-click: New File / New Folder")
              .on_click((_e, cx) => {
                this.openGoToDialog();
                cx.notify();
              })
              .on_mouse_down("right", (_e, cx) => {
                cx.stop_propagation();
                this.openFileContextMenu("", true);
              })
              .child(this.context?.cwd ? baseName(this.context.cwd) : ""),
          )
          .child(
            div()
              .id("multi-repo-explorer-collapse-all")
              .size(22)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(5)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Collapse all folders")
              .on_click((_e, cx) => {
                this.folders = new Set();
                for (const key of [...this.entries.keys()]) {
                  if (key !== "") this.entries.delete(key);
                }
                cx.notify();
              })
              .child(icon("collapse-all", 14, t.muted)),
          )
          .when(Boolean(this.filesRootOverride()), (rEl) =>
            rEl.child(
              div()
                .id("better-files-preview-reset-root")
                .size(22)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(5)
                .text_size(14)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip("Follow terminal folder again")
                .on_click((_e, cx) => this.setFilesRoot(null, cx))
                .child("×"),
            ),
          ),
      )
      .when(Boolean(this.error), (el) => el.child(div().text_size(11).text_color(t.ansi1).tooltip(String(this.error)).child("!")));
  }

  previewHeader(t) {
    const p = this.preview;
    const seg = (mode, label) =>
      div()
        .id(`multi-repo-explorer-mode-${mode}`)
        .h(22)
        .px(8)
        .flex()
        .items_center()
        .rounded(6)
        .text_size(11.5)
        .cursor_pointer()
        .when(p.mode === mode, (el) => el.bg(t.selected).text_color(t.foreground))
        .when(p.mode !== mode, (el) => el.text_color(t.dim).hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => this.setMode(mode, cx))
        .child(label);
    return h_flex()
      .h(42)
      .flex_none()
      .px(14)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .when(this.tab === "preview", (el) =>
        el.child(
          div()
            .id("multi-repo-explorer-close")
            .w(20)
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .text_color(t.muted)
            .hover((s) => s.text_color(t.foreground))
            .tooltip("Close preview")
            .on_click(() => {
              const paneId = props()?.pane;
              if (paneId) run("pane.close", { pane: paneId });
            })
            .child("×"),
        ),
      )
      .when(this.tab !== "preview", (el) =>
        el.child(
          div()
            .id("multi-repo-explorer-back")
            .w(20)
            .cursor_pointer()
            .text_color(t.muted)
            .on_click((_e, cx) => {
              this.closeFile();
              cx.notify();
            })
            .child("←"),
        ),
      )
      .when(p.mode === "commit", (el) =>
        el.child(div().h(22).px(8).flex().items_center().rounded(6).bg(t.selected).text_size(11.5).text_color(t.foreground).child("Commit")),
      )
      .when(p.mode === "commit-diff", (el) =>
        el
          .child(
            div()
              .id("bfp-back-commit")
              .h(22)
              .px(8)
              .flex()
              .items_center()
              .rounded(6)
              .bg(t.raised)
              .border_1()
              .border_color(t.border)
              .text_size(11.5)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                const hash = this.previewSource?.commitHash;
                if (!hash) return;
                this.openPreviewPayload({
                  path: hash,
                  base: this.context?.cwd,
                  on: this.context?.on ?? null,
                  mode: "commit",
                  sourceTab: "changes",
                  commitHash: hash,
                  seq: Date.now(),
                }, cx);
              })
              .child("← Commit"),
          )
          .child(div().h(22).px(8).flex().items_center().rounded(6).bg(t.selected).text_size(11.5).text_color(t.foreground).child("Diff")),
      )
      .when(p.mode !== "commit" && p.mode !== "commit-diff", (el) =>
        el
          .child(seg("preview", "Preview"))
          .when(!isOfficeOrPdf(p.path), (s) => s.child(seg("edit", "Edit")))
          .child(seg("diff", "Diff")),
      )
      .when(p.mode === "edit" && Boolean(p.state), (el) =>
        el.child(
          div()
            .id("multi-repo-explorer-save")
            .h(22)
            .px(10)
            .flex()
            .items_center()
            .rounded(6)
            .text_size(11.5)
            .font_medium()
            .bg(t.accent)
            .text_color("#ffffff")
            .cursor_pointer()
            .tooltip("Save (Cmd+S)")
            .on_click((_e, cx) => this.saveEdit(cx))
            .child(p.saving ? "Saving…" : "Save"),
        ),
      )
      .child(
        div()
          .id("multi-repo-explorer-path")
          .flex_1()
          .min_w(0)
          .truncate()
          .text_right()
          .text_size(12)
          .text_color(t.dim)
          .cursor_pointer()
          .tooltip(p.path)
          .on_mouse_down("right", (_e, cx) => {
            cx.stop_propagation();
            this.openFileContextMenu(p.path);
          })
          .child(middleTruncate(p.path, 48)),
      );
  }

  diffRow({ kind, number, text }, t, size) {
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex()
      .w_full()
      .h(height)
      .flex_none()
      .gap(10)
      .when(kind === "+", (el) => el.bg(`${t.ansi2}18`))
      .when(kind === "-", (el) => el.bg(`${t.ansi1}18`))
      .child(
        div()
          .w(this.preview.gutter * charWidth(size) + 2)
          .flex_none()
          .text_right()
          .text_color(t.dim)
          .child(number === undefined ? "" : String(number)),
      )
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  previewBody(t) {
    const p = this.preview;
    const font = settings();
    if (p.note) return div().flex_1().min_h(0).p(12).text_size(12).text_color(t.dim).child(p.note);
    if (p.mode === "commit") {
      if (!p.commit) return div().flex_1().min_h(0).p(14).text_size(12).text_color(t.dim).child("Loading commit…");
      return commitDetailView(p.commit, t, {
        remoteUrl: p.remoteUrl,
        onCopyHash: (hash) => {
          writeClipboard(hash).catch(() => {});
          notify({ title: "Copied", body: hash.slice(0, 12), level: "info", timeout: 1500 });
        },
        onOpenUrl: (url) => {
          openExternal(url);
        },
        onOpenFile: (filePath, cx) => {
          this.openPreviewPayload({
            path: filePath,
            base: this.context?.cwd,
            on: this.context?.on ?? null,
            mode: "commit-diff",
            sourceTab: "changes",
            commitHash: p.commit.hash,
            seq: Date.now(),
          }, cx);
        },
      });
    }
    if (p.mode === "preview") {
      if (p.img) {
        return imagePreview(
          p.img,
          t,
          this.imgZoom ?? 1,
          (next, cx) => {
            this.imgFit = false;
            this.imgZoom = next;
            cx.notify();
          },
          {
            fit: Boolean(this.imgFit),
            viewportW: this.imgViewportW ?? 0,
            viewportH: this.imgViewportH ?? 0,
            onFit: (nextFit, cx) => {
              this.imgFit = Boolean(nextFit);
              if (this.imgFit && p.img.w && this.imgViewportW > 40) {
                this.imgZoom = Math.max(0.05, Math.min(3.0, (this.imgViewportW - 40) / p.img.w));
              }
              cx.notify();
            },
            onResize: (sz, cx) => {
              const nw = sz?.width ?? 0;
              const nh = sz?.height ?? 0;
              if (Math.abs(nw - (this.imgViewportW ?? 0)) > 1 || Math.abs(nh - (this.imgViewportH ?? 0)) > 1) {
                this.imgViewportW = nw;
                this.imgViewportH = nh;
                cx.notify();
              }
            },
          },
        );
      }
      if (p.pdf) {
        const search = this.ensurePdfSearch();
        return pdfPreview(
          p.pdf,
          t,
          this.pdfZoom ?? 1,
          (next, cx) => {
            this.pdfZoom = next;
            cx.notify();
          },
          search,
          (count, cx) => this.loadMorePdf(count, cx),
        );
      }
      if (p.xlsx) {
        const sheet = p.xlsx.sheets[p.xlsx.active] ?? p.xlsx.sheets[0];
        return tablePreview(sheet, t, {
          sheets: p.xlsx.sheets,
          active: p.xlsx.active,
          onSelect: (idx, cx) => {
            p.xlsx.active = idx;
            cx.notify();
          },
        });
      }
      if (p.table) return tablePreview(p.table, t);
      if (p.text !== null) {
        const segments = this.mmdc ? p.segments : [{ kind: "text", text: p.text }];
        return v_flex()
          .id("multi-repo-explorer-markdown")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .on_scroll_wheel((_e, cx) => {
            if (this.overDiagram) cx.stop_propagation();
          })
          .p(14)
          .gap(10)
          .children(
            segments.map((segment, index) =>
              segment.kind === "text"
                ? div().w_full().flex_none().child(
                    TextView.markdown(`multi-repo-explorer-md-${index}-${p.path}`, segment.text)
                      .selectable(true)
                      .on_link_click((url, cx) => this.followLink(url, cx)),
                  )
                : this.diagramBlock(segment, t),
            ),
          );
      }
      if (p.state) return Editor.new(p.state).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0);
      return div().flex_1().min_h(0).p(12).text_size(12).text_color(t.dim).child("Loading…");
    }
    if (p.mode === "edit") {
      if (p.state) return Editor.new(p.state).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0);
      return div().flex_1().min_h(0).p(12).text_size(12).text_color(t.dim).child("Loading…");
    }
    const size = font.font_size;
    const gutter = p.gutter * charWidth(size) + 2;
    return div()
      .flex_1()
      .min_h(0)
      .relative()
      .font_family(font.font_family ?? "JetBrains Mono")
      .text_size(size)
      .child(
        div()
          .id("multi-repo-explorer-diff-x")
          .size_full()
          .overflow_x_scrollbar()
          .child(
            div()
              .w_full()
              .min_w(Math.max(300, p.longest * charWidth(size) + gutter + 20))
              .h_full()
              .child(
                v_virtual_list(
                  "multi-repo-explorer-diff",
                  p.rows.length,
                  rowHeight(size),
                  (i) => String(i),
                  (range) => p.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size)),
                ).size_full(),
              ),
          ),
      )
      .child(Scrollbar.vertical("multi-repo-explorer-diff").viewport_from_layout().absolute().inset_0());
  }

  basePicker(t) {
    const current = (shared(BASE_KEY) ?? {})[this.repoKey(this.basePick.root, this.basePick.on)] ?? null;
    const item = (id, label, on) =>
      h_flex()
        .id(id)
        .h(30)
        .px(8)
        .gap(8)
        .items_center()
        .rounded(7)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(on)
        .child(div().flex_1().min_w(0).truncate().child(label))
        .when(label === (current ?? "Auto-detect"), (el) => el.child(div().text_color(t.accent).child("✓")));
    return v_flex()
      .id("multi-repo-explorer-base")
      .size_full()
      .p(6)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(12.5)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Comparison base"))
      .child(item("multi-repo-explorer-base-auto", "Auto-detect", () => this.chooseBase(null)))
      .child(
        v_flex()
          .id("multi-repo-explorer-base-list")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .children(this.basePick.refs.map((ref) => item(`multi-repo-explorer-base-${ref}`, ref, () => this.chooseBase(ref)))),
      )
      .when(Boolean(this.basePick.error), (el) =>
        el.child(div().px(8).pt(4).text_size(11).text_color(t.ansi1).child(this.basePick.error)),
      );
  }

  render(cx) {
    const t = theme();
    if (this.tab === "base") return this.basePicker(t);
    if (this.tab === "diagram") return this.diagramWindow(t);
    if (this.tab === "context") return this.fileContextMenu(t);
    if (this.tab === "new-file" || this.tab === "new-folder") return this.createDialog(t);
    if (this.tab === "rename") return this.renameDialog(t);
    if (this.tab === "delete") return this.deleteDialog(t);
    if (this.tab === "preview") {
      const latest = shared(PREVIEW_KEY);
      if (latest?.seq && latest.seq !== this.previewSeq) this.syncPreviewPayload(latest, cx);
      return v_flex()
        .id("multi-repo-explorer-center")
        .size_full()
        .min_h(0)
        .bg(t.background)
        .text_color(t.foreground)
        .text_size(13)
        .on_key_down((e, cx) => {
          const mod = e.modifiers?.platform || e.modifiers?.control;
          const k = String(e.key).toLowerCase();
          if (mod && k === "s" && this.preview?.mode === "edit") {
            cx.stop_propagation();
            this.saveEdit(cx);
          } else if (mod && k === "f" && this.preview?.pdf && this.preview?.mode === "preview") {
            cx.stop_propagation();
            this.ensurePdfSearch().inputState.focus?.();
          }
        })
        .children(
          this.preview
            ? [this.previewHeader(t), this.previewBody(t)]
            : [div().p(14).text_size(12).text_color(t.dim).child("Select a file from the explorer.")],
        );
    }
    if (locationKey(this.location()) !== this.context?.key) this.refresh(cx);
    else {
      const exp = shared(EXPAND_FOLDER_KEY);
      if (exp?.seq && exp.seq !== this.lastExpandSeq && exp.path) {
        this.lastExpandSeq = exp.seq;
        const clean = String(exp.path).replace(/^\/+|\/+$/g, "");
        if (clean) {
          if (exp.reveal) {
            const parts = clean.split("/");
            const folderLimit = exp.isDir ? parts.length : parts.length - 1;
            const toLoad = [""];
            for (let i = 1; i <= folderLimit; i += 1) {
              const f = parts.slice(0, i).join("/");
              this.folders.add(f);
              toLoad.push(f);
            }
            if (exp.select) {
              this.selectedPath = clean;
              this.selectedIsDir = Boolean(exp.isDir);
            }
            this.pendingRevealPath = clean;
            if (this.tab === "files") {
              const context = this.context;
              if (context?.cwd) {
                cx.spawn(async (cx) => {
                  for (const f of toLoad) {
                    if (!this.current(context)) return;
                    if (!this.entries.has(f)) await this.loadFolder(f, context);
                  }
                  if (this.current(context)) cx.notify();
                });
              }
              cx.timer.after(40, () => this.treeFocus?.focus());
            }
          } else {
            this.folders.add(clean);
          }
        }
      }
      const tr = shared(TREE_REFRESH_KEY) ?? 0;
      if (tr !== this.lastTreeRefresh) {
        this.lastTreeRefresh = tr;
        this.refresh(cx, true);
      } else {
        this.refreshIfDue(cx);
      }
      const tf = shared(TREE_FOCUS_KEY) ?? 0;
      if (this.tab === "files" && tf && tf !== this.lastTreeFocus) {
        this.lastTreeFocus = tf;
        cx.timer.after(25, () => {
          this.treeFocus?.focus();
        });
      }
      if (this.tab === "files") {
        const delReq = shared(DELETE_REQUEST_KEY);
        if (delReq?.seq && delReq.seq !== this.lastDeleteSeq && delReq.fullPath) {
          this.lastDeleteSeq = delReq.seq;
          setShared(DELETE_REQUEST_KEY, null);
          this.openDeleteDialog(delReq.fullPath, delReq.relPath, delReq.base);
        }
        const formReq = shared(FORM_REQUEST_KEY);
        if (formReq?.seq && formReq.seq !== this.lastFormSeq && formReq.fullPath) {
          this.lastFormSeq = formReq.seq;
          setShared(FORM_REQUEST_KEY, null);
          if (formReq.kind === "rename") this.openRenameDialog(formReq.fullPath, formReq.relPath, formReq.base);
          else this.openCreateDialog(formReq.kind, formReq.fullPath, formReq.relPath, formReq.base);
        }
      }
    }
    const body = this.tab === "changes"
      ? [this.panelHeader(t), this.changesTree(t), this.renderGraph(t)]
      : [this.panelHeader(t), this.filesTree(t)];
    return v_flex()
      .id(`multi-repo-explorer-${this.tab}`)
      .relative()
      .when(this.tab === "changes", (el) =>
        el
          .on_window_mouse_move((e, cx) => {
            if (!this.graphResize?.active) return;
            if (e.pressed_button !== "left") {
              this.graphResize.active = false;
              this.graph.resizing = false;
              setShared(GRAPH_HEIGHT_KEY, Math.round(this.graph.height));
              cx.notify();
              return;
            }
            const y = e.position?.y ?? this.graphResize.startY;
            const next = Math.max(120, Math.min(720, this.graphResize.startH + (this.graphResize.startY - y)));
            if (Math.abs(next - this.graph.height) >= 1) {
              this.graph.height = next;
              cx.notify();
            }
          })
          .on_window_mouse_up("left", (_e, cx) => {
            if (!this.graphResize?.active) return;
            this.graphResize.active = false;
            this.graph.resizing = false;
            setShared(GRAPH_HEIGHT_KEY, Math.round(this.graph.height));
            cx.notify();
          }),
      )
      .when(this.tab === "files", (el) =>
        el
          .track_focus(this.treeFocus)
          .on_key_down((e, cx) => {
            if (this.inlineDelete || this.inlineForm) return;
            const k = String(e.key ?? "").toLowerCase();
            if (!this.context?.cwd) return;
            const base = this.context.cwd;
            const mod = e.modifiers?.platform || e.modifiers?.control;
            if (mod && k === "n") {
              cx.stop_propagation();
              const dirRel = !this.selectedPath
                ? ""
                : this.selectedIsDir
                  ? this.selectedPath
                  : (this.selectedPath.includes("/") ? this.selectedPath.slice(0, this.selectedPath.lastIndexOf("/")) : "");
              const dirFull = dirRel ? joinFs(base, dirRel) : base;
              this.openCreateDialog("new-file", dirFull, dirRel, base);
              cx.notify();
              return;
            }
            if (k === "down" || k === "up") {
              const items = this.visibleTreeItems();
              if (!items.length) return;
              cx.stop_propagation();
              const cur = items.findIndex((it) => it.path === this.selectedPath);
              const next = cur < 0
                ? (k === "down" ? 0 : items.length - 1)
                : Math.max(0, Math.min(items.length - 1, cur + (k === "down" ? 1 : -1)));
              this.selectedPath = items[next].path;
              this.selectedIsDir = items[next].dir;
              this.scroll.scroll_to_item(next);
              cx.notify();
              return;
            }
            if (!this.selectedPath) return;
            const relPath = this.selectedPath;
            const fullPath = `${base}/${relPath}`;
            if (k === "right") {
              cx.stop_propagation();
              if (this.selectedIsDir) {
                if (!this.folders.has(relPath)) {
                  this.toggle(relPath, cx);
                } else {
                  const items = this.visibleTreeItems();
                  const cur = items.findIndex((it) => it.path === relPath);
                  if (cur >= 0 && items[cur + 1]?.parent === relPath) {
                    this.selectedPath = items[cur + 1].path;
                    this.selectedIsDir = items[cur + 1].dir;
                    this.scroll.scroll_to_item(cur + 1);
                    cx.notify();
                  }
                }
              }
            } else if (k === "left") {
              cx.stop_propagation();
              if (this.selectedIsDir && this.folders.has(relPath)) {
                this.toggle(relPath, cx);
              } else {
                const parent = relPath.includes("/") ? relPath.slice(0, relPath.lastIndexOf("/")) : "";
                if (parent) {
                  const items = this.visibleTreeItems();
                  const pIdx = items.findIndex((it) => it.path === parent);
                  this.selectedPath = parent;
                  this.selectedIsDir = true;
                  if (pIdx >= 0) this.scroll.scroll_to_item(pIdx);
                  cx.notify();
                }
              }
            } else if (k === "space" && !e.modifiers?.platform && !e.modifiers?.control) {
              cx.stop_propagation();
              if (!this.selectedIsDir) {
                this.openFile(relPath, null, cx);
                this.treeFocus?.focus();
              }
            } else if ((k === "enter" || k === "return") && !e.modifiers?.platform && !e.modifiers?.control) {
              cx.stop_propagation();
              this.openRenameDialog(fullPath, relPath, base);
              cx.notify();
            } else if (mod && k === "c") {
              cx.stop_propagation();
              this.copyItem(fullPath, relPath, this.selectedIsDir);
            } else if (mod && k === "v" && shared(CLIPBOARD_KEY)?.fullPath) {
              cx.stop_propagation();
              this.pasteItem(fullPath, relPath, this.selectedIsDir, cx);
            } else if (k === "delete" || (mod && k === "backspace")) {
              cx.stop_propagation();
              this.openDeleteDialog(fullPath, relPath, base);
              cx.notify();
            }
          }),
      )
      .size_full()
      .min_h(0)
      .rounded(10)
      .overflow_hidden()
      .bg(t.background)
      .border_1()
      .border_color(t.border)
      .text_color(t.foreground)
      .text_size(13)
      .children(body)
      .when(this.tab === "files" && Boolean(this.drag?.moved && this.drag.src), (el) =>
        el.child(
          h_flex()
            .flex_none()
            .h(26)
            .px(10)
            .gap(6)
            .items_center()
            .bg(t.popover)
            .border_t(1)
            .border_color(t.accent)
            .text_size(11.5)
            .text_color(t.foreground)
            .child(div().text_color(t.accent).child("Move"))
            .child(div().truncate().child(baseName(this.drag.src)))
            .when(this.drag.over !== null, (b) => b.child(div().text_color(t.dim).child(`→ ${this.drag.over || "/"}`))),
        ),
      )
      .when(this.tab === "files" && Boolean(this.inlineDelete), (el) => el.child(this.inlineDeleteModal(t)))
      .when(this.tab === "files" && Boolean(this.inlineForm), (el) => el.child(this.inlineFormModal(t)));
  }
}
