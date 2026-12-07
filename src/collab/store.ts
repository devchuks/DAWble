/**
 * Read side of the project for React and the audio engine.
 *
 * Snapshots are immutable and share unchanged parts: after an edit, only the roots that
 * transaction touched are read again, and within patterns only the patterns it touched get new
 * objects, so components that read other parts don't re-render
 * (docs/04-collaboration.md#react-binding). Never hold Y types outside this file.
 *
 * Every root comes from the registry in `shared/model/`, so a new root needs nothing here.
 */
import * as Y from "yjs";
import { useSyncExternalStore } from "react";
import type { PatternSnapshot, ProjectSnapshot } from "../../shared/doc";
import { ROOT_SPECS, type RootSpec } from "../../shared/model";

export class ProjectStore {
  private snapshot: ProjectSnapshot;
  private readonly parts = new Map<string, Partial<ProjectSnapshot>>();
  private readonly listeners = new Set<() => void>();
  /** Root name → keys touched since the last build (top-level ids for a nested root). */
  private touched = new Map<string, Set<string>>();
  private readonly unobserve: (() => void)[] = [];

  private readonly onAfterTransaction = () => {
    if (!this.touched.size) return;
    this.snapshot = this.build();
    this.touched = new Map();
    this.listeners.forEach((l) => l());
  };

  constructor(readonly doc: Y.Doc) {
    this.snapshot = this.build(true);
    for (const root of ROOT_SPECS) this.watch(root);
    doc.on("afterTransaction", this.onAfterTransaction);
  }

  private touch(root: string, key: string) {
    let keys = this.touched.get(root);
    if (!keys) this.touched.set(root, (keys = new Set()));
    keys.add(key);
  }

  private watch(root: RootSpec) {
    const map = this.doc.getMap<unknown>(root.name);
    if (root.observe === "flat") {
      const onChange = (event: Y.YMapEvent<unknown>) => event.changes.keys.forEach((_c, key) => this.touch(root.name, key));
      map.observe(onChange);
      this.unobserve.push(() => map.unobserve(onChange));
    } else {
      const onChange = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
        for (const event of events) {
          if (event.target === map) (event as Y.YMapEvent<unknown>).changes.keys.forEach((_c, key) => this.touch(root.name, key));
          else if (typeof event.path[0] === "string") this.touch(root.name, event.path[0]);
        }
      };
      map.observeDeep(onChange);
      this.unobserve.push(() => map.unobserveDeep(onChange));
    }
  }

  private build(all = false): ProjectSnapshot {
    for (const root of ROOT_SPECS) {
      const touched = all ? "all" : this.touched.get(root.name);
      if (!touched) continue; // untouched: keep its part, objects and all
      this.parts.set(root.name, root.read(this.doc.getMap(root.name), this.parts.get(root.name), touched));
    }
    return Object.assign({}, ...this.parts.values()) as ProjectSnapshot;
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly get = () => this.snapshot;

  pattern(id: string | null): PatternSnapshot | undefined {
    return id ? this.snapshot.patterns.find((p) => p.id === id) : undefined;
  }

  destroy() {
    this.unobserve.forEach((u) => u());
    this.doc.off("afterTransaction", this.onAfterTransaction);
    this.listeners.clear();
  }
}

export function useProject(store: ProjectStore): ProjectSnapshot {
  return useSyncExternalStore(store.subscribe, store.get);
}
