import { shallowRef } from 'vue';

import type { HistoryManifest, HistoryTree, ModelVersionSource } from '@/model-source/ports';

export type HistoryTreeFrame = {
  source: ModelVersionSource;
  manifest: HistoryManifest;
  tree?: HistoryTree;
  pause: () => void;
  drill?: (node: HistoryTree['nodes'][number]) => Promise<void>;
  previousSide?: (at: number, id: string, parent: string | null) => void;
  inspect?: boolean;
  focus?: { refno: string; parent: string | null; sesno: number } | null;
  keys?: import('@/model-source/ports').HistoryChangeKey[];
};

// Only publish frames already committed to the viewer. The scrub cursor can
// be ahead of it while a drag, request or upload is pending.
export const historyTreeFrame = shallowRef<HistoryTreeFrame | null>(null);
