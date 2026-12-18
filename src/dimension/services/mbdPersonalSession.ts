import { shallowReactive, shallowRef } from 'vue';

import { applyPersonalLabels, personalKey, personalStorage, versionKey } from './mbdPersonal';

import type { PersonalScope, PersonalSettings } from './mbdPersonal';
import type { MbdV2PipeData } from '../adapters/mbdV2Contract';
import type { MbdPreviewInput } from '@/api/mbdV2Api';

type Subject = { raw: MbdV2PipeData; apply: (data: MbdV2PipeData) => void };
type Calculator = (id: string, input: MbdPreviewInput, signal: AbortSignal) => Promise<MbdV2PipeData>;
export type PersonalEntry = Subject & {
  current: MbdV2PipeData;
  settings: PersonalSettings;
  key: string;
  undo: PersonalSettings[];
  redo: PersonalSettings[];
  status: string;
  busy: boolean;
  dirty: boolean;
  pending?: AbortController;
};

export function createPersonalSession(calculate: Calculator, storage = personalStorage) {
  const entries = shallowRef<ReadonlyMap<string, PersonalEntry>>(new Map());

  const active = (e: PersonalEntry) => entries.value.get(e.raw.subject!.refno) === e;
  function detach(restore = false) {
    for (const e of entries.value.values()) {
      e.pending?.abort();
      if (restore && e.current !== e.raw) {
        try { e.apply(e.raw); } catch { /* The viewer has already switched models. */ }
      }
    }
    entries.value = new Map();
  }
  async function change(e: PersonalEntry, settings: PersonalSettings, mode: 'edit'|'undo'|'redo'|'load'|'reset' = 'edit') {
    if (!active(e)) return;
    e.pending?.abort();
    const request = new AbortController();
    e.pending = request;
    e.status = '正在计算';
    e.busy = true;
    try {
      const params = {
        params: settings.params, base_point_design_m: settings.base_point_design_m,
        wall_refnos: settings.wall_refnos, floor_refno: settings.floor_refno,
      };
      const version = e.raw.meta.source_version;
      let output = e.raw;
      if (params.base_point_design_m || params.wall_refnos?.length || params.floor_refno || Object.keys(params.params ?? {}).length) {
        if (!version || !versionKey(version)) throw new Error('标注缺少版本信息，请刷新后重试。');
        output = await calculate(e.raw.subject!.refno, { ...params, source_version: version }, request.signal);
        if (output.subject?.refno !== e.raw.subject!.refno || output.annotation_type !== e.raw.annotation_type
            || versionKey(output.meta.source_version) !== versionKey(version)) throw new Error('预览对象或模型版本已变化。');
      }
      if (request.signal.aborted || !active(e)) return;
      const next = mode === 'reset' || !Object.keys(settings).length ? e.raw : applyPersonalLabels(output, settings);
      e.apply(next);
      if (mode === 'undo') { e.undo.pop(); e.redo.push(e.settings); }
      if (mode === 'redo') { e.redo.pop(); e.undo.push(e.settings); }
      if (mode === 'edit' || mode === 'reset') {
        e.undo.push(e.settings);
        if (e.undo.length > 30) e.undo.shift();
        e.redo = [];
      }
      e.current = next;
      e.dirty = mode !== 'load';
      e.settings = settings;
      e.status = mode === 'load' ? '已恢复个人调整'
        : mode === 'reset' ? '已恢复自动结果，保存后生效'
          : '预览已应用，尚未保存';
    } catch (err) {
      if (!request.signal.aborted) e.status = err instanceof Error ? err.message : String(err);
    } finally {
      if (active(e) && e.pending === request) { e.busy = false; }
    }
  }
  async function save(e: PersonalEntry) {
    if (!active(e) || !e.key || e.busy || !e.dirty) return;
    const snapshot = e.settings;
    e.busy = true;
    try {
      await storage(e.key, Object.keys(snapshot).length ? JSON.parse(JSON.stringify(snapshot)) : null);
      if (active(e) && snapshot === e.settings) {
        e.dirty = false;
        e.status = '已保存至当前浏览器';
      }
    } catch { e.status = '保存失败，当前预览仍然可用。'; }
    finally { e.busy = false; }
  }
  function bind(subjects: Subject[], scope: PersonalScope) {
    const previous = entries.value;
    detach();
    const next = new Map<string, PersonalEntry>();
    for (const s of subjects) {
      const id = s.raw.subject?.refno;
      if (!id || !s.raw.annotation_type || next.has(id)) continue;
      const key = personalKey(scope, s.raw);
      next.set(id, shallowReactive<PersonalEntry>({ ...s, key, current: s.raw, settings: {}, undo: [], redo: [], status: '', busy: false, dirty: false }));
    }
    entries.value = next;
    for (const [id, entry] of next) {
      if (!entry.key) continue;
      const prev = previous.get(id);
      if (prev?.key === entry.key && (prev.current !== prev.raw || prev.undo.length > 0 || prev.dirty)) {
        entry.undo = prev.undo.slice();
        entry.redo = prev.redo.slice();
        void change(entry, prev.settings, 'load').then(() => {
          if (entry.settings === prev.settings) {
            entry.dirty = prev.dirty;
            entry.status = prev.status;
          }
        });
        continue;
      }
      void storage(entry.key).then(settings => {
        if (settings && active(entry) && !entry.pending) return change(entry, settings, 'load');
      }).catch(() => {
        if (active(entry) && !entry.pending) { entry.status = '个人记录读取失败'; }
      });
    }
  }
  return { entries, bind, detach, change, save };
}
export type MbdPersonalSession = ReturnType<typeof createPersonalSession>;
export const personalCanvas = shallowRef<HTMLCanvasElement | null>(null);
export const activePersonalSession = shallowRef<MbdPersonalSession | null>(null);
