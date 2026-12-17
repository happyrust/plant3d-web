<script setup lang="ts">
import { computed, ref, type Ref } from 'vue';

import { isReviewDebugUiEnabled } from '@/components/review/debugUiGate';
import { ensureDbMetaInfoLoaded, getDbnumByRefno } from '@/composables/useDbMetaInfo';
import { useModelGeneration } from '@/composables/useModelGeneration';
import { useToolStore } from '@/composables/useToolStore';
import { useUnitSettingsStore } from '@/composables/useUnitSettingsStore';
import { useViewerContext } from '@/composables/useViewerContext';
import { buildSnapshotFromImportPayload } from '@/review/adapters/importSnapshotAdapter';
import { buildReplayPayloadFromImportSnapshot } from '@/review/adapters/toolStoreAdapter';
import {
  getReviewCommentEventLog,
  getReviewCommentThreadStore,
} from '@/review/services/sharedStores';
import { failFileValidation, parseJsonText } from '@/utils/fileValidation';
import {
  type InstanceManifest,
  validateInstanceManifest,
} from '@/utils/instances/instanceManifest';
import { toRefnoKey } from '@/utils/refnoKey';
import { formatLengthMeters, formatVec3Meters } from '@/utils/unitFormat';

type ToolsApi = {
  ready: Ref<boolean>;
  syncFromStore: () => void;
  clearAllInScene: () => void;
};

const props = defineProps<{
  tools: ToolsApi;
}>();

const store = useToolStore();
const unitSettings = useUnitSettingsStore();
const ctx = useViewerContext();
const showDebugUi = isReviewDebugUiEnabled();

const exportText = computed(() => store.exportJSON());

const importText = ref('');
const importError = ref<string | null>(null);

const instancesDbno = ref('');
const instancesRootRefno = ref('');
const instancesManifest = ref<InstanceManifest | null>(null);
const instancesImportError = ref<string | null>(null);
const instancesLoading = ref(false);
const instancesStatus = ref<string>('');

const modelUnitModel = computed({
  get: () => unitSettings.modelUnit.value,
  set: (v) => unitSettings.setModelUnit(v as any),
});

const displayUnitModel = computed({
  get: () => unitSettings.displayUnit.value,
  set: (v) => unitSettings.setDisplayUnit(v as any),
});

const precisionModel = computed({
  get: () => unitSettings.precision.value,
  set: (v) => unitSettings.setPrecision(Number(v)),
});

const recenterModel = computed({
  get: () => unitSettings.recenter.value,
  set: (v) => unitSettings.setRecenter(Boolean(v)),
});

const clipModel = computed({
  get: () => unitSettings.clip.value,
  set: (v) => unitSettings.setClip(Boolean(v)),
});

const autoFitOnLoadModel = computed({
  get: () => unitSettings.autoFitOnLoad.value,
  set: (v) => unitSettings.setAutoFitOnLoad(Boolean(v)),
});

const ptsetPolicyModel = computed({
  get: () => unitSettings.ptsetDisplayPolicy.value,
  set: (v) => unitSettings.setPtsetDisplayPolicy(v as any),
});

type CameraSnapshot = {
  position: [number, number, number];
  target: [number, number, number];
  distance: number;
  near: number;
  far: number;
};

const cameraSnapshot = ref<CameraSnapshot | null>(null);

function refreshCameraSnapshot() {
  const viewer = ctx.viewerRef.value as any;
  if (!viewer) {
    cameraSnapshot.value = null;
    return;
  }

  try {
    const dtxViewer = viewer.__dtxViewer as any;
    const cam = dtxViewer?.camera as any;
    const controls = dtxViewer?.controls as any;
    const pos = cam?.position;
    const tgt = controls?.target;
    if (!pos || !tgt) {
      cameraSnapshot.value = null;
      return;
    }

    const dx = Number(pos.x) - Number(tgt.x);
    const dy = Number(pos.y) - Number(tgt.y);
    const dz = Number(pos.z) - Number(tgt.z);
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

    cameraSnapshot.value = {
      position: [Number(pos.x) || 0, Number(pos.y) || 0, Number(pos.z) || 0],
      target: [Number(tgt.x) || 0, Number(tgt.y) || 0, Number(tgt.z) || 0],
      distance: Number.isFinite(dist) ? dist : 0,
      near: Number(cam.near) || 0,
      far: Number(cam.far) || 0,
    };
  } catch {
    cameraSnapshot.value = null;
  }
}

async function copyCameraSnapshot() {
  if (!cameraSnapshot.value) return;
  const u = unitSettings.displayUnit.value;
  const p = unitSettings.precision.value;
  const text =
    `position=${formatVec3Meters(cameraSnapshot.value.position, u, p)}\n` +
    `target=${formatVec3Meters(cameraSnapshot.value.target, u, p)}\n` +
    `distance=${formatLengthMeters(cameraSnapshot.value.distance, u, p)}\n` +
    `clip=${cameraSnapshot.value.near.toFixed(3)}..${cameraSnapshot.value.far.toFixed(3)}`;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // ignore
  }
}

function fitToScene() {
  const viewer = ctx.viewerRef.value as any;
  if (!viewer) return;
  try {
    const layer = viewer.__dtxLayer as any;
    const box = layer?.getBoundingBox?.();
    if (!box || !box.min || !box.max) return;
    viewer.cameraFlight?.jumpTo?.({
      aabb: [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z],
    });
  } catch {
    // ignore
  }
}

function guessRootRefnoFromManifest(manifest: InstanceManifest): string | null {
  const v0 = (manifest as any)?.instances;
  if (Array.isArray(v0) && v0.length > 0 && v0[0] && typeof v0[0] === 'object') {
    const r = toRefnoKey(v0[0]?.refno);
    return r || null;
  }
  return null;
}

async function handleInstancesFileSelect(event: Event) {
  instancesImportError.value = null;
  instancesStatus.value = '';
  instancesManifest.value = null;

  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  try {
    if (!/\.json$/i.test(file.name)) {
      failFileValidation({
        source: file.name,
        format: 'json',
        reason: '文件扩展名无效',
        expected: '.json',
        actual: file.name.includes('.') ? `.${file.name.split('.').pop()}` : '无扩展名',
      });
    }
    if (file.size === 0) {
      failFileValidation({
        source: file.name,
        format: 'json',
        reason: '文件为空',
        expected: '非空实例文件',
        actual: '0 字节',
        byteOffset: 0,
      });
    }
    const text = await file.text();
    const parsed = parseJsonText<unknown>(text, {
      source: file.name,
      expectedRoot: 'object',
    });
    validateInstanceManifest(parsed, file.name);
    instancesManifest.value = parsed;

    const guessedRoot = guessRootRefnoFromManifest(parsed);
    if (guessedRoot && !instancesRootRefno.value) {
      instancesRootRefno.value = guessedRoot;
    }

    // 尝试用 db_meta_info.json 解析 dbno（失败不阻塞导入，允许手动填写）
    if (!instancesDbno.value) {
      try {
        await ensureDbMetaInfoLoaded();
        const dbno = getDbnumByRefno(instancesRootRefno.value || guessedRoot || '');
        instancesDbno.value = String(dbno);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        instancesImportError.value = msg;
      }
    }

    instancesStatus.value = `已读取 ${file.name}`;
  } catch (e) {
    instancesImportError.value = e instanceof Error ? e.message : String(e);
  } finally {
    input.value = '';
  }
}

async function importInstancesAndLoadDtx() {
  instancesImportError.value = null;
  instancesStatus.value = '';

  const viewer = ctx.viewerRef.value;
  if (!viewer) {
    instancesImportError.value = '三维视图尚未就绪，请稍后重试';
    return;
  }
  const manifest = instancesManifest.value;
  if (!manifest) {
    instancesImportError.value = '请先选择实例文件';
    return;
  }

  const dbno = Number(instancesDbno.value);
  if (!Number.isFinite(dbno) || dbno <= 0) {
    instancesImportError.value = '请输入数据库编号，如 1112';
    return;
  }

  const rootRefno = toRefnoKey(instancesRootRefno.value);
  if (!rootRefno) {
    instancesImportError.value = '请输入根构件编号，如 17496_106028';
    return;
  }

  instancesLoading.value = true;
  try {
    const gen = useModelGeneration({ viewer, db_num: dbno });
    const ok = await gen.showModelByRefno(rootRefno);
    instancesStatus.value = ok ? '模型加载完成' : (gen.error.value || '模型加载失败');
    if (ok) {
      try {
        const layer = (viewer as any).__dtxLayer as any;
        const box = layer?.getBoundingBox?.();
        if (box && box.min && box.max) {
          viewer.cameraFlight?.jumpTo?.({
            aabb: [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z],
          });
        }
      } catch {
        // ignore
      }
    }
  } catch (e) {
    instancesImportError.value = e instanceof Error ? e.message : String(e);
  } finally {
    instancesLoading.value = false;
  }
}

async function copyExport() {
  const text = exportText.value;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // ignore
  }
}

function doImport() {
  importError.value = null;
  try {
    const parsed = parseJsonText<Record<string, unknown>>(importText.value, {
      source: '工具数据粘贴导入',
      expectedRoot: 'object',
    });
    const snapshot = buildSnapshotFromImportPayload(parsed);

    const merge = getReviewCommentThreadStore().mergeFromSnapshot(snapshot);
    if (merge.changed) {
      getReviewCommentEventLog().push({
        kind: 'snapshot_merged',
        key: 'import_package',
        payload: {
          comments: snapshot.comments.length,
          annotations: snapshot.annotations.length,
        },
      });
    }

    store.importJSON(buildReplayPayloadFromImportSnapshot(snapshot));
    props.tools.syncFromStore();
  } catch (e) {
    importError.value = e instanceof Error ? e.message : String(e);
  }
}

function clearAll() {
  props.tools.clearAllInScene();
}
</script>

<template>
  <section class="measure-pane m-dock" data-testid="tool-manager-panel" aria-label="工具管理">
    <div class="m-heading">
      <span>测量与批注</span>
      <span class="m-subtle">测量 {{ store.measurementCount }} 条 · 批注 {{ store.annotationCount }} 条</span>
    </div>
    <div class="m-section">
      <div class="m-row">
        <span class="m-help m-grow">将删除场景标记和本机记录。</span>
        <button type="button" class="clear-data" @click="clearAll">清空全部</button>
      </div>
    </div>

    <div class="m-heading">单位</div>
    <div class="m-section">
      <label class="m-field" title="模型单位影响拾取、裁剪和视角">
        <span>模型单位</span>
        <select v-model="modelUnitModel">
          <option value="mm">毫米（转为米）</option>
          <option value="m">米（不转换）</option>
          <option value="raw">保留原单位</option>
        </select>
      </label>
      <label class="m-field">
        <span>显示单位</span>
        <select v-model="displayUnitModel">
          <option value="m">米 m</option>
          <option value="cm">厘米 cm</option>
          <option value="mm">毫米 mm</option>
        </select>
      </label>
      <label class="m-field">
        <span>小数位数</span>
        <input v-model.number="precisionModel" type="number" min="0" max="6" step="1" />
      </label>
      <label class="m-field">
        <span>点集单位</span>
        <select v-model="ptsetPolicyModel">
          <option value="use_display_unit">跟随显示单位</option>
          <option value="follow_backend">使用数据源单位</option>
        </select>
      </label>
      <p class="m-help">显示单位只影响读数。更改模型单位后，可能需清空测量、批注和点集。</p>
    </div>

    <div class="m-heading">视角</div>
    <div class="m-section">
      <div class="m-row">
        <label class="m-check"><input v-model="recenterModel" type="checkbox" />重心归位</label>
        <label class="m-check"><input v-model="clipModel" type="checkbox" />自动调整裁剪面</label>
        <label class="m-check"><input v-model="autoFitOnLoadModel" type="checkbox" />加载后适配视角</label>
      </div>
      <div class="m-actions">
        <button type="button" @click="fitToScene">适配视角</button>
        <button type="button" @click="refreshCameraSnapshot">刷新视角</button>
        <button type="button" :disabled="!cameraSnapshot" @click="copyCameraSnapshot">复制视角</button>
      </div>
      <dl v-if="cameraSnapshot" class="camera-fields" aria-label="视角参数">
        <dt>相机位置</dt><dd>{{ formatVec3Meters(cameraSnapshot.position, unitSettings.displayUnit.value, unitSettings.precision.value) }}</dd>
        <dt>目标位置</dt><dd>{{ formatVec3Meters(cameraSnapshot.target, unitSettings.displayUnit.value, unitSettings.precision.value) }}</dd>
        <dt>距离</dt><dd>{{ formatLengthMeters(cameraSnapshot.distance, unitSettings.displayUnit.value, unitSettings.precision.value) }}</dd>
        <dt>裁剪范围</dt><dd>{{ cameraSnapshot.near.toFixed(3) }} – {{ cameraSnapshot.far.toFixed(3) }}</dd>
      </dl>
      <p v-else class="m-help">刷新视角可查看相机参数。</p>
    </div>

    <details class="m-fold">
      <summary>导出测量与批注</summary>
      <div class="m-section">
        <textarea rows="6" aria-label="导出内容" readonly :value="exportText" />
        <button type="button" @click="copyExport">复制数据</button>
      </div>
    </details>
    <details class="m-fold">
      <summary>导入测量与批注</summary>
      <div class="m-section">
        <textarea v-model="importText" rows="6" aria-label="导入内容" placeholder="粘贴 JSON 数据" />
        <p v-if="importError" class="m-error" role="alert">{{ importError }}</p>
        <p class="m-help">导入将覆盖本机数据并更新场景。</p>
        <button type="button" @click="doImport">导入并同步</button>
      </div>
    </details>

    <details v-if="showDebugUi" class="m-fold">
      <summary>导入模型实例（开发用）</summary>
      <div class="m-section">
        <p class="m-help">仅在本机加载，不修改服务器数据。</p>
        <input type="file" accept="application/json" aria-label="选择实例文件" @change="handleInstancesFileSelect" />
        <label class="m-field">
          <span>数据库编号</span>
          <input v-model="instancesDbno" placeholder="如 1112" />
        </label>
        <label class="m-field">
          <span>根构件编号</span>
          <input v-model="instancesRootRefno" placeholder="如 1112_12345" />
        </label>
        <button type="button" :disabled="instancesLoading" @click="importInstancesAndLoadDtx">
          {{ instancesLoading ? '加载中…' : '导入并加载' }}
        </button>
        <p v-if="instancesImportError" class="m-error" role="alert">{{ instancesImportError }}</p>
        <p v-else-if="instancesStatus" class="m-help" role="status">{{ instancesStatus }}</p>
      </div>
    </details>
  </section>
</template>

<style scoped>
.measure-pane .clear-data { color: #ae2731; }
.camera-fields {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 5px 8px;
  margin: 0;
}
.camera-fields dt { color: var(--m-muted); }
.camera-fields dd { margin: 0; text-align: right; }
</style>
