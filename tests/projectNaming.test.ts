import { describe, expect, it } from "vitest";
import { App, TAbstractFile, TFile, TFolder } from "obsidian";
import {
  createProjectNote,
  renameProjectNote,
  projectLabel,
  setProjectNaming,
} from "../src/taskService";
import { noteScanChanged, noteScanGone } from "../src/scanCache";
import { EFFECTIVE_DEFAULTS } from "../src/settingsDelta";
import type { BeautyTasksSettings } from "../src/types";

interface MockEntry {
  file: TFile;
  content: string;
  fm: Record<string, unknown>;
}

function parseFm(content: string): Record<string, unknown> {
  const m = content.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return {};
  const out: Record<string, unknown> = {};
  for (const line of m[1].split("\n")) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const raw = line.slice(idx + 1).trim();
    try { out[key] = JSON.parse(raw); } catch { out[key] = raw; }
  }
  return out;
}

function fixture() {
  const root = Object.assign(new TFolder(), { path: "", name: "", children: [] as TAbstractFile[] });
  const folders = new Map<string, TFolder>([["", root]]);
  const entries = new Map<string, MockEntry>();

  const makeFile = (path: string): TFile => {
    const name = path.split("/").pop()!;
    const dot = name.lastIndexOf(".");
    const basename = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot + 1) : "md";
    return Object.assign(new TFile(), { path, name, basename, extension });
  };

  const ensureDir = (dirPath: string): TFolder => {
    if (!dirPath) return root;
    const existing = folders.get(dirPath);
    if (existing) return existing;
    const slash = dirPath.lastIndexOf("/");
    const parentPath = slash >= 0 ? dirPath.slice(0, slash) : "";
    const parent = ensureDir(parentPath);
    const name = slash >= 0 ? dirPath.slice(slash + 1) : dirPath;
    const folder = Object.assign(new TFolder(), { path: dirPath, name, parent, children: [] as TAbstractFile[] });
    folders.set(dirPath, folder);
    return folder;
  };

  const syncTree = (): void => {
    for (const folder of folders.values()) folder.children = [];
    for (const [dirPath, folder] of folders.entries()) {
      if (!dirPath) continue;
      const slash = dirPath.lastIndexOf("/");
      const parent = folders.get(slash >= 0 ? dirPath.slice(0, slash) : "") ?? root;
      folder.parent = parent;
      parent.children.push(folder);
    }
    for (const [filePath, entry] of entries.entries()) {
      const slash = filePath.lastIndexOf("/");
      const parent = folders.get(slash >= 0 ? filePath.slice(0, slash) : "") ?? root;
      entry.file.parent = parent;
      parent.children.push(entry.file);
    }
  };

  const addNote = (path: string, fm: Record<string, unknown>, body = ""): MockEntry => {
    const slash = path.lastIndexOf("/");
    if (slash >= 0) ensureDir(path.slice(0, slash));
    const file = makeFile(path);
    const content = "---\n" + Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n") + "\n---\n" + body;
    const entry: MockEntry = { file, content, fm: { ...fm } };
    entries.set(path, entry);
    syncTree();
    return entry;
  };

  const app = {
    vault: {
      getRoot: () => root,
      getMarkdownFiles: () => [...entries.values()].map((e) => e.file),
      getAbstractFileByPath: (path: string) => entries.get(path)?.file ?? folders.get(path) ?? null,
      createFolder: async (path: string) => {
        if (entries.has(path) || folders.has(path)) throw new Error("Already exists");
        ensureDir(path);
        syncTree();
      },
      create: async (path: string, text: string) => {
        if (entries.has(path) || folders.has(path)) throw new Error("Already exists");
        const slash = path.lastIndexOf("/");
        if (slash >= 0) ensureDir(path.slice(0, slash));
        const file = makeFile(path);
        const entry: MockEntry = { file, content: text, fm: parseFm(text) };
        entries.set(path, entry);
        syncTree();
        return file;
      },
      process: async (file: TFile, fn: (c: string) => string) => {
        const entry = entries.get(file.path);
        if (!entry) return "";
        entry.content = fn(entry.content);
        return entry.content;
      },
    },
    fileManager: {
      processFrontMatter: async (file: TFile, fn: (fm: Record<string, unknown>) => void) => {
        const entry = entries.get(file.path);
        if (!entry) return;
        fn(entry.fm);
        noteScanChanged(app, file);
      },
      renameFile: async (target: TAbstractFile, nextPath: string) => {
        if (entries.has(nextPath) || folders.has(nextPath)) throw new Error("Target exists");
        const oldPath = target.path;
        if (target instanceof TFile) {
          const entry = entries.get(oldPath);
          if (!entry) throw new Error("Missing file");
          entries.delete(oldPath);
          const name = nextPath.split("/").pop()!;
          const dot = name.lastIndexOf(".");
          target.path = nextPath;
          target.name = name;
          target.basename = dot > 0 ? name.slice(0, dot) : name;
          entries.set(nextPath, entry);
          syncTree();
          noteScanGone(oldPath);
          noteScanChanged(app, target);
          return;
        }
        if (target instanceof TFolder) {
          const prefix = oldPath + "/";
          const movedFolders = [...folders.entries()].filter(([p]) => p === oldPath || p.startsWith(prefix));
          for (const [p] of movedFolders) folders.delete(p);
          for (const [p, f] of movedFolders) {
            const np = nextPath + p.slice(oldPath.length);
            f.path = np;
            f.name = np.split("/").pop() ?? np;
            folders.set(np, f);
          }
          const movedEntries = [...entries.entries()].filter(([p]) => p.startsWith(prefix));
          for (const [p] of movedEntries) entries.delete(p);
          for (const [p, e] of movedEntries) {
            const np = nextPath + p.slice(oldPath.length);
            e.file.path = np;
            entries.set(np, e);
          }
          syncTree();
          noteScanGone(oldPath);
        }
      },
    },
    metadataCache: {
      getFileCache: (file: TFile) => {
        const entry = entries.get(file.path);
        return entry ? { frontmatter: entry.fm } : null;
      },
      getFirstLinkpathDest: () => null,
    },
  } as unknown as App;

  const settings: BeautyTasksSettings = { ...EFFECTIVE_DEFAULTS };
  return { app, settings, entries, folders, addNote };
}

describe("createProjectNote and renameProjectNote across projectNameMode", () => {
  it("preserves existing filename mode behavior", async () => {
    const { app, settings, entries } = fixture();
    setProjectNaming(app, settings);

    const created = await createProjectNote(app, settings, "Website Relaunch");
    expect(created).toBe("BeautyTasks/Projects/Website Relaunch.md");
    expect(entries.get(created)?.fm.title).toBeUndefined();
    expect(projectLabel(app, created)).toBe("Website Relaunch");

    const renamed = await renameProjectNote(app, created, "Website 2027", settings);
    expect(renamed).toBe("Website 2027");
    expect(entries.has(created)).toBe(false);
    expect(entries.has("BeautyTasks/Projects/Website 2027.md")).toBe(true);
    expect(projectLabel(app, "BeautyTasks/Projects/Website 2027.md")).toBe("Website 2027");
  });

  it("writes and updates the configured frontmatter property without renaming files in property mode", async () => {
    const { app, settings, entries, addNote } = fixture();
    settings.projectNameMode = "property";
    settings.projectNameProperty = "title";
    setProjectNaming(app, settings);

    const created = await createProjectNote(app, settings, "Q1: Sales / Ops");
    expect(created).toBe("BeautyTasks/Projects/Q1 Sales Ops.md");
    expect(entries.get(created)?.fm.title).toBe("Q1: Sales / Ops");
    expect(projectLabel(app, created)).toBe("Q1: Sales / Ops");

    const folderProj = addNote("Clients/Sales/PROJECT.md", { type: "project", title: "Sales Pilot CRM" }, "\n# Sales Pilot CRM\n\nBody\n");
    noteScanChanged(app, folderProj.file);
    expect(projectLabel(app, "Clients/Sales/PROJECT.md")).toBe("Sales Pilot CRM");

    const renamed = await renameProjectNote(app, "Clients/Sales/PROJECT.md", "Sales CRM v2", settings);
    expect(renamed).toBe("Sales CRM v2");
    expect(entries.has("Clients/Sales/PROJECT.md")).toBe(true);
    expect(entries.get("Clients/Sales/PROJECT.md")?.fm.title).toBe("Sales CRM v2");
    expect(entries.get("Clients/Sales/PROJECT.md")?.content).toContain("# Sales CRM v2");
    expect(projectLabel(app, "Clients/Sales/PROJECT.md")).toBe("Sales CRM v2");
  });

  it("creates dedicated project/area folders with collision suffixes in folder mode", async () => {
    const { app, settings, entries } = fixture();
    settings.projectNameMode = "folder";
    setProjectNaming(app, settings);

    const p1 = await createProjectNote(app, settings, "Alpha", false);
    const p2 = await createProjectNote(app, settings, "Alpha", false);
    const area = await createProjectNote(app, settings, "Health", true);

    expect(p1).toBe("BeautyTasks/Projects/Alpha/PROJECT.md");
    expect(p2).toBe("BeautyTasks/Projects/Alpha 2/PROJECT.md");
    expect(area).toBe("BeautyTasks/Projects/Health/AREA.md");
    expect(projectLabel(app, p1)).toBe("Alpha");
    expect(projectLabel(app, p2)).toBe("Alpha 2");
    expect(projectLabel(app, area)).toBe("Health");
    expect(entries.get(area)?.fm.type).toBe("area");
  });

  it("renames dedicated parent folders safely in folder mode and rejects shared or colliding folders", async () => {
    const { app, settings, entries, addNote } = fixture();
    settings.projectNameMode = "folder";
    setProjectNaming(app, settings);

    const p1 = await createProjectNote(app, settings, "Alpha", false);
    await createProjectNote(app, settings, "Beta", false);

    // Collision (case-insensitive) is rejected cleanly.
    expect(await renameProjectNote(app, p1, "beta", settings)).toBeNull();
    expect(entries.has(p1)).toBe(true);

    // Renaming a dedicated folder moves PROJECT.md and updates display name.
    expect(await renameProjectNote(app, p1, "Gamma", settings)).toBe("Gamma");
    expect(entries.has("BeautyTasks/Projects/Gamma/PROJECT.md")).toBe(true);
    expect(projectLabel(app, "BeautyTasks/Projects/Gamma/PROJECT.md")).toBe("Gamma");

    // A note sitting directly in settings.projectsFolder must NEVER rename projectsFolder.
    addNote("BeautyTasks/Projects/Flat.md", { type: "project" });
    expect(await renameProjectNote(app, "BeautyTasks/Projects/Flat.md", "Oops", settings)).toBeNull();
    expect(entries.has("BeautyTasks/Projects/Flat.md")).toBe(true);

    // A folder shared directly by two project notes must not be renamed either.
    addNote("Shared/One.md", { type: "project" });
    addNote("Shared/Two.md", { type: "project" });
    expect(await renameProjectNote(app, "Shared/One.md", "RenamedShared", settings)).toBeNull();
    expect(entries.has("Shared/One.md")).toBe(true);

    // A vault-root project falls back to renaming its filename (which drives its display name).
    addNote("RootProj.md", { type: "project" });
    expect(await renameProjectNote(app, "RootProj.md", "RootRenamed", settings)).toBe("RootRenamed");
    expect(entries.has("RootRenamed.md")).toBe(true);
    expect(projectLabel(app, "RootRenamed.md")).toBe("RootRenamed");
  });

  it("shows exact display name immediately before metadataCache parses a newly created project", async () => {
    const { app, settings, entries } = fixture();
    settings.projectNameMode = "property";
    settings.projectNameProperty = "title";
    setProjectNaming(app, settings);

    // Simulate cold metadataCache right after vault.create
    (app.metadataCache as unknown as { getFileCache: () => null }).getFileCache = () => null;
    const created = await createProjectNote(app, settings, "Q1: Sales / Ops");
    expect(entries.has(created)).toBe(true);
    expect(projectLabel(app, created)).toBe("Q1: Sales / Ops");
  });
});
