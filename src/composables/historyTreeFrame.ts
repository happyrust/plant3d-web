import { shallowRef } from 'vue';

import type { HistoryManifest, HistoryTree, ModelVersionSource } from '@/model-source/ports';

export type HistoryTreeFrame = {
  source: ModelVersionSource;
  manifest: Pick<HistoryManifest, 'dbnum' | 'sesno' | 'refno' | 'revision' | 'exists'> & Partial<HistoryManifest>;
  tree?: HistoryTree;
  pause: () => void;
  drill?: (node: HistoryTree['nodes'][number]) => Promise<void>;
  previousSide?: (at: number, id: string, parent: string | null) => void;
  inspect?: boolean;
  focus?: { refno: string; parent: string | null; sesno: number } | null;
  keys?: import('@/model-source/ports').HistoryChangeKey[];
};

// The first preview has no authoritative changes or subtree totals. During
// later seeks the tree stays with the last frame committed to the viewer.
export const historyTreeFrame = shallowRef<HistoryTreeFrame | null>(null);
