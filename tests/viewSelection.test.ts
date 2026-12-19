import { expect, it } from "vitest";
import { calendarTasks, expandedRows } from "../src/viewSelection";

it("includes unpainted rows and expanded descendants once even with cyclic links", () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({ path: String(i) }));
  const child = { path: "child" };
  const all = expandedRows(rows, row => row === child ? [rows[0]] : [child]);
  expect(all).toHaveLength(501);
  expect(all).toContain(rows[499]);
});

it("limits calendar selection to grid days and the open panel", () => {
  const days = new Map([["2026-01-01", [1, 2]], ["2026-12-31", [3]], ["2027-01-01", [4]]]);
  expect(calendarTasks(days, ["2026-12-31", "2027-01-01"], null, [5])).toEqual([3, 4, 5]);
  expect(calendarTasks(days, [], "2026", [])).toEqual([1, 2, 3]);
});
