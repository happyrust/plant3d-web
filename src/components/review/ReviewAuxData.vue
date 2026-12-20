<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import CollisionResultList from './CollisionResultList.vue';

import type { CollisionItem, CollisionDataResponse, PmsCollisionItem, PmsQualityItem, PmsOtVerificationItem, PmsRuleItem, AuxDataResponse } from '@/api/reviewApi';

import { reviewGetAuxData, reviewGetCollisionData, AUX_DATA_DEFAULT_AUTH } from '@/api/reviewApi';
import { useReviewStore } from '@/composables/useReviewStore';
import { useUserStore } from '@/composables/useUserStore';
import { useViewerContext } from '@/composables/useViewerContext';

const reviewStore = useReviewStore();
const userStore = useUserStore();
const viewerContext = useViewerContext();

type AuxContextStatus = 'ready' | 'degraded' | 'blocked';

type AuxContextSummary = {
  status: AuxContextStatus;
  projectId: string | null;
  formId: string | null;
  requesterId: string | null;
  refnos: string[];
  missingFields: string[];
};

function readProjectIdFromSession(): string | null {
  if (typeof sessionStorage === 'undefined') return null;

  try {
    const raw = sessionStorage.getItem('embed_mode_params');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { projectId?: string | null };
    const projectId = parsed.projectId?.trim();
    return projectId || null;
  } catch {
    return null;
  }
}

function normalizeCollisionObjectIds(item: CollisionItem): string[] {
  return [item.ObjectOne, item.ObjectTow]
    .map((value) => value?.trim())
    .filter((value): value is string => !!value);
}

/**
 * DtxCompatScene 没有 `setObjectsHighlighted` / `highlightedObjectIds`（碰撞高亮走的是
 * viewer 的兼容扩展），这里按运行时实际存在的可选能力取用，不做任何行为变更。
 */
type SceneWithHighlight = {
  highlightedObjectIds?: string[];
  setObjectsHighlighted?: (objectIds: string[], highlighted: boolean) => void;
};

function getSceneWithHighlight(): SceneWithHighlight | null {
  const viewer = viewerContext.viewerRef.value as { scene?: unknown } | null;
  const scene = viewer?.scene;
  if (!scene || typeof scene !== 'object') return null;
  return scene as SceneWithHighlight;
}

function clearViewerHighlight(): void {
  const scene = getSceneWithHighlight();
  if (!scene?.setObjectsHighlighted) return;

  const highlighted = Array.isArray(scene.highlightedObjectIds)
    ? scene.highlightedObjectIds
    : [];

  if (highlighted.length > 0) {
    scene.setObjectsHighlighted(highlighted, false);
  }
}

const currentTask = reviewStore.currentTask;
const recheckLabels: Record<string,string> = {
  pending:'复核中', persistent:'仍有违规', pending_confirmation:'未再检出，请校审人确认', uncheckable:'证据不足，无法复核',
};
const sessionProjectId = computed(() => readProjectIdFromSession());
const currentTaskRefnos = computed(() =>
  (currentTask.value?.components || [])
    .map((component) => component.refNo?.trim())
    .filter((refno): refno is string => !!refno)
);
const currentRequesterId = computed(() => {
  const userId = userStore.currentUser.value?.id?.trim();
  return userId || null;
});
const currentFormId = computed(() => currentTask.value?.formId?.trim() || null);
const auxContextSummary = computed<AuxContextSummary>(() => {
  const projectId = auxProjectId.value.trim() || sessionProjectId.value;
  const formId = currentFormId.value;
  const requesterId = currentRequesterId.value;
  const refnos = currentTaskRefnos.value;
  const missingFields: string[] = [];

  if (!projectId) missingFields.push('项目编号');
  if (!formId) missingFields.push('单据编号');
  if (!requesterId) missingFields.push('申请人编号');
  if (refnos.length === 0) missingFields.push('构件编号');

  return {
    status: missingFields.length === 0 ? 'ready' : refnos.length > 0 ? 'degraded' : 'blocked',
    projectId: projectId || null,
    formId,
    requesterId,
    refnos,
    missingFields,
  };
});
const canQueryAuxData = computed(() => !!currentTask.value && auxContextSummary.value.missingFields.length === 0);
const canQueryCollision = computed(() => !!currentTask.value && currentTaskRefnos.value.length > 0);

// 碰撞数据
const collisionRefno = ref('');
const collisionLoading = ref(false);
const collisionError = ref<string | null>(null);
const collisionData = ref<CollisionDataResponse | null>(null);

async function queryCollision() {
  if (!canQueryCollision.value) {
    collisionData.value = null;
    collisionError.value = '当前任务缺少可用的 refNo，无法查询碰撞数据';
    return;
  }

  const ticket = ++collisionGeneration;
  collisionLoading.value = true;
  collisionError.value = null;
  try {
    const fallbackRefno = currentTaskRefnos.value[0] || undefined;
    const response = await reviewGetCollisionData({
      refno: collisionRefno.value.trim() || fallbackRefno,
      limit: 100,
      offset: 0,
    });
    if (ticket === collisionGeneration) collisionData.value = response;
  } catch (e) {
    if (ticket !== collisionGeneration) return;
    collisionError.value = e instanceof Error ? e.message : '查询失败';
  } finally {
    if (ticket === collisionGeneration) collisionLoading.value = false;
  }
}

function handleCollisionLocate(item: CollisionItem) {
  const viewer = viewerContext.viewerRef.value;
  const objectIds = normalizeCollisionObjectIds(item);
  if (!viewer || objectIds.length === 0) return;

  const aabb = viewer.scene?.getAABB?.(objectIds) ?? null;
  if (!aabb) return;

  viewer.cameraFlight?.flyTo?.({ aabb, fit: true, duration: 0.8 });
}

function handleCollisionHighlight(item: CollisionItem) {
  const viewer = viewerContext.viewerRef.value;
  const scene = getSceneWithHighlight();
  const objectIds = normalizeCollisionObjectIds(item);
  if (!scene?.setObjectsHighlighted || objectIds.length === 0) return;

  clearViewerHighlight();

  const existingObjectIds = objectIds.filter((objectId) => !!viewer?.scene?.getAABB?.([objectId]));
  if (existingObjectIds.length === 0) return;

  scene.setObjectsHighlighted(existingObjectIds, true);
}

// 辅助数据
const AUX_UCODE_KEY = 'review_aux_ucode';
const AUX_UKEY_KEY = 'review_aux_ukey';
const auxUCode = ref(localStorage.getItem(AUX_UCODE_KEY) || AUX_DATA_DEFAULT_AUTH.uCode);
const auxUKey = ref(localStorage.getItem(AUX_UKEY_KEY) || AUX_DATA_DEFAULT_AUTH.uKey);
watch(auxUCode, (v) => localStorage.setItem(AUX_UCODE_KEY, v));
watch(auxUKey, (v) => localStorage.setItem(AUX_UKEY_KEY, v));

const auxProjectId = ref('');
const auxMajor = ref('BZ');
const auxLoading = ref(false);
const auxError = ref<string | null>(null);
const auxData = ref<AuxDataResponse | null>(null);
const activeAuxTab = ref<'collision' | 'quality' | 'otverification' | 'rules'>('collision');

const ruleSource = computed(() => auxData.value?.rule_source);
const rulesCountLabel = computed(() => ruleSource.value?.status === 'unavailable' ? '不可用' : String(rulesTotal.value));
const rulesTotal = computed(() => auxData.value?.rules_total ?? auxData.value?.data.rules.length ?? 0);
const historyId = ref('');
const sourceLabels = { bound: '任务原批次', matched: '匹配的正式批次', unavailable: '当前结果不可用', history: '历史批次（只读）' };
const severityLabels: Record<string, string> = { error: '违规', warning: '警告', reminder: '提醒', semi_auto: '半自动' };
const ruleRows = computed(() => (auxData.value?.data.rules ?? []).map(item => {
  if ('rule_id' in item) return {
    key: item.run_id + '/' + item.seq, rule: item.rule_id, source: item.source_refno, target: item.target_refno,
    discipline: item.discipline, severity: severityLabels[item.severity] ?? item.severity, detail: item.detail,
    measured: item.measured_mm == null ? undefined : item.measured_mm + ' mm',
    requirement: item.effective_requirement || (item.threshold_mm == null ? undefined : item.threshold_mm + ' mm'),
    status: item.waiver_status || '未豁免',
  };
  return { key: '', rule: 'PMS', source: item.ChkElmName, target: item.ChkElmOwnerName, discipline: item.Department,
    severity: undefined, detail: item.Message, measured: undefined, requirement: undefined, status: item.Status };
}));

let generation = 0;
let activeRequest: AbortController | undefined;
let collisionGeneration = 0;
function invalidateQuery() {
  generation++;
  activeRequest?.abort();
  auxData.value = null;
  auxError.value = null;
  auxLoading.value = false;
  historyId.value = '';
}
onBeforeUnmount(() => { invalidateQuery(); collisionGeneration++; });
watch([auxProjectId, auxMajor, currentFormId, currentRequesterId, () => currentTask.value?.id, () => currentTaskRefnos.value.join(',')], invalidateQuery, { flush: 'sync' });

async function fetchAuxDataForCurrentTask(page = 1, history = '', pinned = false) {
  if (!currentTask.value || !canQueryAuxData.value) return;
  const ticket = ++generation;
  activeRequest?.abort();
  const controller = new AbortController();
  activeRequest = controller;
  const timeout = setTimeout(() => controller.abort(), 30000);
  const context = auxContextSummary.value;
  auxLoading.value = true;
  auxError.value = null;
  try {
    const response = await reviewGetAuxData({
      project_id: context.projectId!, task_id: currentTask.value.id, form_id: context.formId!,
      model_refnos: context.refnos, major: auxMajor.value.trim() || 'general', requester_id: context.requesterId!,
      page, page_size: 100, new_search: !pinned,
      rule_run_id: pinned ? ruleSource.value?.run_id ?? undefined : undefined,
      history_run_id: history || undefined,
    }, { uCode: auxUCode.value.trim(), uKey: auxUKey.value.trim(), signal: controller.signal });
    if (ticket !== generation) return;
    if (response.code !== 200 && response.code !== 0) throw new Error(response.message || '查询失败');
    historyId.value = history;
    auxData.value = response;
  } catch (e) {
    if (ticket !== generation) return;
    auxData.value = null;
    auxError.value = e instanceof Error ? e.message : '请求失败';
  } finally {
    clearTimeout(timeout);
    if (ticket === generation) auxLoading.value = false;
  }
}

watch(currentTask, () => {
  invalidateQuery();
  collisionGeneration++;
  collisionRefno.value = '';
  collisionLoading.value = false;
  collisionError.value = null;
  collisionData.value = null;

  auxLoading.value = false;
  auxError.value = null;
  auxData.value = null;
  auxProjectId.value = '';

  clearViewerHighlight();
}, { immediate: true });
</script>

<template>
  <div class="min-w-0">
    <p v-if="currentTask?.clearanceRecheckRun" class="my-2 break-all rounded border bg-sky-50 p-2 text-xs text-sky-900">
      净空复核 · {{ currentTask.status === 'approved' && currentTask.clearanceRecheckState === 'pending_confirmation'
        ? '未再检出，校审已批准' : recheckLabels[currentTask.clearanceRecheckState ?? ''] ?? '待核对' }}<br />
      批次 {{ currentTask.clearanceRecheckRun }}
    </p>
    <div class="text-sm font-semibold">辅助校审数据</div>
    <div class="mt-2 space-y-3">
      <!-- 碰撞数据查询 -->
      <div class="min-w-0">
        <div class="text-xs font-medium">碰撞数据查询</div>
        <p class="mt-1 text-xs" :class="canQueryCollision ? 'text-muted-foreground' : 'text-amber-800'">
          {{ canQueryCollision ? '默认查询全部构件，输入编号可查单个构件。' : '缺少构件编号，无法查询碰撞。' }}
        </p>
        <div class="mt-2 flex gap-2">
          <input v-model="collisionRefno"
            type="text"
            aria-label="碰撞查询构件编号"
            placeholder="构件编号（可选）"
            class="h-8 flex-1 rounded-md border px-2 text-xs" />
          <button type="button"
            class="h-8 rounded-md border px-3 text-xs hover:bg-muted disabled:opacity-50"
            :disabled="collisionLoading || !canQueryCollision"
            @click="queryCollision">
            查询
          </button>
        </div>
        <div v-if="collisionLoading" class="mt-2 text-xs text-muted-foreground">查询中...</div>
        <div v-else-if="collisionError" class="mt-2 text-xs text-danger">{{ collisionError }}</div>
        <CollisionResultList v-else-if="collisionData && collisionData.data.length > 0"
          class="mt-2"
          :items="collisionData.data"
          :total="collisionData.total"
          @locate="handleCollisionLocate"
          @highlight="handleCollisionHighlight" />
        <div v-else-if="collisionData && collisionData.data.length === 0" class="mt-2 text-xs text-muted-foreground">
          无碰撞数据
        </div>
      </div>

      <!-- 外部辅助数据 -->
      <div class="min-w-0">
        <div class="text-xs font-medium">外部辅助数据</div>
        <p v-if="auxContextSummary.status === 'ready'" class="mt-1 text-xs text-muted-foreground">
          任务包含 {{ auxContextSummary.refnos.length }} 个构件。
        </p>
        <p v-else class="mt-1 text-xs" :class="auxContextSummary.status === 'degraded' ? 'text-amber-800' : 'text-danger'">
          缺少{{ auxContextSummary.missingFields.join('、') }}。
        </p>
        <div class="mt-2 grid grid-cols-2 gap-1.5">
          <input v-model="auxProjectId" type="text" aria-label="项目编号" :placeholder="auxContextSummary.projectId || '项目编号'" class="col-span-2 h-8 border px-2 text-xs" />
          <output class="col-span-2 flex min-h-8 items-center border bg-muted/40 px-2 text-xs text-muted-foreground" aria-label="单据编号">
            {{ auxContextSummary.formId ? `单据编号 ${auxContextSummary.formId}` : '未绑定单据' }}
          </output>
          <input v-model="auxMajor" type="text" aria-label="专业" placeholder="专业（默认通用）" class="col-span-2 h-8 border px-2 text-xs" />
          <input v-model="auxUCode" type="text" aria-label="用户编码" placeholder="用户编码" class="h-8 border px-2 text-xs" />
          <input v-model="auxUKey" type="password" autocomplete="off" aria-label="访问密钥" placeholder="访问密钥" class="h-8 border px-2 text-xs" />
        </div>
        <div class="mt-2 flex gap-2">
          <button type="button"
            class="h-8 flex-1 rounded-md border px-3 text-xs hover:bg-muted disabled:opacity-50"
            :disabled="!currentTask || auxLoading || !canQueryAuxData"
            @click="fetchAuxDataForCurrentTask()">
            获取当前任务辅助数据
          </button>
        </div>
        <div v-if="auxLoading" class="mt-2 text-xs text-muted-foreground">请求中...</div>
        <div v-else-if="auxError" class="mt-2 text-xs text-danger">{{ auxError }}</div>
        <template v-else-if="auxData">
          <div class="mt-2 flex flex-wrap gap-1">
            <button v-for="tab in (['collision', 'quality', 'otverification', 'rules'] as const)" :key="tab"
              type="button"
              class="rounded-md px-2 py-1 text-[11px] transition-colors"
              :class="activeAuxTab === tab ? 'bg-primary text-primary-foreground' : 'bg-muted/50 text-muted-foreground hover:bg-muted'"
              @click="activeAuxTab = tab">
              {{ { collision: '碰撞', quality: '质量', otverification: '二三维', rules: '规则' }[tab] }}
              ({{ tab === 'rules' ? rulesCountLabel : auxData!.data[tab]?.length || 0 }})
            </button>
          </div>
          <div v-if="activeAuxTab === 'rules' && ruleSource" class="mt-2 space-y-1 text-xs">
            <div>
              {{ sourceLabels[ruleSource.status] }} {{ ruleSource.run_id }}
              <span v-if="ruleSource.rule_pack_revision != null"> · 规则包 v{{ ruleSource.rule_pack_revision }}</span>
            </div>
            <p v-if="ruleSource.reason" class="text-amber-800">{{ ruleSource.reason }}</p>
            <p v-if="ruleSource.newer_incomplete && ruleSource.status === 'matched'" class="text-amber-800">有更新的批次未满足当前任务的完整校验条件。</p>
            <select v-if="ruleSource.history?.length" aria-label="查看历史校验批次" class="w-full rounded border p-1"
              :value="historyId" @change="fetchAuxDataForCurrentTask(1, ($event.target as HTMLSelectElement).value)">
              <option value="">返回当前任务结果</option>
              <option v-for="run in ruleSource.history" :key="run.run_id" :value="run.run_id">
                {{ run.created_at }} · v{{ run.rule_pack_revision }} · {{ run.run_id }}
                {{ run.scope_complete ? '' : '局部或覆盖不完整' }} {{ run.model_current ? '' : '模型版本不同或未知' }} {{ run.pack_current ? '' : '规则包已变化' }}
              </option>
            </select>
            <div v-if="rulesTotal > auxData.page_size && ruleSource.run_id" class="flex items-center justify-between">
              <button type="button" :disabled="auxData.page <= 1" @click="fetchAuxDataForCurrentTask(auxData.page - 1, historyId, true)">上一页</button>
              <span>第 {{ auxData.page }} 页，共 {{ rulesTotal }} 条</span>
              <button type="button" :disabled="auxData.page * auxData.page_size >= rulesTotal" @click="fetchAuxDataForCurrentTask(auxData.page + 1, historyId, true)">下一页</button>
            </div>
          </div>
          <div class="mt-2 max-h-64 overflow-auto rounded-md border text-[11px]">
            <table v-if="activeAuxTab === 'collision' && auxData!.data.collision.length > 0" class="w-full min-w-[420px]">
              <thead class="sticky top-0 bg-muted">
                <tr>
                  <th class="px-2 py-1 text-left font-medium">物项1(所属)</th>
                  <th class="px-2 py-1 text-left font-medium">物项2(所属)</th>
                  <th class="px-2 py-1 text-left font-medium">专业</th>
                  <th class="px-2 py-1 text-left font-medium">碰撞类型</th>
                  <th class="px-2 py-1 text-left font-medium">状态</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(item, i) in auxData!.data.collision" :key="i" class="border-t hover:bg-muted/30">
                  <td class="px-2 py-1">{{ (item as PmsCollisionItem).First || (item as CollisionItem).ObjectOne }}</td>
                  <td class="px-2 py-1">{{ (item as PmsCollisionItem).Second || (item as CollisionItem).ObjectTow }}</td>
                  <td class="px-2 py-1">{{ (item as PmsCollisionItem).FirstSpeciality || (item as CollisionItem).ObjectOneMajor }}</td>
                  <td class="px-2 py-1">{{ (item as PmsCollisionItem).TypeDesc || (item as CollisionItem).ErrorMsg }}</td>
                  <td class="px-2 py-1">{{ (item as PmsCollisionItem).StatusDesc || (item as CollisionItem).ErrorStatus }}</td>
                </tr>
              </tbody>
            </table>
            <table v-else-if="activeAuxTab === 'quality' && auxData!.data.quality.length > 0" class="w-full min-w-[420px]">
              <thead class="sticky top-0 bg-muted">
                <tr>
                  <th class="px-2 py-1 text-left font-medium">分支</th>
                  <th class="px-2 py-1 text-left font-medium">元素</th>
                  <th class="px-2 py-1 text-left font-medium">规则</th>
                  <th class="px-2 py-1 text-left font-medium">专业</th>
                  <th class="px-2 py-1 text-left font-medium">错误信息</th>
                  <th class="px-2 py-1 text-left font-medium">状态</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(item, i) in auxData!.data.quality" :key="i" class="border-t hover:bg-muted/30">
                  <td class="px-2 py-1">{{ item.BranchName }}</td>
                  <td class="px-2 py-1">{{ item.ElementName }}</td>
                  <td class="px-2 py-1">{{ item.RuleName }}</td>
                  <td class="px-2 py-1">{{ item.ProfessionalName }}</td>
                  <td class="px-2 py-1">{{ item.ErrorMessage }}</td>
                  <td class="px-2 py-1">{{ item.ErrorStatus }}</td>
                </tr>
              </tbody>
            </table>
            <table v-else-if="activeAuxTab === 'otverification' && auxData!.data.otverification.length > 0" class="w-full min-w-[420px]">
              <thead class="sticky top-0 bg-muted">
                <tr>
                  <th class="px-2 py-1 text-left font-medium">分支</th>
                  <th class="px-2 py-1 text-left font-medium">E3D对象</th>
                  <th class="px-2 py-1 text-left font-medium">PID 对象</th>
                  <th class="px-2 py-1 text-left font-medium">E3D值</th>
                  <th class="px-2 py-1 text-left font-medium">PID 值</th>
                  <th class="px-2 py-1 text-left font-medium">错误信息</th>
                  <th class="px-2 py-1 text-left font-medium">状态</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(item, i) in auxData!.data.otverification" :key="i" class="border-t hover:bg-muted/30">
                  <td class="px-2 py-1">{{ item.BranchName }}</td>
                  <td class="px-2 py-1">{{ item.E3DElement }}</td>
                  <td class="px-2 py-1">{{ item.PIDElement }}</td>
                  <td class="px-2 py-1">{{ item.E3DValue }}</td>
                  <td class="px-2 py-1">{{ item.PIDValue }}</td>
                  <td class="px-2 py-1">{{ item.Message }}</td>
                  <td class="px-2 py-1">{{ item.Status }}</td>
                </tr>
              </tbody>
            </table>
            <table v-else-if="activeAuxTab === 'rules' && ruleRows.length" class="w-full min-w-[720px]">
              <thead class="sticky top-0 bg-muted">
                <tr>
                  <th v-for="name in ['规则', '源构件', '目标 / 所属', '专业', '严重度', '实测', '要求', '说明', '状态']"
                    :key="name" class="px-2 py-1 text-left font-medium">
                    {{ name }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(item, i) in ruleRows" :key="item.key || i" class="border-t hover:bg-muted/30">
                  <td v-for="(value, col) in [item.rule, item.source, item.target, item.discipline, item.severity, item.measured, item.requirement, item.detail, item.status]"
                    :key="col" class="px-2 py-1">
                    {{ value || '—' }}
                  </td>
                </tr>
              </tbody>
            </table>
            <div v-else-if="activeAuxTab === 'rules' && ruleSource?.status === 'unavailable'" class="p-3 text-center text-muted-foreground">
              暂无可核验的规则结果
            </div>
            <div v-else class="p-3 text-center text-muted-foreground">
              该类别暂无数据
            </div>
          </div>
          <div class="mt-1 text-[10px] text-muted-foreground">
            合计：碰撞 {{ auxData!.data.collision.length }}，质量 {{ auxData!.data.quality.length }}，二三维 {{ auxData!.data.otverification.length }}，规则 {{ rulesCountLabel }}
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
