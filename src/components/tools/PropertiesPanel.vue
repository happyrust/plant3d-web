<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { Search, ChevronDown, ChevronRight, DoorOpen, History } from 'lucide-vue-next';

import ScrollArea from '@/components/ui/ScrollArea.vue';
import { ensurePanelAndActivate } from '@/composables/useDockApi';
import { openRoomInfo } from '@/composables/useRoomInfo';
import { useSelectionStore } from '@/composables/useSelectionStore';
import { useToolStore } from '@/composables/useToolStore';
import { getModelSource } from '@/model-source';
import { requestModelVersionInspect } from '@/utils/modelUnitVersionCompare';

const sel = useSelectionStore();
const toolStore = useToolStore();

/**
 * 标题栏「历史」（ADR 0066 入口之三，与模型树右键「查看历史版本」同一条路）：把当前选中的节点交给「节点版本」面板，
 * 面板自己解它所属的最小交付单元、按类型定对比范围。已删除的幽灵行也能查——它的历史正是要看的东西。
 */
function inspectSelectedHistory(): void {
  const refno = sel.selectedRefno.value;
  if (!refno) return;
  requestModelVersionInspect(refno);
  ensurePanelAndActivate('modelVersionCompare');
}

/** 「房间」钮（plant-ui 属性面板房号芯片的对应物）：开「关联房间」浮窗看当前选中的全部归属。 */
function inspectSelectedRooms(): void {
  const refno = sel.selectedRefno.value;
  if (refno) openRoomInfo(refno);
}

// useQuery 会在 selectedRefno.value 变化时自动触发，
// 且具备缓存机制，因此无需手动 watch 调用 loadProperties。

const searchQuery = ref('');

// 折叠状态
const collapsedGroups = ref<Set<string>>(new Set());

type PropertyType = 'string' | 'number' | 'boolean' | 'object' | 'null';

type PropertyRow = {
  key: string;
  value: unknown;
  type: PropertyType;
  displayValue: string;
  /** 鼠标悬停展示的原始值（引用属性解析为 full_name 后，tooltip 仍保留参考号） */
  title?: string;
};

type PropertyGroup = {
  id: string;
  name: string;
  rows: PropertyRow[];
};

// 通用属性优先排序列表（按顺序）
const GENERAL_PRIORITY_ORDER = ['NAME', 'REFNO', 'TYPE', 'OWNER'];

// 通用属性键名列表（基础属性）
const GENERAL_KEYS = new Set([
  'NAME', 'TYPE', 'REFNO', 'OWNER', 'LOCK', 'BUILT', 'CREF',
  'DBREF', 'FLNN', 'DLEVEL', 'DESCRIPTION', 'PURPOSE', 'FUNCTION',
]);

// 通用属性排序函数
function sortGeneralProperties(rows: PropertyRow[]): PropertyRow[] {
  const priorityMap = new Map(GENERAL_PRIORITY_ORDER.map((key, idx) => [key, idx]));

  return [...rows].sort((a, b) => {
    const aKey = a.key.toUpperCase();
    const bKey = b.key.toUpperCase();
    const aPriority = priorityMap.get(aKey);
    const bPriority = priorityMap.get(bKey);

    // 优先级属性排在前面
    if (aPriority !== undefined && bPriority !== undefined) {
      return aPriority - bPriority;
    }
    if (aPriority !== undefined) return -1;
    if (bPriority !== undefined) return 1;

    // 其他属性按字母排序
    return aKey.localeCompare(bKey);
  });
}

// UDA 属性前缀
const UDA_PREFIXES = [':'];

function getPropertyType(v: unknown): PropertyType {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return 'string';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'boolean';
  return 'object';
}

function formatValue(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function formatRefnoDisplay(v: unknown): string {
  if (typeof v !== 'string') return formatValue(v);

  const raw = v.trim();
  if (!raw) return raw;

  const normalized = raw.replace(/^=/, '').trim();
  const match = normalized.match(/^(\d+)[_/:](\d+)$/) ?? normalized.match(/^(\d+)\/(\d+)$/);

  if (!match) return raw;
  return `=${match[1]}/${match[2]}`;
}

function classifyProperty(key: string): 'general' | 'component' | 'uda' {
  // UDA 属性通常以 : 开头
  if (UDA_PREFIXES.some((prefix) => key.startsWith(prefix))) {
    return 'uda';
  }
  // 通用属性
  if (GENERAL_KEYS.has(key.toUpperCase())) {
    return 'general';
  }
  // 其余为元件属性
  return 'component';
}

// 引用类属性（值形如 "pe:2013286704_661"，例如 OWNER/REFNO）的 full_name 由后端 ui-attr
// 响应直接给出（键为属性名），前端只读不再逐个回查。
const refFullNames = sel.refFullNames;

const GROUP_MEMBERSHIP_GROUP_ID = 'group-membership';

type GroupMembership = {
  /** 被收录的是选中构件自己（否则是它主链上的某个祖先） */
  direct: boolean;
  member: string;
  group: string;
  groupNoun: string;
  groupName: string | null;
  via: string;
};

/**
 * 「所属分组」：选中构件（或它主链上的某一级）被哪些分组经 GPITEM 收录，来自 `tree/ancestors` 的 `secondary_parents`。
 * 服务端不给这一格（老服务端 / 反查不可用）就不出这一组；已删除的幽灵行不查。
 */
const groupMemberships = ref<GroupMembership[]>([]);
let groupMembershipSeq = 0;

watch(
  () => [sel.selectedRefno.value, sel.selectedIsDeleted.value, sel.selectedVersionPin.value] as const,
  async ([refno, deleted, pin]) => {
    const seq = ++groupMembershipSeq;
    groupMemberships.value = [];
    if (!refno || deleted || pin) return;
    try {
      const resp = await getModelSource().tree.ancestors(refno);
      if (seq !== groupMembershipSeq || !resp.success) return;
      const self = resp.refnos[0];
      groupMemberships.value = (resp.secondary_parents ?? []).map((item) => ({
        direct: item.member === self,
        member: item.member,
        group: item.group,
        groupNoun: item.group_noun,
        groupName: item.group_name,
        via: item.via,
      }));
    } catch {
      // 分组归属只是附加信息，取不到不影响属性展示
    }
  },
  { immediate: true },
);

function slashRefno(refno: string): string {
  return refno.replace('_', '/');
}

const groupMembershipRows = computed<PropertyRow[]>(() => {
  const seen = new Set<string>();
  return groupMemberships.value.map((item): PropertyRow => {
    const label = item.groupName || `${item.groupNoun} ${slashRefno(item.group)}`;
    const key = seen.has(label) ? `${label}（${slashRefno(item.via)}）` : label;
    seen.add(key);
    return {
      key,
      value: item.group,
      type: 'string',
      displayValue: item.direct ? `GPITEM ${slashRefno(item.via)}` : `经祖先 ${slashRefno(item.member)}`,
      title: `${item.groupNoun} ${slashRefno(item.group)} 经 GPITEM ${slashRefno(item.via)} 收录 ${slashRefno(item.member)}`,
    };
  });
});

const groups = computed<PropertyGroup[]>(() => {
  const data = sel.propertiesData.value;
  if (!data) return [];

  const query = searchQuery.value.toLowerCase().trim();
  const displayMode = toolStore.attributeDisplayMode.value;

  const general: PropertyRow[] = [];
  const component: PropertyRow[] = [];
  const uda: PropertyRow[] = [];

  Object.keys(data)
    .sort((a, b) => a.localeCompare(b))
    .forEach((key) => {
      const isRefno = key.toUpperCase() === 'REFNO';
      const rawValue = data[key];
      const resolvedFullName = refFullNames.value?.[key];
      const baseDisplay = isRefno ? formatRefnoDisplay(rawValue) : formatValue(rawValue);
      const row: PropertyRow = {
        key,
        value: rawValue,
        type: getPropertyType(rawValue),
        displayValue: resolvedFullName ?? baseDisplay,
        title: resolvedFullName ? `${resolvedFullName}\n${formatValue(rawValue)}` : undefined,
      };

      // 搜索过滤
      if (query) {
        const matchKey = row.key.toLowerCase().includes(query);
        const matchValue = row.displayValue.toLowerCase().includes(query);
        if (!matchKey && !matchValue) return;
      }

      const category = classifyProperty(key);
      if (category === 'general') {
        general.push(row);
      } else if (category === 'uda') {
        uda.push(row);
      } else {
        component.push(row);
      }
    });

  const result: PropertyGroup[] = [];

  // 根据显示模式过滤
  if (displayMode === 'all' || displayMode === 'general') {
    if (general.length > 0) {
      result.push({ id: 'general', name: '通用属性', rows: sortGeneralProperties(general) });
    }
  }
  if (displayMode === 'all' || displayMode === 'component') {
    if (component.length > 0) {
      result.push({ id: 'component', name: '元件属性', rows: component });
    }
  }
  if (displayMode === 'all' || displayMode === 'uda') {
    if (uda.length > 0) {
      result.push({ id: 'uda', name: 'UDA属性', rows: uda });
    }
  }
  if (displayMode === 'all' || displayMode === 'general') {
    const memberships = groupMembershipRows.value.filter((row) => !query
      || row.key.toLowerCase().includes(query)
      || row.displayValue.toLowerCase().includes(query));
    if (memberships.length > 0) {
      result.push({ id: GROUP_MEMBERSHIP_GROUP_ID, name: '所属分组', rows: memberships });
    }
  }

  return result;
});

const stats = computed(() => {
  const data = sel.propertiesData.value;
  if (!data) return { total: 0, filtered: 0 };
  const total = Object.keys(data).length;
  const filtered = groups.value.reduce((sum, g) => (g.id === GROUP_MEMBERSHIP_GROUP_ID ? sum : sum + g.rows.length), 0);
  return { total, filtered };
});

/** gen-model-v1 直读源的诊断提示（旧后端没有这一格，返回 null 不渲染） */
const diagnosticsHint = computed<{ text: string; title: string } | null>(() => {
  const d = sel.propertiesDiagnostics.value;
  if (!d) return null;
  const undecoded = d.undecoded ?? [];
  const conflicts = d.shape_conflicts ?? [];
  if (undecoded.length === 0 && conflicts.length === 0 && d.complete !== false) return null;
  const parts: string[] = [];
  if (undecoded.length > 0) parts.push(`${undecoded.length} 个属性未解码`);
  if (conflicts.length > 0) parts.push(`${conflicts.length} 个属性形状与声明不符`);
  if (d.complete === false && parts.length === 0) parts.push('属性表不完整');
  const source = d.source ? `${d.source} 直读` : '直读';
  return {
    text: `${source}：${parts.join('，')}`,
    title: [
      undecoded.length > 0 ? `未解码：${undecoded.join(', ')}` : '',
      conflicts.length > 0 ? `形状冲突：${conflicts.join(', ')}` : '',
    ].filter(Boolean).join('\n'),
  };
});

function toggleGroup(groupId: string) {
  if (collapsedGroups.value.has(groupId)) {
    collapsedGroups.value.delete(groupId);
  } else {
    collapsedGroups.value.add(groupId);
  }
}

function isGroupCollapsed(groupId: string): boolean {
  return collapsedGroups.value.has(groupId);
}
</script>

<template>
  <div class="inspector flex h-full flex-col" data-testid="properties-panel">
    <div v-if="sel.selectedRefno.value" class="inspector-heading">
      <div class="flex min-w-0 items-center gap-2">
        <strong class="truncate font-semibold"
          :title="sel.fullName.value ? `${sel.fullName.value}\n${sel.selectedRefno.value}` : sel.selectedRefno.value">
          {{ sel.fullName.value || sel.selectedRefno.value }}
        </strong>
        <span class="ml-auto shrink-0 text-xs text-slate-600">只读</span>
      </div>
      <div class="mt-1 flex flex-wrap items-center gap-1">
        <span v-if="sel.fullName.value" class="mr-auto truncate text-xs tabular-nums text-slate-600"
          :title="sel.selectedRefno.value">{{ sel.selectedRefno.value }}</span>
        <button type="button"
          :title="`查看 ${sel.selectedRefno.value} 归属的全部房间`"
          data-testid="properties-rooms" @click="inspectSelectedRooms">
          <DoorOpen :size="14" />房间
        </button>
        <button type="button"
          :title="`查看 ${sel.selectedRefno.value} 的版本历史（属性变化时间线 + 模型对比）`"
          data-testid="properties-history" @click="inspectSelectedHistory">
          <History :size="14" />历史
        </button>
      </div>
    </div>

    <!-- 版本钉住（版本对比里在三维点了 A / B 隔离图层的构件）：下面列的是那一版的属性，不是当前会话的 -->
    <div v-if="sel.selectedVersionPin.value"
      class="flex-shrink-0 border-b border-amber-200 bg-amber-50/80 px-3 py-1.5 text-[11px] text-amber-900"
      :data-sesno="sel.selectedVersionPin.value.sesno"
      data-testid="properties-version-pin-notice">
      属性来自版本 <span class="font-semibold">{{ sel.selectedVersionPin.value.label }} · sesno {{ sel.selectedVersionPin.value.sesno }}</span>
      <span v-if="sel.selectedVersionPin.value.label === '浏览'">（随时间轴更新）</span>
    </div>

    <div v-if="sel.propertiesData.value" class="property-filter">
      <Search aria-hidden="true" :size="14" />
      <input v-model="searchQuery" type="search" placeholder="筛选属性" aria-label="筛选属性名称或值" />
      <span v-if="stats.total > 0">{{ stats.filtered }} / {{ stats.total }}</span>
    </div>

    <!-- 已删除构件（模型版本差异模式里的幽灵行）：当前会话里没有它，不拉属性，也不当错误 -->
    <div v-if="sel.selectedIsDeleted.value"
      class="flex flex-1 items-center justify-center p-3"
      data-testid="properties-deleted-notice">
      <div class="rounded bg-muted px-3 py-2 text-xs text-muted-foreground">
        该构件已删除，属性见底部属性历史对比
      </div>
    </div>

    <!-- 加载状态 -->
    <div v-else-if="sel.propertiesLoading.value" class="flex flex-1 items-center justify-center">
      <div class="flex items-center gap-2 text-xs text-muted-foreground">
        <div class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        <span>加载中...</span>
      </div>
    </div>

    <div v-else-if="sel.propertiesMissing?.value" data-testid="properties-version-missing" class="inspector-empty">
      {{ sel.propertiesMissing.value }}
    </div>
    <!-- 错误状态 -->
    <details v-else-if="sel.propertiesError.value" class="p-3 text-xs leading-5 text-slate-600 [overflow-wrap:anywhere]">
      <summary class="cursor-pointer text-red-800">属性加载失败，查看详情</summary>
      {{ sel.propertiesError.value }}
    </details>
    <div v-else-if="!sel.propertiesData.value || groups.length === 0" class="inspector-empty">
      {{ !sel.selectedRefno.value ? '在模型树或三维视图中点击选择对象' : searchQuery ? '无匹配属性' : '暂无属性' }}
    </div>

    <!-- 分组属性列表 -->
    <ScrollArea v-else class="min-h-0 flex-1">
      <div class="divide-y divide-border">
        <div v-for="group in groups" :key="group.id">
          <button type="button" class="property-group" :aria-expanded="!isGroupCollapsed(group.id)"
            @click="toggleGroup(group.id)">
            <component :is="isGroupCollapsed(group.id) ? ChevronRight : ChevronDown" :size="14" />
            <span>{{ group.name }}</span>
            <span class="ml-auto font-normal text-slate-600">{{ group.rows.length }}</span>
          </button>
          <table v-if="!isGroupCollapsed(group.id)" class="w-full table-fixed" :aria-label="group.name">
            <tbody>
              <tr v-for="row in group.rows" :key="row.key">
                <th scope="row" class="w-[40%] truncate" :title="row.key">{{ row.key }}</th>
                <td :title="row.title ?? row.displayValue" :class="{ 'text-slate-500': row.type === 'null' }">
                  {{ row.displayValue }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div v-if="diagnosticsHint"
        data-testid="properties-diagnostics-hint"
        class="border-t border-border/60 px-2 py-1 text-[10px] text-muted-foreground"
        :title="diagnosticsHint.title">
        {{ diagnosticsHint.text }}
      </div>
    </ScrollArea>
  </div>
</template>

<style scoped>
.inspector {
  color: var(--workbench-ink);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.inspector-heading {
  padding: 9px 10px 4px;
}

.inspector-heading button,
.property-group,
.property-filter {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
}

.inspector-heading button {
  padding: 0 4px;
  height: 26px;
  color: var(--workbench-blue);
  border-radius: 3px;
}

.inspector button:hover {
  background: var(--workbench-hover);
}

.property-filter {
  position: relative;
  flex: none;
  padding: 5px 8px;
  gap: 8px;
  color: var(--workbench-muted);
  white-space: nowrap;
}

.property-filter svg {
  position: absolute;
  left: 16px;
  pointer-events: none;
}

.property-filter input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 6px 0 26px;
  border: 1px solid var(--workbench-line);
  border-radius: 3px;
  color: var(--workbench-ink);
}

.property-filter input::placeholder {
  color: var(--workbench-muted);
}

.inspector-empty {
  padding: 16px 12px;
  font-size: 12px;
  color: var(--workbench-muted);
}

.property-group {
  width: 100%;
  height: 30px;
  background: var(--workbench-surface);
  border-bottom: 1px solid var(--workbench-line);
  padding: 0 10px 0 6px;
  font-weight: 600;
}

.inspector :is(td, th) {
  padding: 5px 10px;
  vertical-align: top;
  font-size: 12px;
  line-height: 18px;
  text-align: left;
  font-weight: 400;
  overflow-wrap: anywhere;
  border-bottom: 1px solid #e6ebf0;
}

.inspector th {
  color: var(--workbench-muted);
  border-right: 1px solid #e6ebf0;
}

.inspector tr:hover {
  background: var(--workbench-surface);
}
</style>
