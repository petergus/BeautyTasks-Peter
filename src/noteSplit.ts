/** Pure keyboard-navigation planner for the companion Note Split pane. */

export type NoteSplitKeyAction =
  | { action: "select"; path: string }
  | { action: "edit"; path: string }
  | { action: "toggleDone"; path: string }
  | { action: "focusNote" }
  | { action: "close" };

export function planNoteSplitKey(
  key: string,
  paths: readonly string[],
  currentPath: string | null,
): NoteSplitKeyAction | null {
  if (key === "Escape") return { action: "close" };
  if (key === "ArrowRight" || key === "e") return { action: "focusNote" };
  if (key === "Enter") return currentPath ? { action: "edit", path: currentPath } : null;
  if (key === " ") return currentPath ? { action: "toggleDone", path: currentPath } : null;
  if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "j" && key !== "k") return null;
  if (!paths.length) return null;

  const forward = key === "ArrowDown" || key === "j";
  const idx = currentPath ? paths.indexOf(currentPath) : -1;
  const nextIdx = forward
    ? (idx === -1 ? 0 : Math.min(paths.length - 1, idx + 1))
    : (idx === -1 ? paths.length - 1 : Math.max(0, idx - 1));
  return { action: "select", path: paths[nextIdx] };
}
