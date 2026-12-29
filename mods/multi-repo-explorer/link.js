import { exec, panes, run, setShared, spaces } from "herdr";

const PREVIEW_KEY = "multi-repo-explorer.preview";

function splitBaseAndRel(fullPath, source) {
  const space = spaces().find((s) => s.id === source?.space) ?? spaces().find((s) => s.active);
  const candidates = [space?.folder, source?.cwd].filter((p) => typeof p === "string" && p.length > 0);
  for (const root of candidates) {
    const cleanRoot = root.replace(/\/+$/, "");
    if (fullPath.startsWith(`${cleanRoot}/`)) {
      return { base: cleanRoot, path: fullPath.slice(cleanRoot.length + 1) };
    }
  }
  const lastSlash = fullPath.lastIndexOf("/");
  if (lastSlash > 0) {
    return { base: fullPath.slice(0, lastSlash), path: fullPath.slice(lastSlash + 1) };
  }
  return { base: "", path: fullPath };
}

export async function handleLink(click) {
  const link = click?.link;
  const source = click?.source ?? {};
  // Only handle verified local files; let remote/unresolved paths fall through.
  if (!link?.path || source.machine) return "pass";

  const fullPath = String(link.path);
  const { base, path } = splitBaseAndRel(fullPath, source);
  if (!base || !path) return "pass";

  const payload = {
    path,
    base,
    on: null,
    mode: "preview",
    sourceTab: "files",
    diffRef: null,
    untracked: false,
    dirty: false,
    seq: Date.now(),
  };

  setShared(PREVIEW_KEY, payload);

  const tabId = source.tab ?? (spaces().find((s) => s.active)?.tabs ?? []).find((t) => t.active)?.id;
  const existing = tabId ? panes().find((p) => p.tab === tabId && p.mod === "multi-repo-explorer") : null;
  if (existing) {
    return "handled";
  }

  run("pane.split", {
    direction: "right",
    pane: source.pane ?? undefined,
    mod: "multi-repo-explorer",
    props: { panel: "preview", ...payload },
  });

  if (tabId) {
    await exec("sh", ["-c", "sleep 0.08"]).catch(() => null);
    const created = panes().find((p) => p.tab === tabId && p.mod === "multi-repo-explorer");
    if (created) {
      if (source.pane) run("pane.swap", { pane: created.pane, target: source.pane });
      else run("pane.swap", { pane: created.pane, direction: "left" });
    }
  }

  return "handled";
}
