import { describe, expect, it } from "vitest";
import { activeFacetCount, DEFAULT_CRITERIA, matchesTask } from "../src/filterEngine";
import { readCriteria, writeCriteria } from "../src/pageOptions";
import {
  parsePropertyKeyList,
  visiblePropertyBadges,
  editablePropertyKeys,
  collectPropertyKeys,
  collectPropertyValues,
  parseScalarValue,
  criteriaToPropertyRows,
  propertyRowsToCriteria,
} from "../src/taskProperties";
import { taskSearchText } from "../src/searchModal";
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

  it("parses visible property keys, filters reserved keys, and resolves scalar badges", () => {
    expect(parsePropertyKeyList("owner, status, created_by\nowner, due, priority")).toEqual(["owner", "created_by"]);
    expect(visiblePropertyBadges({ owner: "agent", created_by: "human", empty: "  ", arr: ["x"] }, ["owner", "empty", "arr", "missing"]))
      .toEqual([{ key: "owner", value: "agent" }]);
  });

  it("merges editable keys, collects distinct vault values, parses scalars, and indexes properties for search", () => {
    expect(editablePropertyKeys({ extra: 3, complex: ["a"] }, ["owner"], { created_by: "human" }))
      .toEqual(["owner", "created_by", "extra"]);

    const tasks = [
      task({ owner: "agent", effort: 2 }),
      task({ owner: "human", effort: 1 }),
      task({ owner: "agent" }),
    ];
    expect(collectPropertyValues(tasks, { owner: "human" }, "owner")).toEqual(["agent", "human"]);
    expect(collectPropertyValues(tasks, {}, "effort")).toEqual([1, 2]);

    expect(parseScalarValue("  ")).toBeNull();
    expect(parseScalarValue("true")).toBe(true);
    expect(parseScalarValue("false")).toBe(false);
    expect(parseScalarValue("42")).toBe(42);
    expect(parseScalarValue("agent")).toBe("agent");

    const text = taskSearchText(
      { ...task({ owner: "agent", created_by: "human" }), title: "Draft memo", description: "Q4 summary" },
      "Follow up note",
    );
    expect(text).toContain("Draft memo");
    expect(text).toContain("Q4 summary");
    expect(text).toContain("Follow up note");
    expect(text).toContain("owner:agent");
    expect(text).toContain("created_by:human");
  });

  it("supports propertiesNot (is_not and not_empty), activeFacetCount, and structured row round-trips", () => {
    const criteria = {
      ...DEFAULT_CRITERIA,
      properties: { created_by: "human" },
      propertiesNot: { owner: "agent", reviewed: null },
    };
    expect(activeFacetCount(criteria)).toBe(1);
    expect(activeFacetCount({ ...DEFAULT_CRITERIA, propertiesNot: { owner: "agent" } })).toBe(1);

    // Matches: created_by=human, owner!=agent (or missing), reviewed is set (not null/missing).
    expect(matchesTask(task({ created_by: "human", owner: "human", reviewed: true }), criteria, "2026-11-25")).toBe(true);
    expect(matchesTask(task({ created_by: "human", reviewed: false }), criteria, "2026-11-25")).toBe(true);
    expect(matchesTask(task({ created_by: "human", owner: "agent", reviewed: true }), criteria, "2026-11-25")).toBe(false);
    expect(matchesTask(task({ created_by: "human", owner: "human" }), criteria, "2026-11-25")).toBe(false);

    // Round-trip through pageOptions frontmatter serialization.
    const fm: Record<string, unknown> = {};
    writeCriteria(fm, criteria);
    expect(fm.properties).toEqual({ created_by: "human" });
    expect(fm.properties_not).toEqual({ owner: "agent", reviewed: null });
    const reread = readCriteria(fm);
    expect(reread.properties).toEqual({ created_by: "human" });
    expect(reread.propertiesNot).toEqual({ owner: "agent", reviewed: null });

    // Round-trip through structured UI filter rows.
    const rows = criteriaToPropertyRows({ created_by: "human", empty_key: null }, { owner: "agent", reviewed: null });
    expect(rows).toEqual([
      { key: "created_by", op: "is", value: "human" },
      { key: "empty_key", op: "empty", value: "" },
      { key: "owner", op: "is_not", value: "agent" },
      { key: "reviewed", op: "not_empty", value: "" },
    ]);
    expect(propertyRowsToCriteria([
      ...rows,
      { key: "status", op: "is", value: "todo" }, // reserved key ignored
      { key: "incomplete", op: "is", value: "  " }, // blank value ignored
      { key: "batch", op: "is", value: "3" },
    ])).toEqual({
      properties: { created_by: "human", empty_key: null, batch: 3 },
      propertiesNot: { owner: "agent", reviewed: null },
    });

    // Key discovery ordering: visible -> defaults -> discovered alphabetical.
    expect(collectPropertyKeys(
      [task({ zeta: 1, alpha: "x", nested: ["skip"] })],
      ["owner"],
      { created_by: "human" },
    )).toEqual(["owner", "created_by", "alpha", "zeta"]);
  });
});
