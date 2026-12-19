export class BulkSelection {
  readonly paths = new Set<string>();
  private anchor?: string;

  toggle(path: string, order: string[], range: boolean): void {
    const from = this.anchor ? order.indexOf(this.anchor) : -1;
    const to = order.indexOf(path);
    if (range && from >= 0 && to >= 0 && from !== to) {
      for (const p of order.slice(Math.min(from, to), Math.max(from, to) + 1)) this.paths.add(p);
    } else if (this.paths.delete(path)) {
      this.anchor = undefined;
    } else {
      this.paths.add(path);
      this.anchor = path;
    }
  }
}
