import { ref, shallowRef } from 'vue';

import type { InsulatedReading } from './insulation';

import { createScopedResultPersistence } from '@/clearance/services/scopedResultPersistence';

type Saved = { key: string; time: string; title: string; rows: InsulatedReading[]; notes: string[] };

const records = shallowRef<Saved[]>([]);
const revision = ref(0);
const allowed = ref(true);
const limit = 10;

function restore(raw: unknown) {
  if (raw === null) { records.value = []; return; }
  const snapshot = raw as { coordinateSpace: string; data: Saved[] };
  if (snapshot.coordinateSpace !== 'design-world-m' || !Array.isArray(snapshot.data)
    || !snapshot.data.every(item => item && typeof item.title === 'string' && typeof item.key === 'string'
      && typeof item.time === 'string' && Array.isArray(item.notes) && item.notes.every(note => typeof note === 'string')
      && Array.isArray(item.rows) && item.rows.every(r => r && [r.id, r.source, r.target, r.label, r.evidence, r.basis].every(s => typeof s === 'string')
        && (r.modelRefs === undefined || Array.isArray(r.modelRefs) && r.modelRefs.every((key: unknown) => typeof key === 'string'))
        && typeof r.trial === 'boolean' && Number.isFinite(r.gapMm) && (r.bareMm === null || Number.isFinite(r.bareMm))
        && [r.from, r.to].every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))))) {
    throw new Error('保温复核历史记录无效。');
  }
  records.value = snapshot.data.slice(0, limit);
}

const persistence = createScopedResultPersistence({
  prefix: 'plant3d-insulation-v1', sources: [records],
  capture: () => ({ coordinateSpace: 'design-world-m', data: records.value }),
  restore,
  invalidate: allow => { allowed.value = allow; revision.value++; },
});

function save(key: string, title: string, rows: InsulatedReading[], notes: string[]) {
  if (!allowed.value || !rows.length || !persistence.hasPersistenceContext.value) return;
  const entry = { key, title, time: new Date().toISOString(), rows, notes };
  records.value = [entry, ...records.value.filter(item => item.key !== key)].slice(0, limit);
}

export const insulationHistory = {
  ...persistence, allowed, revision, records, save,
  forget: (key: string) => { records.value = records.value.filter(r => r.key !== key); },
  clear: () => { records.value = []; revision.value++; },
};
