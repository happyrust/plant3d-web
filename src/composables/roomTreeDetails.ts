import type { SpatialTreeRead, SpatialTreeResult } from '@/api/genModelSpatialApi';

import { assertCompatibleTree, mergeTreeLeaves, SpatialRevisionError, treeLeafKey } from '@/composables/spatialTree';

const MAX_CONCURRENT_READS = 3;

/** 一间房的同一版树。新版本和 reset 各自创建独立的读取状态。 */
export class RoomTreeDetails {
  tree?: SpatialTreeResult;
  private readonly pages = new Set<number>();
  private readonly pageBySelector = new Map<string, number>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly waiting: (() => void)[] = [];
  private active = 0;
  private invalidated?: Error;
  private readonly controller = new AbortController();

  constructor(
    private readonly fetch: (only: SpatialTreeRead, signal: AbortSignal) => Promise<SpatialTreeResult>,
    private readonly publish: (tree: SpatialTreeResult) => void,
  ) {}

  invalidate(error: Error) {
    this.invalidated = error;
    this.controller.abort();
  }

  get limited() {
    return Boolean(this.tree?.truncated_candidates || this.tree?.tubes_truncated);
  }

  retryPages() {
    this.pages.clear();
    this.pageBySelector.clear();
  }

  read(only?: SpatialTreeRead): Promise<void> {
    if (this.invalidated) return Promise.reject(this.invalidated);
    if (!only && this.tree) return Promise.resolve();
    const selector = only ?? { leafPage: 1 };
    const key = 'leafPage' in selector ? 'page:' + selector.leafPage : treeLeafKey(selector);
    if ('leafPage' in selector && this.pages.has(selector.leafPage)) return Promise.resolve();
    const current = this.pending.get(key);
    if (current) return current;
    const run = this.request(selector).finally(() => this.pending.delete(key));
    this.pending.set(key, run);
    return run;
  }

  private async request(selector: SpatialTreeRead) {
    if (this.active >= MAX_CONCURRENT_READS) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active++;
    }
    try {
      if (this.invalidated) throw this.invalidated;
      const result = await this.fetch(selector, this.controller.signal);
      if (this.invalidated) throw this.invalidated;
      if (!result.success) throw new Error(result.error || '房间明细取数失败');
      // 另一个选择器可能已在等待期间返回，只能合入此刻最新的树。
      let tree = result;
      if (this.tree) {
        assertCompatibleTree(this.tree, result, selector, this.pageBySelector);
        tree = mergeTreeLeaves(this.tree, result);
      } else {
        const pages = result.leaf_pages;
        if (pages !== undefined && (!Number.isSafeInteger(pages) || pages < 1 || pages > result.leaf_count)) {
          throw new Error('房间明细批数无效，请重试');
        }
        // 旧服务忽略 leaf_page，超限时只返回骨架，不要求首批带明细。
        if (pages !== undefined || result.rooms.some(room => room.specs.some(spec =>
          spec.unit_types.some(type => type.units.some(unit => unit.elements))
          || spec.others.by_noun.some(group => group.elements)))) {
          assertCompatibleTree(result, result, selector, this.pageBySelector);
        }
      }
      this.publish(tree);
      this.tree = tree;
      if ('leafPage' in selector) this.pages.add(selector.leafPage);
    } catch (error) {
      if (this.invalidated) throw this.invalidated;
      if (error instanceof SpatialRevisionError) this.invalidate(error);
      throw error;
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}
