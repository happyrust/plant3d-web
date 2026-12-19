<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';

import { Vector3 } from 'three';

import { isExternalSjFormFocusedMode, readPersistedEmbedModeParams } from '@/components/review/embedRoleLanding';
import { getDefaultTextAnnotationLabelWorldPos } from '@/composables/dtxTools/annotationRecords';
import { nowId } from '@/composables/dtxTools/geometry';
import { reviewPersistenceScope } from '@/composables/useAnnotationDraftScopeSync';
import { useScreenshot } from '@/composables/useScreenshot';
import { useViewerContext } from '@/composables/useViewerContext';
import { createGenModelV1GenerationGuard } from '@/model-source/genModelV1/serviceLifecycle';
import { clearanceRefs, isPointMm } from '@/utils/ruleCheckClearance';

const props = defineProps<{
  refnos: readonly string[];
  title: string;
  detail: string;
  pointMm?: readonly number[];
  disabled?: boolean;
}>();
const { viewerRef, store, modelUnitCompareActive } = useViewerContext();
const busy = ref(false);
const feedback = ref('');
let capture: AbortController | undefined;

function reset() {
  capture?.abort();
  capture = undefined;
  busy.value = false;
  feedback.value = '';
}
watch([() => props.refnos.join(','), () => props.title, () => props.detail, () => props.pointMm?.join(','),
  () => props.disabled, () => store?.value?.annotationDraftScope?.value, () => viewerRef.value,
  () => modelUnitCompareActive?.value, reviewPersistenceScope], reset, { flush: 'sync' });
onBeforeUnmount(reset);

async function localScreenshot() {
  const blob = await useScreenshot().captureToBlob('image/jpeg', 0.76);
  if (!blob || blob.size > 1000000) return;
  return new Promise<string | undefined>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(blob);
  });
}

function allowDraft() {
  try {
    return !isExternalSjFormFocusedMode(readPersistedEmbedModeParams());
  } catch {
    return false;
  }
}

async function createDraft() {
  const viewer = viewerRef.value;
  const tools = store?.value;
  const memberIds = clearanceRefs(props.refnos);
  const source = memberIds[0];
  if (busy.value || props.disabled) return;
  if (!viewer || !tools || !source || modelUnitCompareActive?.value) {
    feedback.value = '当前模型不能创建批注，请先定位构件。';
    return;
  }
  if (!allowDraft()) {
    feedback.value = '当前设计处理单不允许新增校审证据。';
    return;
  }
  const matrix = viewer.__dtxLayer?.getGlobalModelMatrix?.();
  const point = props.pointMm;
  let anchor: Vector3;
  if (point !== undefined) {
    if (!isPointMm(point) || !matrix?.elements.every(Number.isFinite) || !matrix.determinant()) {
      feedback.value = '测点或坐标变换无效，未创建批注。';
      return;
    }
    anchor = new Vector3(...point).applyMatrix4(matrix);
  } else {
    const box = viewer.scene?.getAABB?.([source]);
    if (!box || box.length !== 6 || !Array.from(box).every(Number.isFinite)) {
      feedback.value = '测点或源构件不可定位，请先加载模型。';
      return;
    }
    anchor = new Vector3((box[0]! + box[3]!) / 2, (box[1]! + box[4]!) / 2, (box[2]! + box[5]!) / 2);
  }
  const worldPos = anchor.toArray();
  if (!worldPos.every(Number.isFinite)) {
    feedback.value = '当前坐标变换无效，未创建批注。';
    return;
  }
  busy.value = true;
  capture = new AbortController();
  const request = capture;
  const guard = createGenModelV1GenerationGuard(request.signal);
  try {
    const url = await localScreenshot().catch(() => undefined);
    if (request.signal.aborted) return;
    guard.assertCurrent();
    if (viewerRef.value !== viewer || tools !== store.value || !allowDraft()) return;
    const createdAt = Date.now();
    tools.addAnnotation({
      id: nowId('rule'), title: props.title, entityId: source, worldPos, visible: true, collapsed: false,
      labelWorldPos: getDefaultTextAnnotationLabelWorldPos(worldPos), createdAt, glyph: 'A' + (tools.annotations.value.length + 1),
      description: [props.detail, isPointMm(point) ? '设计测点 XYZ（mm）' + point.join(' / ') : '锚点采用源构件中心'].join('\n'),
      refno: source, refnos: memberIds,
      bindings: [{ refno: source, role: 'anchor', createdAt },
        ...memberIds.map(refno => ({ refno, role: 'member' as const, createdAt }))],
      ...(url ? { screenshot: { url, capturedAt: createdAt, mimeType: 'image/jpeg' } } : {}),
    });
    feedback.value = url ? '已创建带截图的本机批注草稿，尚未提交。' : '已创建本机草稿，截图未取得或过大，尚未提交。';
  } catch {
    if (!request.signal.aborted) feedback.value = '校审环境变化或草稿创建失败，请重新核对。';
  } finally {
    guard.dispose();
    if (request === capture) busy.value = false;
  }
}
</script>

<template>
  <div class="draft">
    <button type="button" data-testid="rule-check-draft" :disabled="disabled || busy" @click.stop="createDraft">
      {{ busy ? '提取当前视图…' : '创建本机批注草稿' }}
    </button>
    <p v-if="feedback" role="status">{{ feedback }}</p>
  </div>
</template>

<style scoped>
.draft{font-size:12px}
button{padding:3px 7px;border:1px solid #a8c6da;border-radius:4px;background:white;color:#125582}
button:disabled{opacity:.5}
p{margin-top:4px;color:#465c74}
</style>
