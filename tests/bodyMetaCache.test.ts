import { describe, expect, it } from "vitest";
import { App, TFile } from "obsidian";
import { TaskIndex } from "../src/taskIndex";
import { BeautyTasksSettings, DEFAULT_SETTINGS } from "../src/types";

(globalThis as unknown as { window: unknown }).window = globalThis;

interface MockTaskFile {
  file: TFile;
  fm: Record<string, unknown>;
  content: string;
}

function makeMockFile(path: string, content: string, mtime: number, fm: Record<string, unknown> = { type: "task", status: "todo" }): MockTaskFile {
  const name = path.split("/").pop()!;
  const basename = name.replace(/\.md$/, "");
  const file = Object.assign(new TFile(), {
    path,
    name,
    basename,
    extension: "md",
    stat: { ctime: mtime, mtime, size: content.length },
  });
  return { file, fm: { ...fm }, content };
}

function createHarness(items: MockTaskFile[]) {
  const readPaths: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const find = (path: string) => items.find((i) => i.file.path === path);
  const noop = () => ({});

  const app = {
    vault: {
      getMarkdownFiles: () => items.map((i) => i.file),
      cachedRead: async (f: TFile) => {
        readPaths.push(f.path);
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await Promise.resolve();
        inFlight--;
        return find(f.path)?.content ?? "";
      },
      on: noop,
      offref: () => {},
    },
    metadataCache: {
      getFileCache: (f: TFile) => {
        const hit = find(f.path);
        return hit ? { frontmatter: hit.fm } : null;
      },
      getFirstLinkpathDest: () => null,
      on: noop,
      offref: () => {},
    },
  } as unknown as App;

  const settings: BeautyTasksSettings = { ...DEFAULT_SETTINGS, excludeFolders: [] };
  const index = new TaskIndex(app, () => settings);
  return { index, settings, readPaths, getMaxInFlight: () => maxInFlight };
}

const flushAsync = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("TaskIndex body-meta caching and bounded concurrency", () => {
  it("skips cachedRead on rebuilds when mtime, size, and title are unchanged, and re-reads only modified tasks", async () => {
    const a = makeMockFile("Items/a.md", "---\ntype: task\n---\n\nAlpha body\n\n> [!log] 2026-06-15 10:00:00\n> Note 1\n", 1000);
    const b = makeMockFile("Items/b.md", "---\ntype: task\n---\n\nBeta body\n", 1000);
    const items = [a, b];
    const { index, readPaths } = createHarness(items);

    index.build();
    await flushAsync();
    expect(readPaths).toEqual(["Items/a.md", "Items/b.md"]);
    expect(index.hasNoteBody("Items/a.md")).toBe(true);
    expect(index.noteSnippetOf("Items/a.md")).toBe("Alpha body");
    expect(index.commentsOf("Items/a.md")).toBe(1);
    expect(index.noteSnippetOf("Items/b.md")).toBe("Beta body");

    // Second build with identical stat/title: zero disk reads, cached values intact.
    readPaths.length = 0;
    index.build();
    await flushAsync();
    expect(readPaths).toEqual([]);
    expect(index.noteSnippetOf("Items/a.md")).toBe("Alpha body");
    expect(index.commentsOf("Items/a.md")).toBe(1);

    // Update b's mtime & content: only b is re-read on rebuild.
    b.content = "---\ntype: task\n---\n\nUpdated beta\n";
    b.file.stat = { ctime: 1000, mtime: 2000, size: b.content.length };
    index.build();
    await flushAsync();
    expect(readPaths).toEqual(["Items/b.md"]);
    expect(index.noteSnippetOf("Items/b.md")).toBe("Updated beta");
    expect(index.noteSnippetOf("Items/a.md")).toBe("Alpha body");

    // Removing a from vault prunes its cached metadata on rebuild.
    items.splice(0, 1);
    readPaths.length = 0;
    index.build();
    await flushAsync();
    expect(readPaths).toEqual([]);
    expect(index.hasNoteBody("Items/a.md")).toBe(false);
    expect(index.noteSnippetOf("Items/a.md")).toBe("");
    expect(index.commentsOf("Items/a.md")).toBe(0);
  });

  it("caps concurrent cachedRead calls during large builds", async () => {
    const items = Array.from({ length: 80 }, (_, i) =>
      makeMockFile(`Items/t${i}.md`, `---\ntype: task\n---\n\nBody ${i}\n`, 1000 + i));
    const { index, readPaths, getMaxInFlight } = createHarness(items);

    index.build();
    await flushAsync();
    expect(readPaths).toHaveLength(80);
    expect(getMaxInFlight()).toBeLessThanOrEqual(32);
    expect(getMaxInFlight()).toBeGreaterThan(1);
    expect(index.noteSnippetOf("Items/t79.md")).toBe("Body 79");
  });
});
