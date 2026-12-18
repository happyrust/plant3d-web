import type { MbdV2PipeData, MbdV2SourceVersion, MbdV2Vec3, MbdV2Label } from '../adapters/mbdV2Contract';
import type { MbdPreviewInput } from '@/api/mbdV2Api';

type DraftInput = Omit<MbdPreviewInput, 'source_version'>;
export type PersonalSettings = { -readonly [K in keyof DraftInput]: DraftInput[K] } & {
  labels?: Record<string, { dx: number; dy: number; height?: number; identity: string }>;
  note?: string;
};
export type PersonalScope = { project: string; user: string };
const PERSONAL_RULE_VERSION = 1;
type PersonalRecord = { rules: number; savedAt: number; settings: PersonalSettings };

export function versionKey(v?: MbdV2SourceVersion | null) {
  if (!v?.databases.length) return '';
  return JSON.stringify([v.dbnum, v.sesno, [...v.databases].sort((a, b) => a.dbnum - b.dbnum)
    .map(d => [d.dbnum, d.sesno, d.db_type])]);
}

export function personalKey(scope: PersonalScope, data: MbdV2PipeData) {
  const version = versionKey(data.meta.source_version);
  return scope.project && scope.user && data.subject && data.annotation_type && version
    ? JSON.stringify([PERSONAL_RULE_VERSION, scope.project, scope.user, data.subject.refno, data.annotation_type, version]) : '';
}

export function labelIdentity(p: MbdV2Label) {
  return JSON.stringify([p.object_refno, p.node_refnos, p.chain_id, p.chain_seq, p.function, p.text]);
}

export function applyPersonalLabels(data: MbdV2PipeData, settings: PersonalSettings): MbdV2PipeData {
  const labels = settings.labels ?? {};
  const moved = new Map<string, { old: MbdV2Vec3; point: MbdV2Vec3 }>();
  const scale = data.meta.geometry_space === 'source_mm' ? 1 : 0.001;
  const items = data.primitives.map(p => {
    if (p.kind !== 'label' || !Object.prototype.hasOwnProperty.call(labels, p.id)) return p;
    const change = labels[p.id]!;
    if (labelIdentity(p) !== change.identity) throw new Error('标签归属已变化，请重新调整。');
    const { dx, dy, height } = change;
    if (![dx, dy].every(x => Number.isFinite(x) && Math.abs(x) <= 100000)
        || (height !== undefined && !(Number.isFinite(height) && height > 0 && height <= 10000))) {
      throw new Error('标签偏移或字高无效。');
    }
    const right = p.text_dir ?? [1, 0, 0];
    const up = p.text_up ?? [0, 1, 0];
    const point = p.position.map((x, i) => x + scale * (dx * right[i]! + dy * up[i]!)) as unknown as MbdV2Vec3;
    moved.set(p.id, { old: p.position, point });
    return { ...p, position: point, ...(height !== undefined ? { text_height_mm: height } : {}) };
  });
  if (moved.size !== Object.keys(labels).length) throw new Error('调整目标已不存在，请恢复自动标注。');
  const primitives = items.map(p => {
    if (p.kind !== 'leader_line' || !p.id.endsWith(':leader')) return p;
    const m = moved.get(p.id.slice(0, -7));
    if (!m) return p;
    const dist = (v: MbdV2Vec3) => Math.hypot(...v.map((x, i) => x - m.old[i]!));
    return dist(p.start) <= dist(p.end) ? { ...p, start: m.point } : { ...p, end: m.point };
  });
  const note = settings.note?.trim();
  if (note) {
    const anchor = primitives.find(p => p.kind === 'label');
    if (!anchor || anchor.kind !== 'label' || note.length > 300) throw new Error('补充说明需要参考标签且不能超过 300 字。');
    const up = anchor.text_up ?? [0, 1, 0];
    primitives.push({ ...anchor, id: data.branch_refno + ':personal:note', text: '个人说明 ' + note,
      position: anchor.position.map((x, i) => x + scale * (anchor.text_height_mm ?? 70) * 2 * up[i]!) as unknown as MbdV2Vec3 });
  }
  return { ...data, primitives };
}

// Only validated overrides are persisted. Never store the original geometry or a session token.
export async function personalStorage(key: string, value?: PersonalSettings | null): Promise<PersonalSettings | undefined> {
  if (!key || !globalThis.indexedDB) throw new Error('当前环境不支持保存个人调整。');
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('plant3d-mbd-personal', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('settings');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('settings', value === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore('settings');
      const req = value === undefined ? store.get(key) : value === null ? store.delete(key) : store.put({
        rules: PERSONAL_RULE_VERSION, savedAt: Date.now(), settings: value,
      } satisfies PersonalRecord, key);
      tx.oncomplete = () => {
        const row = req.result as PersonalRecord | undefined;
        if (value !== undefined || !row) { resolve(undefined); return; }
        if (row.rules !== PERSONAL_RULE_VERSION || !Number.isFinite(row.savedAt)
            || !row.settings || typeof row.settings !== 'object' || Array.isArray(row.settings)) {
          reject(new Error('个人记录版本不匹配或格式无效。')); return;
        }
        resolve(row.settings);
      };
      tx.onabort = () => reject(tx.error ?? new Error('个人调整保存失败。'));
    });
  } finally {
    db.close();
  }
}
