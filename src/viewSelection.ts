import type { Task } from "./types";

// Keep each lazy renderer's current source attached to its own view lifetime.
const sources = new WeakMap<HTMLElement, () => Iterable<Task>>();

export function registerTaskSource(el: HTMLElement, source: () => Iterable<Task>): void {
  el.addClass("bt-selection-source");
  sources.set(el, source);
}

export function viewPaths(root: HTMLElement): Set<string> {
  const paths = new Set<string>();
  root.querySelectorAll<HTMLElement>(".bt-selection-source").forEach(el => {
    if (el.closest(".bt-section.is-collapsed")) return;
    const source = sources.get(el);
    if (source) for (const task of source()) paths.add(task.path);
  });
  return paths;
}

export function calendarTasks<T>(days: Map<string, T[]>, grid: string[], year: string | null, panel: T[]): T[] {
  const dates = year ? Array.from(days.keys()).filter(day => day.startsWith(year + "-")) : grid;
  return dates.flatMap(day => days.get(day) ?? []).concat(panel);
}

export function expandedRows<T extends { path: string }>(rows: T[], children: (row: T) => T[]): T[] {
  const result = new Map<string, T>();
  function visit(row: T): void {
    if (result.has(row.path)) return;
    result.set(row.path, row);
    for (const child of children(row)) visit(child);
  }
  rows.forEach(visit);
  return Array.from(result.values());
}
