import { describe, expect, it } from "vitest";
import { planNoteSplitKey } from "../src/noteSplit";

describe("planNoteSplitKey", () => {
  const paths = ["a.md", "b.md", "c.md"];

  it("navigates forward and backward with Arrow keys and j/k, clamping at ends", () => {
    expect(planNoteSplitKey("ArrowDown", paths, null)).toEqual({ action: "select", path: "a.md" });
    expect(planNoteSplitKey("j", paths, "a.md")).toEqual({ action: "select", path: "b.md" });
    expect(planNoteSplitKey("ArrowDown", paths, "c.md")).toEqual({ action: "select", path: "c.md" });

    expect(planNoteSplitKey("ArrowUp", paths, null)).toEqual({ action: "select", path: "c.md" });
    expect(planNoteSplitKey("k", paths, "b.md")).toEqual({ action: "select", path: "a.md" });
    expect(planNoteSplitKey("ArrowUp", paths, "a.md")).toEqual({ action: "select", path: "a.md" });
  });

  it("handles edit (Enter), toggle done (Space), focus note (ArrowRight/e), and close (Escape)", () => {
    expect(planNoteSplitKey("Enter", paths, "b.md")).toEqual({ action: "edit", path: "b.md" });
    expect(planNoteSplitKey("Enter", paths, null)).toBeNull();
    expect(planNoteSplitKey(" ", paths, "b.md")).toEqual({ action: "toggleDone", path: "b.md" });
    expect(planNoteSplitKey(" ", paths, null)).toBeNull();
    expect(planNoteSplitKey("ArrowRight", paths, "b.md")).toEqual({ action: "focusNote" });
    expect(planNoteSplitKey("e", paths, null)).toEqual({ action: "focusNote" });
    expect(planNoteSplitKey("Escape", paths, "b.md")).toEqual({ action: "close" });
  });

  it("returns null for unrelated keys or empty path lists on movement", () => {
    expect(planNoteSplitKey("x", paths, "a.md")).toBeNull();
    expect(planNoteSplitKey("ArrowDown", [], null)).toBeNull();
    expect(planNoteSplitKey("j", [], "a.md")).toBeNull();
  });
});
