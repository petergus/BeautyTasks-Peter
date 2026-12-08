import { describe, it, expect } from "vitest";
import { App, TFile } from "obsidian";
import { resolveProjectPath, isProjectType, projectLabel, setProjectNaming, allProjItems } from "../src/taskService";
import { noteScanChanged, noteScanGone } from "../src/scanCache";

const source = "First/Tasks/Some task.md";
const note = (path: string, frontmatter: Record<string, unknown>) =>
  Object.assign(new TFile(), { path, basename: path.split("/").pop()!.slice(0, -3), frontmatter });

function fixture() {
  const a = note("First/PROJECT.md", { type: "project", title: "Shared" });
  const b = note("Second/PROJECT.md", { type: "area", title: "Shared" });
  const abos = note("Projects/Abos.md", { type: "project" });
  const foreign = note("Items/Abos.md", { type: "note" });
  const files = [a, b, abos, foreign];
  const app = {
    vault: { getMarkdownFiles: () => files },
    metadataCache: {
      getFileCache: (f: typeof a) => ({ frontmatter: f.frontmatter }),
      getFirstLinkpathDest: (target: string, from: string) => {
        if (target === "../PROJECT" && from === source) return a;
        if (target === "Abos") return foreign;
        if (target === "PROJECT") return b;
        return null;
      },
    },
  } as unknown as App;
  return { app, a, b };
}

describe("project identity and display names", () => {
  it("keeps identical filenames and titles separate and uses native relative link resolution", () => {
    const { app, a, b } = fixture();
    expect(resolveProjectPath(app, "[[First/PROJECT.md]]", source)).toBe(a.path);
    expect(resolveProjectPath(app, "[[Second/PROJECT|Alias]]", source)).toBe(b.path);
    expect(resolveProjectPath(app, "[[../PROJECT#Heading]]", source)).toBe(a.path);
    expect(resolveProjectPath(app, "[[PROJECT]]", source)).toBeNull();
    expect(resolveProjectPath(app, "[[Missing/PROJECT]]", source)).toBeNull();
  });

  it("keeps unique legacy links case-insensitive and filters out foreign notes", () => {
    const { app } = fixture();
    expect(resolveProjectPath(app, "[[Abos]]", source)).toBe("Projects/Abos.md");
    expect(resolveProjectPath(app, "[[aBoS]]", source)).toBe("Projects/Abos.md");
    expect(resolveProjectPath(app, "[[Items/Abos]]", source)).toBeNull();
    expect(resolveProjectPath(app, "Abos", source)).toBeNull();
  });

  it("refreshes titles, falls back for invalid values, and follows folder renames", () => {
    const { app, a, b } = fixture();
    expect(projectLabel(app, a.path)).toBe("PROJECT");
    setProjectNaming(app, { projectNameMode: "property", projectNameProperty: "title" });
    expect(projectLabel(app, a.path, true)).toBe("Shared (First/PROJECT.md)");
    expect(projectLabel(app, b.path, true)).toBe("Shared (Second/PROJECT.md)");

    a.frontmatter.title = ["invalid"];
    noteScanChanged(app, a);
    expect(projectLabel(app, a.path, true)).toBe("First");
    expect(projectLabel(app, b.path, true)).toBe("Shared");
    expect(projectLabel(app, "Projects/Abos.md", true)).toBe("Abos");

    setProjectNaming(app, { projectNameMode: "folder", projectNameProperty: "title" });
    expect(projectLabel(app, a.path, true)).toBe("First");
    expect(projectLabel(app, b.path, true)).toBe("Second");
    a.path = "Renamed/PROJECT.md";
    noteScanGone("First");
    expect(projectLabel(app, a.path)).toBe("Renamed");
    expect(resolveProjectPath(app, "[[Renamed/PROJECT.md]]", source)).toBe(a.path);
  });

  it("excludes project notes inside excludeFolders including ./ prefixes", () => {
    const { app, a, b } = fixture();
    const deleted = note("delete/OldProject.md", { type: "project", title: "Deleted" });
    (app.vault.getMarkdownFiles() as TFile[]).push(deleted);
    setProjectNaming(app, {
      projectNameMode: "filename",
      projectNameProperty: "title",
      excludeFolders: ["./delete"],
    });
    const paths = allProjItems(app).map((item) => item.path);
    expect(paths).toContain(a.path);
    expect(paths).toContain(b.path);
    expect(paths).not.toContain(deleted.path);
  });
});

describe("isProjectType – was als Projekt-/Bereichs-Verweisziel zählt", () => {
  it("akzeptiert project/area, lehnt Fremd-Schemata und Leeres ab", () => {
    expect(isProjectType("project")).toBe(true);
    expect(isProjectType("area")).toBe(true);
    expect(isProjectType("view")).toBe(false);   // altes Tasks-Plugin-Dashboard
    expect(isProjectType("task")).toBe(false);
    expect(isProjectType(undefined)).toBe(false);
    expect(isProjectType(null)).toBe(false);
  });
});
