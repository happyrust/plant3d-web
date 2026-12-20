<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import {
  externalDimensionCategory,
  normalizeExternalDimension,
} from '../adapters/normalizeExternalDimensions';
import { normalizeUserDimension } from '../adapters/normalizeUserDimensions';
import { formatDimensionLabel } from '../kernel/format';
import { deriveDimensionValue } from '../kernel/value';

import {
  getDimensionBoundActions,
  isExternalDimensionRecord,
  isDimensionRebindAction,
  rebindActionSlot,
} from './dimensionBoundActions';

import type { DimensionBoundAction } from './dimensionBoundActions';
import type { ExternalDimensionRecord } from '../adapters/normalizeExternalDimensions';
import type { UserDimensionRecord } from '../domain/types';
import type { DimensionFormatPolicy } from '../kernel/format';
import type { NormalizedDimensionInput } from '../kernel/types';

type DimensionListItem = UserDimensionRecord | ExternalDimensionRecord;

const props = withDefaults(defineProps<{
  items: readonly DimensionListItem[];
  selectedId: string | null;
  user: { id: string; role: string } | null;
  formatPolicy: DimensionFormatPolicy;
  hiddenExternalIds?: readonly string[];
  locationBlocks?: ReadonlyMap<string, string>;
  hiddenByParentIds?: ReadonlySet<string>;
  /**
   * 父组件给某些行另起组名（MBD 按直段分组，W3-6）；返回 null 的行走默认的
   * 「用户尺寸 / 外部尺寸 / 外部标注图元」三分。列表顺序仍由父组件按组排好。
   */
  groupLabel?: (item: DimensionListItem) => string | null;
  /**
   * 组头上的整组临时显隐（ADR 0028；MBD 按类别成组，#103 M1-3）：父组件按组内条目给出状态，列表在
   * 组头渲染「临时隐藏本组 / 临时显示本组」并把点击交回 `onToggleGroupVisibility`；返回 null 的组
   * 不出按钮。状态与切换都在父组件，列表只渲染。
   */
  groupVisibility?: (items: readonly DimensionListItem[]) => 'visible' | 'hidden' | 'mixed' | null;
  onToggleGroupVisibility?: (items: readonly DimensionListItem[]) => void;
  onSelect: (item: DimensionListItem) => void;
  onAction: (action: DimensionBoundAction, item: DimensionListItem) => void;
}>(), {
  hiddenExternalIds: () => [],
  locationBlocks: () => new Map<string, string>(),
  hiddenByParentIds: () => new Set<string>(),
  // 函数型 prop 的默认值本身就是那个函数，不再套工厂：返回 null = 这一行没有自定义组名。
  groupLabel: () => null,
  groupVisibility: () => null,
  onToggleGroupVisibility: () => undefined,
});

const activeIndex = ref(0);
const hiddenExternal = computed(() => new Set(props.hiddenExternalIds));

function itemGroup(item: DimensionListItem): string {
  const named = props.groupLabel?.(item);
  if (named) return named;
  if (!isExternalDimensionRecord(item)) return '用户尺寸';
  return externalDimensionCategory(item) === 'annotation'
    ? '外部标注图元'
    : '外部尺寸';
}

/** 折叠状态只活在内存里，默认全部展开；组名一变（如成员数更新）就回到展开。 */
const collapsedGroups = ref<ReadonlySet<string>>(new Set());

type ListRow = Readonly<{
  item: DimensionListItem;
  index: number;
  group: string;
  /** 本行是该组第一行，组标题渲染在它前面（列表顺序由父组件按组排好）。 */
  headsGroup: boolean;
  /** 所在组折叠时整行不渲染，键盘也跳过它。 */
  visible: boolean;
}>;

const rows = computed<readonly ListRow[]>(() => {
  const groups = props.items.map(item => itemGroup(item));
  return props.items.map((item, index) => {
    const group = groups[index]!;
    return {
      item,
      index,
      group,
      headsGroup: index === 0 || groups[index - 1] !== group,
      visible: !collapsedGroups.value.has(group),
    };
  });
});

const groupSizes = computed(() => {
  const sizes = new Map<string, number>();
  for (const row of rows.value) sizes.set(row.group, (sizes.get(row.group) ?? 0) + 1);
  return sizes;
});

function toggleGroup(group: string): void {
  const next = new Set(collapsedGroups.value);
  if (!next.delete(group)) next.add(group);
  collapsedGroups.value = next;
}

/** 每组的条目（与 `groupSizes` 同一个分组口径），交给组头整组显隐的两个回调。 */
const groupItems = computed(() => {
  const byGroup = new Map<string, DimensionListItem[]>();
  for (const row of rows.value) {
    const members = byGroup.get(row.group);
    if (members) members.push(row.item);
    else byGroup.set(row.group, [row.item]);
  }
  return byGroup;
});

/** 出整组显隐按钮的组及其状态；父组件对某组返回 null 就不出按钮。 */
const groupVisibilities = computed(() => {
  const states = new Map<string, 'visible' | 'hidden' | 'mixed'>();
  for (const [group, members] of groupItems.value) {
    const state = props.groupVisibility(members);
    if (state) states.set(group, state);
  }
  return states;
});

function toggleGroupVisibility(group: string): void {
  props.onToggleGroupVisibility(groupItems.value.get(group) ?? []);
}

function isRowVisible(index: number): boolean {
  return rows.value[index]?.visible ?? false;
}

watch(
  () => [props.selectedId, props.items] as const,
  ([selectedId, items]) => {
    const selectedIndex = items.findIndex(item => item.id === selectedId);
    if (selectedIndex >= 0) {
      activeIndex.value = selectedIndex;
      return;
    }
    activeIndex.value = Math.min(
      activeIndex.value,
      Math.max(0, items.length - 1),
    );
  },
  { immediate: true },
);

function optionId(item: DimensionListItem): string {
  return `dimension-option-${item.id}`;
}

const activeDescendant = computed(() => {
  const row = rows.value[activeIndex.value];
  return row?.visible ? optionId(row.item) : undefined;
});

function actionsFor(item: DimensionListItem): readonly DimensionBoundAction[] {
  return getDimensionBoundActions(item, props.user);
}

function normalizedLabel(input: NormalizedDimensionInput): string {
  const formatted = formatDimensionLabel(
    input,
    deriveDimensionValue(input),
    props.formatPolicy,
  );
  return formatted.ok ? formatted.text : input.id;
}

function itemLabel(item: DimensionListItem): string {
  if (isExternalDimensionRecord(item)) {
    const normalized = normalizeExternalDimension(item);
    const label = 'formattedLabel' in normalized
      ? normalized.formattedLabel
      : normalizedLabel(normalized);
    return `${item.sourceLabel} ${label}`.trim();
  }

  const normalized = normalizeUserDimension(item);
  if (!normalized) return `STALE ${item.kind} ${item.id}`;
  return `${item.kind} ${normalizedLabel(normalized)}`;
}

function statusLabel(item: DimensionListItem): string {
  if (isExternalDimensionRecord(item)) return props.locationBlocks?.get(item.id) ?? '只读';
  if (item.validity === 'invalid') return 'STALE';
  const normalized = normalizeUserDimension(item);
  return normalized?.role === 'approximate' ? '近似' : '';
}

function actionLabel(
  action: Exclude<DimensionBoundAction, 'select'>,
  item: DimensionListItem,
): string {
  if (isDimensionRebindAction(action)) {
    const slot = rebindActionSlot(action);
    if (slot.startsWith('chain:')) {
      return `重绑点 ${Number(slot.slice('chain:'.length)) + 1}`;
    }
    const labels: Readonly<Record<string, string>> = {
      a: '重绑起点',
      b: '重绑终点',
      vertex: '重绑顶点',
      rayA: '重绑第一射线',
      rayB: '重绑第二射线',
      center: '重绑圆心',
      rim: '重绑圆周点',
    };
    return labels[slot] ?? '重绑锚点';
  }
  switch (action) {
    case 'delete':
      return '删除';
    case 'flip-angle':
      return '翻转角度';
    case 'toggle-orthogonal-snap':
      return '近 90° 吸附';
    case 'toggle-radial-display':
      return '切换半径/直径';
    case 'remove-last-chain-anchor':
      return '删除末点';
    case 'restore-auto-layout':
      return '恢复自动布局';
    case 'view-mbd-chain':
      return '查看尺寸链';
    case 'hide-external':
      if (isExternalDimensionRecord(item) && item.source === 'pipe-information') return '隐藏';
      if (props.hiddenByParentIds.has(item.id)) return '随主尺寸隐藏';
      return hiddenExternal.value.has(item.id) ? '临时显示' : '临时隐藏';
  }
}

function selectItem(item: DimensionListItem, index: number): void {
  activeIndex.value = index;
  if (!isExternalDimensionRecord(item) || !props.locationBlocks?.has(item.id)) props.onSelect(item);
}

function invokeAction(
  action: Exclude<DimensionBoundAction, 'select'>,
  item: DimensionListItem,
): void {
  props.onAction(action, item);
}

/** 键盘只在展开的行之间走；折叠组里的行跳过，到头就停住。 */
function stepActive(direction: 1 | -1): void {
  const count = props.items.length;
  let next = activeIndex.value + direction;
  while (next >= 0 && next < count && !isRowVisible(next)) next += direction;
  if (next >= 0 && next < count) activeIndex.value = next;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.target !== event.currentTarget) return;
  if (props.items.length === 0) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    stepActive(1);
    return;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    stepActive(-1);
    return;
  }

  const active = props.items[activeIndex.value];
  if (!active || !isRowVisible(activeIndex.value)) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    if (!isExternalDimensionRecord(active) || !props.locationBlocks?.has(active.id)) props.onSelect(active);
    return;
  }
  if (
    (event.key === 'Delete' || event.key === 'Backspace')
    && actionsFor(active).includes('delete')
  ) {
    event.preventDefault();
    props.onAction('delete', active);
  }
}
</script>

<template>
  <div class="dimension-semantic-list"
    :role="items.length ? 'listbox' : 'status'"
    :tabindex="items.length ? 0 : undefined"
    aria-label="尺寸列表"
    :aria-activedescendant="activeDescendant"
    @keydown="onKeydown">
    <template v-for="row in rows" :key="row.item.id">
      <div v-if="row.headsGroup"
        class="dimension-semantic-list__group"
        role="presentation">
        <button type="button"
          class="dimension-semantic-list__group-toggle"
          :data-group="row.group"
          :aria-expanded="row.visible"
          @click="toggleGroup(row.group)">
          {{ row.group }}
        </button>
        <span class="dimension-semantic-list__group-count"
          :data-group-count="row.group">
          {{ groupSizes.get(row.group) }}
        </span>
        <button v-if="groupVisibilities.has(row.group)"
          type="button"
          class="dimension-semantic-list__group-visibility"
          :data-group-visibility="row.group"
          :data-visibility="groupVisibilities.get(row.group)"
          :title="groupVisibilities.get(row.group) === 'mixed' ? '本组已有条目临时隐藏' : undefined"
          @click="toggleGroupVisibility(row.group)">
          {{ groupVisibilities.get(row.group) === 'hidden' ? '临时显示本组' : '临时隐藏本组' }}
        </button>
      </div>
      <div v-if="row.visible"
        :id="optionId(row.item)"
        class="dimension-semantic-list__row"
        :class="{ 'is-active': row.index === activeIndex }"
        role="option"
        :aria-selected="row.item.id === selectedId"
        :data-dimension-id="row.item.id"
        @click="selectItem(row.item, row.index)">
        <div class="dimension-semantic-list__content">
          <span>{{ itemLabel(row.item) }}</span>
          <span v-if="statusLabel(row.item)"
            class="dimension-semantic-list__status">
            {{ statusLabel(row.item) }}
          </span>
        </div>
        <div class="dimension-semantic-list__actions">
          <button v-for="action in actionsFor(row.item).filter(action => action !== 'select')"
            :key="action"
            type="button"
            :data-action="action"
            :disabled="(action === 'hide-external' && hiddenByParentIds.has(row.item.id))
              || (action === 'view-mbd-chain' && locationBlocks?.has(row.item.id))"
            @click.stop="invokeAction(action, row.item)">
            {{ actionLabel(action, row.item) }}
          </button>
        </div>
      </div>
    </template>
    <div v-if="items.length === 0" class="dimension-semantic-list__empty">
      暂无尺寸
    </div>
  </div>
</template>

<style scoped>
.dimension-semantic-list {
  display: flex;
  height: 100%;
  flex-direction: column;
  gap: 4px;
  overflow: auto;
  padding: 8px;
  outline: none;
}

.dimension-semantic-list__group {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 4px 2px;
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  opacity: 0.65;
}

.dimension-semantic-list__group-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  padding: 0;
  background: none;
  color: inherit;
  font: inherit;
  letter-spacing: inherit;
  cursor: pointer;
}

.dimension-semantic-list__group-toggle::before {
  content: '▾';
}

.dimension-semantic-list__group-toggle[aria-expanded='false']::before {
  content: '▸';
}

.dimension-semantic-list__group-count {
  font-weight: 400;
}

.dimension-semantic-list__group-visibility {
  margin-left: auto;
  border: 1px solid currentcolor;
  border-radius: 3px;
  padding: 0 4px;
  background: none;
  color: inherit;
  font: inherit;
  font-weight: 400;
  letter-spacing: normal;
  cursor: pointer;
}

.dimension-semantic-list__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  padding: 6px 8px;
}

.dimension-semantic-list__row.is-active {
  border-color: #7c3aed;
}

.dimension-semantic-list__row[aria-selected='true'] {
  background: rgb(124 58 237 / 12%);
}

.dimension-semantic-list__content,
.dimension-semantic-list__actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.dimension-semantic-list__content {
  min-width: 0;
  overflow-wrap: anywhere;
}

.dimension-semantic-list__actions {
  flex-wrap: wrap;
  margin-left: auto;
}

.dimension-semantic-list__status {
  flex-shrink: 0;
  font-size: 0.75rem;
  font-weight: 700;
}

.dimension-semantic-list__actions button {
  white-space: nowrap;
  border: 1px solid currentcolor;
  border-radius: 3px;
  padding: 2px 5px;
  font-size: 0.75rem;
}

.dimension-semantic-list__actions button:disabled {
  opacity: 0.65;
  cursor: default;
}

.dimension-semantic-list__empty {
  padding: 16px;
  text-align: center;
  opacity: 0.7;
}
</style>
