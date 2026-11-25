import { describe, expect, it } from "vitest";
import { DEFAULT_CRITERIA, matchesTask } from "../src/filterEngine";
import { readCriteria, writeCriteria } from "../src/pageOptions";
import type { Task } from "../src/types";

describe("custom property filters", () => {
  const task = (properties: Record<string, unknown>, status = "todo") => ({
    status, priority: "normal", labels: [], project: null, title: "Test", description: "", properties,
  }) as Task;

  it("combines ownership, origin and status with exact scalar types", () => {
    const criteria = { ...DEFAULT_CRITERIA, statuses: ["todo"], properties: { owner: "human", created_by: "agent", active: false, batch: 0 } };
    const properties = { owner: "human", created_by: "agent", active: false, batch: 0 };
    expect(matchesTask(task(properties), criteria, "2026-11-25")).toBe(true);
    expect(matchesTask(task(properties, "done"), criteria, "2026-11-25")).toBe(false);
    expect(matchesTask(task({ ...properties, batch: "0" }), criteria, "2026-11-25")).toBe(false);
    expect(matchesTask(task({ ...properties, owner: "agent" }), criteria, "2026-11-25")).toBe(false);
  });

  it("matches missing or null, preserving workspace and saved-filter serialization", () => {
    const rules = { owner: null, created_by: "agent" };
    const fm: Record<string, unknown> = {};
    writeCriteria(fm, { ...DEFAULT_CRITERIA, properties: rules });
    const criteria = readCriteria(fm);
    expect(criteria.properties).toEqual(rules);
    expect(matchesTask(task({ created_by: "agent" }), criteria, "2026-11-25")).toBe(true);
    expect(matchesTask(task({ owner: null, created_by: "agent" }), criteria, "2026-11-25")).toBe(true);
    expect(matchesTask(task({ owner: "", created_by: "agent" }), criteria, "2026-11-25")).toBe(false);
    writeCriteria(fm, DEFAULT_CRITERIA);
    expect(fm).not.toHaveProperty("properties");
  });

  it("does not reinterpret a legacy basename filter as either of two same-named projects", () => {
    const a = { ...task({}), project: "First/PROJECT.md", legacyProjectName: null };
    const b = { ...a, project: "Second/PROJECT.md" };
    const criteria = { ...DEFAULT_CRITERIA, projects: [a.project] };
    expect(matchesTask(a, criteria, "2026-11-25")).toBe(true);
    expect(matchesTask(b, criteria, "2026-11-25")).toBe(false);
    expect(matchesTask(a, { ...criteria, projects: ["PROJECT"] }, "2026-11-25")).toBe(false);
  });
});
