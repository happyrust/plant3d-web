export type Favorite = { id: string; name: string; kind: string; params: string; camera?: number[] };
export type Cache = { revision: number; items: Favorite[]; dirty: boolean; baseline?: Favorite[] };

export function validList(value: unknown): value is Favorite[] {
  if (!Array.isArray(value) || value.length > 500) return false;
  const ids = new Set<string>();
  for (const x of value) {
    if (!x || typeof x.id !== 'string' || !x.id.trim() || ids.has(x.id)
      || typeof x.name !== 'string' || !x.name.trim() || typeof x.kind !== 'string' || !x.kind.trim()
      || typeof x.params !== 'string' || (x.camera !== undefined
        && (!Array.isArray(x.camera) || x.camera.length !== 9 || !x.camera.every(Number.isFinite)))) return false;
    ids.add(x.id);
  }
  return true;
}
export function validCache(c: Cache | null): c is Cache {
  return !!c && Number.isSafeInteger(c.revision) && c.revision >= 0 && typeof c.dirty === 'boolean'
    && validList(c.items) && (!c.baseline || validList(c.baseline));
}

function equal(a?: Favorite, b?: Favorite) {
  return a?.name === b?.name && a?.kind === b?.kind && a?.params === b?.params
    && JSON.stringify(a?.camera) === JSON.stringify(b?.camera);
}

/** 以最后成功同步的快照区分新增、删除和真正的并发修改。保留其他工作台的收藏。 */
export function reconcile(local: Cache, items: Favorite[], revision: number): Cache {
  if (!validList(items) || !Number.isSafeInteger(revision) || revision < 0 || revision < local.revision) {
    throw new Error('收藏版本或内容异常，本机记录已保留。');
  }
  if (!local.dirty) return { revision, items, dirty: false };
  if (revision === local.revision) return local;
  const base = new Map((local.baseline ?? []).map(x => [x.id, x]));
  const remote = new Map(items.map(x => [x.id, x]));
  const current = new Map(local.items.map(x => [x.id, x]));
  for (const [id, old] of base) {
    if (!current.has(id) && equal(remote.get(id), old)) remote.delete(id);
  }
  for (const item of current.values()) {
    const old = base.get(item.id), latest = remote.get(item.id);
    if (equal(item, old) || equal(item, latest)) continue;
    if (equal(old, latest)) remote.set(item.id, item);
    else {
      const copy = { ...item, id: crypto.randomUUID(), name: item.name + '（本机副本）' };
      remote.set(copy.id, copy);
    }
  }
  const merged = [...remote.values()];
  if (!validList(merged) || new TextEncoder().encode(JSON.stringify(merged)).length > 524288) {
    throw new Error('合并后超出收藏容量，请先清理本机收藏。');
  }
  return { revision, items: merged, baseline: items, dirty: true };
}
