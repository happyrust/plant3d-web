import { computed, onScopeDispose, shallowRef, watch } from 'vue';

import type { CheckState, TreeNode } from './useModelTree';

import { followsMbdModel, normalizeMbdRefnos, parseMbdRefnos } from '@/utils/mbdRefnoParam';
import { toRefnoKey } from '@/utils/refnoKey';
import { parseRefnoList, SHOW_REFNO_PARAM } from '@/utils/refnoListParam';

type VisibleTree = {
  nodesById: { value: Readonly<Record<string, Pick<TreeNode, 'type' | 'childrenIds'>>> };
  getCheckState(id: string): CheckState;
  hasCompleteChildren(id: string): boolean;
};

type SceneInputs = {
  tree(): VisibleTree | null;
  loaded(): readonly { refno: string; loaded: boolean; loadedAt?: number }[];
  branches(pipe: string, signal: AbortSignal): Promise<readonly string[]>;
  onError(pipe: string, error: unknown): void;
};

type ModelRoots = {
  direct: string;
  hasRoots: boolean;
  targets: readonly string[];
};

const automaticSubjects = new Set(['BRAN', 'PIPE', 'EQUI', 'SUPPO', ':SUPP', 'STRU', 'REST', 'STWALL', 'GWALL', 'WALL', 'FLOOR']);

// 查看器与停靠面板分别挂载，面板关闭不应改变查看器的标注来源。
const scene = shallowRef<{ readonly value: ModelRoots }>();

function currentScene(search: string) {
  const direct = parseRefnoList(search, SHOW_REFNO_PARAM);
  const current = scene.value?.value;
  return current?.direct === direct.join(',') ? current : { hasRoots: !!direct.length, targets: direct };
}

export function hasMbdModelRoots(search: string): boolean {
  return currentScene(search).hasRoots;
}

export function modelMbdRefnos(search: string): readonly string[] {
  return currentScene(search).targets;
}

export function activeMbdRefnos(search: string): readonly string[] {
  return parseMbdRefnos(search, modelMbdRefnos(search));
}

// The promise belongs to a queue entry, including the time spent waiting
// for a slot. Retiring an entry also releases anyone waiting for its result.
function pipeLookup(loadedAt?: number) {
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const controller = new AbortController();
  return {
    loadedAt, done, finish, signal: controller.signal,
    retire() {
      if (this.state === 'running') controller.abort();
      finish();
    },
    state: 'queued' as 'queued' | 'running' | 'ok' | 'failed',
    members: undefined as readonly string[] | undefined,
  };
}

type PipeLookup = ReturnType<typeof pipeLookup>;

/** 只解析已显示管线的一级支管，不主动展开树或遍历 SITE。 */
export function useMbdModelTargets(deps: SceneInputs, initialSearch: string) {
  const location = shallowRef(initialSearch);
  const direct = computed(() => parseRefnoList(location.value, SHOW_REFNO_PARAM));
  const automatic = computed(() => followsMbdModel(location.value));
  const discovered = shallowRef(new Set<string>());
  const roots = computed(() => {
    const tree = deps.tree();
    const loaded = new Map(deps.loaded().filter(e => e.loaded).map(e => [toRefnoKey(e.refno), e.loadedAt]));
    const wanted = new Set(direct.value);
    const result: { id: string; children?: readonly string[]; loadedAt?: number }[] = [];
    for (const id of normalizeMbdRefnos([...direct.value, ...loaded.keys()])) {
      const node = tree?.nodesById.value[id];
      const type = node?.type.trim().toUpperCase();
      if (!wanted.has(id) && (!type || !automaticSubjects.has(type))) continue;
      if (tree?.getCheckState(id) === 'unchecked') continue;
      const pipe = type === 'PIPE' || (!type && discovered.value.has(id));
      if (!pipe) {
        result.push({ id, children: [id] });
      } else if (tree && node && tree.hasCompleteChildren(id)) {
        const children = node.childrenIds.filter(child =>
          tree.nodesById.value[child]?.type.trim().toUpperCase() === 'BRAN');
        result.push({ id, children });
      } else {
        result.push({ id, loadedAt: loaded.get(id) });
      }
    }
    return result;
  });

  // 每个在途请求都持有本次装载的对象引用。撤下后同号重装也不能复用旧答复。
  const lookups = shallowRef(new Map<string, PipeLookup>());
  const unresolved = computed(() => automatic.value ? roots.value.filter(r => !r.children) : []);
  let running = 0;
  let disposed = false;
  let refreshing = false;
  let refreshVersion = 0;

  async function readMembers(id: string, job: PipeLookup) {
    try {
      const members = normalizeMbdRefnos(await deps.branches(id, job.signal)).filter(child => child !== id);
      if (disposed || lookups.value.get(id) !== job) return;
      job.members = members;
      job.state = 'ok';
      if (!members.length) deps.onError(id, null);
      if (!refreshing) lookups.value = new Map(lookups.value);
    } catch (error) {
      if (disposed || lookups.value.get(id) !== job) return;
      job.state = 'failed';
      deps.onError(id, error);
    } finally {
      running--;
      job.finish();
      pump();
    }
  }

  function pump() {
    for (const [id, job] of lookups.value) {
      if (running >= 4 || disposed) break;
      if (job.state !== 'queued') continue;
      job.state = 'running';
      running++;
      void readMembers(id, job);
    }
  }

  function reconcile(mode: 'current' | 'retry' | 'refresh' = 'current') {
    const previous = lookups.value;
    const next = new Map<string, PipeLookup>();
    for (const { id, loadedAt } of unresolved.value) {
      const prior = previous.get(id);
      const reuse = mode !== 'refresh' && prior && prior.loadedAt === loadedAt
        && !(mode === 'retry' && prior.state === 'failed');
      next.set(id, reuse ? prior : pipeLookup(loadedAt));
    }
    for (const [id, job] of previous) if (next.get(id) !== job) job.retire();
    if (next.size === previous.size && [...next].every(([id, job]) => previous.get(id) === job)) return;
    lookups.value = next;
    pump();
  }
  watch(unresolved, () => reconcile(), { immediate: true, flush: 'sync' });

  const snapshot = computed(() => {
    const tree = deps.tree();
    const values = roots.value.flatMap(({ id, children }) => children ?? lookups.value.get(id)?.members ?? []);
    return {
      direct: direct.value.join(','),
      hasRoots: roots.value.length > 0,
      targets: normalizeMbdRefnos(values).filter(id => tree?.getCheckState(id) !== 'unchecked'),
    };
  });
  scene.value = snapshot;
  onScopeDispose(() => {
    disposed = true;
    for (const job of lookups.value.values()) job.retire();
    if (Object.is(scene.value, snapshot)) scene.value = undefined;
  });

  return {
    setLocation(search: string) {
      location.value = search;
      const keep = new Set(direct.value);
      discovered.value = new Set([...discovered.value].filter(id => keep.has(id)));
      // 用户再次点“跟随”时，允许重试上一次没有取得成员的管线。
      reconcile('retry');
    },
    discoverPipes(ids: readonly string[]): boolean {
      if (disposed || !automatic.value) return false;
      const next = new Set(discovered.value);
      for (const id of ids) {
        if (direct.value.includes(id) && !deps.tree()?.nodesById.value[id]?.type) next.add(id);
      }
      if (next.size === discovered.value.size) return false;
      discovered.value = next;
      return true;
    },
    reset() {
      refreshVersion++;
      refreshing = false;
      discovered.value = new Set();
      reconcile('refresh');
    },
    get refreshing() { return refreshing; },
    async refresh() {
      const version = ++refreshVersion;
      refreshing = true;
      reconcile('refresh');
      // If the visible tree changes while enumerating, wait for its replacements too.
      while (!disposed && version === refreshVersion) {
        const pending = [...lookups.value.values()].filter(j => j.state === 'queued' || j.state === 'running');
        if (!pending.length) {
          lookups.value = new Map(lookups.value);
          refreshing = false;
          return true;
        }
        await Promise.all(pending.map(job => job.done));
      }
      return false;
    },
    active: computed(() => parseMbdRefnos(location.value, snapshot.value.targets).join(',')),
  };
}
