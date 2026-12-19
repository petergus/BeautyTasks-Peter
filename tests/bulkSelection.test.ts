import { expect, it } from "vitest";
import { BulkSelection } from "../src/bulkSelection";

it("selects a reverse range once per note and toggles individual tasks off", () => {
  const selection = new BulkSelection();
  const order = ["a", "b", "b", "c", "d"];
  selection.toggle("c", order, true);
  selection.toggle("a", order, true);
  expect([...selection.paths]).toEqual(["c", "a", "b"]);
  selection.toggle("b", order, false);
  expect([...selection.paths]).toEqual(["c", "a"]);
});

it("falls back to individual selection when the anchor disappears", () => {
  const selection = new BulkSelection();
  selection.toggle("a", [], false);
  selection.toggle("c", ["b", "c"], true);
  expect([...selection.paths]).toEqual(["a", "c"]);
});

it("prunes stale paths and clears a stale anchor", () => {
  const selection = new BulkSelection();
  selection.toggle("a", ["a", "b", "c"], false);
  selection.toggle("b", ["a", "b", "c"], false);
  expect(selection.prune((p) => p !== "b")).toBe(true);
  expect([...selection.paths]).toEqual(["a"]);
  expect(selection.prune((p) => p === "a")).toBe(false);
  // Stale anchor "b" was cleared, so shift-clicking "c" toggles only "c" (not range)
  selection.toggle("c", ["a", "b", "c"], true);
  expect([...selection.paths]).toEqual(["a", "c"]);
});
