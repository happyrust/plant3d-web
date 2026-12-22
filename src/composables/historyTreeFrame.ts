import { shallowRef } from 'vue';

import type { HistoryManifest, HistoryTree, ModelVersionSource } from '@/model-source/ports';

export type HistoryTreeFrame = {
  source: ModelVersionSource;
  manifest: HistoryManifest;
  tree?: HistoryTree;
  pause: () => void;
};

// Only publish frames already committed to the viewer. The scrub cursor can
// be ahead of it while a drag, request or upload is pending.
export const historyTreeFrame = shallowRef<HistoryTreeFrame | null>(null);
