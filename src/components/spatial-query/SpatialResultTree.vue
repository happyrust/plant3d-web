<template>
  <div class="spatial-tree space-y-1 text-xs" data-testid="spatial-tree">
    <div v-if="!rooms.length" role="status" class="px-2 py-4 text-center leading-5 text-muted-foreground">
      <template v-if="tree.truncated_candidates">候选已达上限，未找到匹配项。请缩小半径再查询。</template>
      <template v-else-if="tree.room_intersections === 'complete'">没有相交房间或命中构件。可增大半径或调整筛选条件。</template>
      <template v-else-if="tree.room_intersections">本次未查到构件或可确认相交的房间。请检查房间模型或调整查询范围。</template>
      <template v-else>未找到构件。请增大半径或减少筛选条件。</template>
    </div>
    <div v-if="rooms.length > 1" class="sticky top-0 z-10 bg-background px-1 py-1">
      <label v-if="mixedRooms" class="flex min-h-8 cursor-pointer items-center gap-2">
        <input v-model="onlyIntersections" type="checkbox" class="h-4 w-4 accent-brand" data-testid="spatial-tree-intersection-filter" />
        仅看相交且未命中构件的房间（{{ intersectionRooms.length }}）
      </label>
      <div class="flex items-center gap-2">
        <label class="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-input px-2 focus-within:border-brand">
          <Search class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <input v-model="roomQuery" type="search" placeholder="查找房间" aria-label="查找房间"
            data-testid="spatial-tree-search" class="h-7 min-w-0 flex-1 bg-transparent" @keydown.esc.stop="roomQuery = ''" />
        </label>
        <button v-if="expandableRooms.length" type="button" class="min-h-8 shrink-0 px-1 text-brand hover:underline" data-testid="spatial-tree-fold" @click="toggleRooms">
          {{ anyRoomOpen ? '收起房间' : '展开房间' }}
        </button>
        <span v-if="expandableRooms.length" class="shrink-0 pr-1 text-muted-foreground" title="跨房构件分房计数，直管按段计数">{{ tree.total_tube_count && !tree.total_count ? '直管段数' : '构件数' }}</span>
      </div>
    </div>
    <p v-if="rooms.length && !visibleRooms.length" class="px-2 py-3 text-center text-muted-foreground" role="status">
      {{ mixedRooms && onlyIntersections ? '仅相交的房间中没有匹配项。' : '未找到房间。' }}<button type="button" class="text-brand hover:underline" @click="roomQuery = ''">清除查找</button>
    </p>

    <div v-for="room in visibleRooms" :key="room.refno" data-testid="spatial-tree-room" :data-room-refno="room.refno">
      <button v-if="isIntersectionOnly(room)" type="button" data-testid="spatial-tree-intersection"
        class="intersection-room" :aria-current="selectedRoomRefno === room.refno ? 'true' : undefined"
        :disabled="busy" :title="roomTitle(room) + ' · 选中房间查看属性'"
        :aria-label="`选中房间 ${room.room_num || room.refno}，仅范围相交，查看属性`"
        @click="emit('selectRoom', room.refno)">
        <DoorOpen class="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
        <span class="min-w-0 flex-1">
          <span class="block truncate font-medium">{{ room.room_num || room.refno }}</span>
          <span class="block truncate text-xs text-muted-foreground">{{ room.name && room.name !== room.room_num ? room.name : room.refno }}</span>
        </span>
        <span class="shrink-0 text-xs text-muted-foreground">仅范围相交</span>
      </button>
      <SpatialResultTreeRow v-else :target="{ kind: 'room', node: room }" :open="roomOpen(room)" :busy="busy"
        v-on="actions" @toggle="toggled.set(roomId(room), !roomOpen(room))">
        <DoorOpen v-if="room.refno !== UNASSIGNED_ROOM" class="h-4 w-4 shrink-0 text-brand" />
        <Folder v-else class="h-4 w-4 shrink-0 text-muted-foreground" />
        <span class="min-w-0 max-w-[60%] truncate" :title="roomTitle(room)">{{ room.room_num || room.refno }}</span>
        <span v-if="room.name && room.name !== room.room_num" class="truncate text-xs font-normal text-muted-foreground" :title="room.name">{{ room.name }}</span>
      </SpatialResultTreeRow>

      <div v-if="!isIntersectionOnly(room) && roomOpen(room)" class="tree-branch">
        <div v-for="spec in room.specs" :key="spec.spec_value" data-testid="spatial-tree-spec" :data-spec-value="spec.spec_value">
          <SpatialResultTreeRow :target="{ kind: 'spec', node: spec }" :open="isOpen(specId(room, spec), true)"
            :busy="busy" v-on="actions" @toggle="toggle(specId(room, spec), true)">
            <span class="h-2 w-2 shrink-0 rounded-full" :style="{ backgroundColor: getSpecBadgeStyle(spec.spec_value).fg }" />
            <span class="truncate font-medium" :title="specTitle(spec)">{{ getSpecValueName(spec.spec_value) }}</span>
          </SpatialResultTreeRow>
          <div v-if="isOpen(specId(room, spec), true)" class="tree-branch">
            <div v-for="group in spec.unit_types" :key="group.noun" data-testid="spatial-tree-unit-type" :data-noun="group.noun">
              <SpatialResultTreeRow :target="{ kind: 'unitType', node: group }" :busy="busy"
                :open="isOpen(unitTypeId(room, spec, group), expandType(group))" v-on="actions"
                @toggle="toggle(unitTypeId(room, spec, group), expandType(group))">
                <span class="flex min-w-0 items-center gap-2" :title="`${group.noun} · ${group.units.length} 个单元 · ${countPhrase(group.count, group.tube_count)}`">
                  <span class="truncate font-medium">{{ nounLabel(group.noun) }}</span>
                  <span class="shrink-0 text-muted-foreground">{{ group.units.length }} 个单元</span>
                </span>
              </SpatialResultTreeRow>
              <div v-if="isOpen(unitTypeId(room, spec, group), expandType(group))" class="tree-branch">
                <div v-for="unit in group.units" :key="unit.refno" data-testid="spatial-tree-unit" :data-refno="unit.refno">
                  <SpatialResultTreeRow :target="{ kind: 'unit', node: unit }" :busy="busy"
                    :open="isOpen(unitId(room, spec, unit), false)" v-on="actions"
                    @toggle="toggleLeaves(unitId(room, spec, unit), unit.elements, { unit: unit.refno }, room, spec)">
                    <span class="unit-label flex min-w-0 flex-1 items-center gap-1.5"
                      :class="{ 'unit-expanded': isOpen(unitId(room, spec, unit), false) }" :title="unitTitle(unit)">
                      <span :class="isOpen(unitId(room, spec, unit), false) ? 'unit-name-open' : 'truncate'"
                        class="min-w-0 flex-1">{{ unit.name || unit.refno }}</span>
                      <span v-if="isOpen(unitId(room, spec, unit), false) && unit.name && unit.name !== unit.refno"
                        class="select-text break-all font-mono text-muted-foreground" data-testid="spatial-tree-unit-refno">{{ unit.refno }}</span>
                      <span class="shrink-0 text-muted-foreground">{{ formatDistance(unit.min_distance) }}</span>
                      <span v-if="unit.count && unit.tube_count" class="shrink-0 text-muted-foreground"
                        data-testid="spatial-tree-tube-count">{{ unit.tube_count }} 段直管</span>
                    </span>
                  </SpatialResultTreeRow>
                  <template v-if="isOpen(unitId(room, spec, unit), false)">
                    <SpatialResultTreeLeaves v-if="!unit.elements || unit.elements.length" :leaves="unit.elements" :items-by-refno="itemsByRefno"
                      :active-refno="activeRefno" :source-refno="sourceRefno" :error="leafErrors?.get(treeLeafKey({ unit: unit.refno }))"
                      v-on="leafActions"
                      @retry="requestLeaves({ unit: unit.refno }, room, spec)" />
                    <SpatialResultTreeTubes v-if="unit.tubes?.length" :unit="unit" :tubes="unit.tubes"
                      :segment-hidden="tubeSegmentHidden" :segment-loaded="tubeSegmentLoaded"
                      @focus-tube="onFocusTube" @toggle-tube-visible="onToggleTubeVisible" />
                  </template>
                </div>
              </div>
            </div>
            <div v-if="spec.others.count > 0" data-testid="spatial-tree-others">
              <SpatialResultTreeRow :target="{ kind: 'others', node: spec.others }" :busy="busy"
                :open="isOpen(othersId(room, spec), false)" v-on="actions" @toggle="toggle(othersId(room, spec), false)">
                <span class="truncate" :title="`未归入交付单元，按构件类型分组 · ${spec.others.count} 个`">其他构件</span>
              </SpatialResultTreeRow>
              <div v-if="isOpen(othersId(room, spec), false)" class="tree-branch">
                <div v-for="group in spec.others.by_noun" :key="group.noun" data-testid="spatial-tree-other-noun" :data-noun="group.noun">
                  <SpatialResultTreeRow :target="{ kind: 'otherNoun', node: group }" :busy="busy"
                    :open="isOpen(otherNounId(room, spec, group), false)" v-on="actions"
                    @toggle="toggleLeaves(otherNounId(room, spec, group), group.elements, { otherNoun: group.noun }, room, spec)">
                    <span class="flex min-w-0 flex-1 items-center gap-2" :title="`${group.noun} · 不属任何最小交付单元 · 最近 ${formatDistance(group.min_distance)} · ${group.count} 个`">
                      <span class="min-w-0 flex-1 truncate">{{ nounLabel(group.noun) }}</span>
                      <span class="shrink-0 text-muted-foreground">{{ formatDistance(group.min_distance) }}</span>
                    </span>
                  </SpatialResultTreeRow>
                  <SpatialResultTreeLeaves v-if="isOpen(otherNounId(room, spec, group), false)"
                    :leaves="group.elements" :items-by-refno="itemsByRefno" :active-refno="activeRefno"
                    :source-refno="sourceRefno" :error="leafErrors?.get(treeLeafKey({ otherNoun: group.noun }))" v-on="leafActions"
                    @retry="requestLeaves({ otherNoun: group.noun }, room, spec)" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';

import { DoorOpen, Folder, Search } from 'lucide-vue-next';

import SpatialResultTreeLeaves from './SpatialResultTreeLeaves.vue';
import SpatialResultTreeRow from './SpatialResultTreeRow.vue';
import SpatialResultTreeTubes from './SpatialResultTreeTubes.vue';

import type {
  SpatialTreeLeafNode,
  SpatialTreeLeafSelector,
  SpatialTreeOtherNounNode,
  SpatialTreeResult,
  SpatialTreeRoomNode,
  SpatialTreeSpecNode,
  SpatialTreeTubeNode,
  SpatialTreeUnitNode,
  SpatialTreeUnitTypeNode,
} from '@/api/genModelSpatialApi';
import type { SpatialQueryResultItem, SpatialTreeExpansion } from '@/types/spatialQuery';

import {
  countPhrase, formatTreeDistance as formatDistance, hasRoomResult, isIntersectionOnly,
  roomSearchMatches, treeLeafKey, UNASSIGNED_ROOM,
} from '@/composables/spatialTree';
import { getSpecBadgeStyle, getSpecValueName } from '@/types/spec';
import { nounLabel } from '@/utils/propertyDisplay';

const props = defineProps<{
  tree: SpatialTreeResult;
  resumeExpansion?: SpatialTreeExpansion;
  items: SpatialQueryResultItem[];
  activeRefno: string | null;
  selectedRoomRefno?: string | null;
  busy?: boolean;
  sourceRefno?: string;
  leafErrors?: ReadonlyMap<string, string>;
  tubeSegmentHidden?: (key: string) => boolean;
  tubeSegmentLoaded?: (key: string) => boolean;
}>();

const emit = defineEmits<{
  selectRoom: [refno: string];
  focus: [item: SpatialQueryResultItem];
  toggleVisible: [item: SpatialQueryResultItem];
  annotate: [item: SpatialQueryResultItem];
  load: [refnos: string[], label: string];
  showOnly: [refnos: string[]];
  isolate: [refnos: string[]];
  expand: [selector: SpatialTreeLeafSelector, path: Omit<SpatialTreeExpansion, 'selector'>];
  focusTube: [unit: SpatialTreeUnitNode, tube: SpatialTreeTubeNode];
  toggleTubeVisible: [unit: SpatialTreeUnitNode, tube: SpatialTreeTubeNode];
}>();

const actions = {
  load: (refnos: string[], label: string) => emit('load', refnos, label),
  showOnly: (refnos: string[]) => emit('showOnly', refnos),
  isolate: (refnos: string[]) => emit('isolate', refnos),
};
const leafActions = {
  focus: (item: SpatialQueryResultItem) => emit('focus', item),
  toggleVisible: (item: SpatialQueryResultItem) => emit('toggleVisible', item),
  annotate: (item: SpatialQueryResultItem) => emit('annotate', item),
};
const itemsByRefno = computed(() => new Map(props.items.map((item) => [item.refno, item])));
const roomQuery = ref('');
const rooms = computed(() => props.tree.rooms
  .filter(hasRoomResult)
  .sort((a, b) => Number(a.refno === UNASSIGNED_ROOM) - Number(b.refno === UNASSIGNED_ROOM) || b.count - a.count || (b.tube_count ?? 0) - (a.tube_count ?? 0)));
const onlyIntersections = ref(false);
const intersectionRooms = computed(() => rooms.value.filter(isIntersectionOnly));
const mixedRooms = computed(() => intersectionRooms.value.length > 0 && intersectionRooms.value.length < rooms.value.length);
const visibleRooms = computed(() => {
  const list = onlyIntersections.value && mixedRooms.value ? intersectionRooms.value : rooms.value;
  return roomQuery.value ? list.filter(room => roomSearchMatches(roomQuery.value, room.room_num, room.name, room.refno)) : list;
});

// 大结果先展开命中最多的一间。只在用户展开类型时创建长单元列表。
const toggled = reactive(new Map<string, boolean>());
const requested = new Set<string>();
const roomId = (room: SpatialTreeRoomNode) => `room:${room.refno}`;
const specId = (room: SpatialTreeRoomNode, spec: SpatialTreeSpecNode) => `spec:${room.refno}:${spec.spec_value}`;
const unitTypeId = (room: SpatialTreeRoomNode, spec: SpatialTreeSpecNode, group: SpatialTreeUnitTypeNode) =>
  `ut:${room.refno}:${spec.spec_value}:${group.noun}`;
const unitId = (room: SpatialTreeRoomNode, spec: SpatialTreeSpecNode, unit: SpatialTreeUnitNode) =>
  `unit:${room.refno}:${spec.spec_value}:${unit.refno}`;
const othersId = (room: SpatialTreeRoomNode, spec: SpatialTreeSpecNode) => `others:${room.refno}:${spec.spec_value}`;
const otherNounId = (room: SpatialTreeRoomNode, spec: SpatialTreeSpecNode, group: SpatialTreeOtherNounNode) =>
  `on:${room.refno}:${spec.spec_value}:${group.noun}`;

// 自动重查的明细已由 store 取回。只打开原路径，避免同一单元在所有房间中一起展开。
function restoreExpansion({ selector, roomRefno, specValue }: SpatialTreeExpansion) {
  for (const room of rooms.value) {
    if (roomRefno && room.refno !== roomRefno) continue;
    for (const spec of room.specs) {
      if (specValue !== undefined && spec.spec_value !== specValue) continue;
      if ('unit' in selector) {
        const type = spec.unit_types.find(group => group.units.some(unit => unit.refno === selector.unit));
        const unit = type?.units.find(unit => unit.refno === selector.unit);
        if (!type || !unit) continue;
        toggled.set(unitTypeId(room, spec, type), true);
        toggled.set(unitId(room, spec, unit), true);
      } else {
        const group = spec.others.by_noun.find(group => group.noun === selector.otherNoun);
        if (!group) continue;
        toggled.set(othersId(room, spec), true);
        toggled.set(otherNounId(room, spec, group), true);
      }
      toggled.set(roomId(room), true);
      toggled.set(specId(room, spec), true);
      return;
    }
  }
}
if (props.resumeExpansion) restoreExpansion(props.resumeExpansion);

const expandableRooms = computed(() => visibleRooms.value.filter(room => !isIntersectionOnly(room)));
// 查找或切换筛选后，操作栏只在仍有构件分组可见时提供批量动作。
const visibleIntersectionCount = computed(() => intersectionRooms.value.length && !expandableRooms.value.length
  ? visibleRooms.value.length : null);
defineExpose({ visibleIntersectionCount });
function roomOpen(room: SpatialTreeRoomNode) {
  return isOpen(roomId(room), expandableRooms.value.length <= 3 || room === expandableRooms.value[0]);
}
const anyRoomOpen = computed(() => expandableRooms.value.some(roomOpen));
function toggleRooms() {
  const open = !anyRoomOpen.value;
  for (const room of expandableRooms.value) toggled.set(roomId(room), open);
}

function expandType(group: SpatialTreeUnitTypeNode) {
  return group.units.length <= 12;
}

function isOpen(id: string, defaultOpen: boolean): boolean {
  return toggled.get(id) ?? defaultOpen;
}

function toggle(id: string, defaultOpen: boolean): void {
  toggled.set(id, !isOpen(id, defaultOpen));
}

function requestLeaves(selector: SpatialTreeLeafSelector, room: SpatialTreeRoomNode, spec: SpatialTreeSpecNode) {
  emit('expand', selector, { roomRefno: room.refno, specValue: spec.spec_value });
}

function toggleLeaves(id: string, leaves: SpatialTreeLeafNode[] | undefined, selector: SpatialTreeLeafSelector,
  room: SpatialTreeRoomNode, spec: SpatialTreeSpecNode) {
  const opening = !isOpen(id, false);
  toggle(id, false);
  const key = treeLeafKey(selector);
  if (opening && !leaves && (!requested.has(key) || props.leafErrors?.has(key))) {
    requested.add(key);
    requestLeaves(selector, room, spec);
  }
}

function specTitle(spec: SpatialTreeSpecNode): string {
  const base = `${getSpecValueName(spec.spec_value)} · 专业 ${spec.spec_value}`;
  return typeof spec.tube_count === 'number' ? `${base} · ${countPhrase(spec.count, spec.tube_count)}` : base;
}

function roomTitle(room: SpatialTreeRoomNode) {
  if (room.refno === UNASSIGNED_ROOM) return `未归属房间 · ${countPhrase(room.count, room.tube_count)}`;
  return [room.room_num, room.name, room.refno, countPhrase(room.count, room.tube_count)].filter(Boolean).join(' · ');
}

function unitTitle(unit: SpatialTreeUnitNode) {
  return [unit.name, `${unit.noun} ${unit.refno}`, `最近 ${formatDistance(unit.min_distance)}`, countPhrase(unit.count, unit.tube_count)].filter(Boolean).join(' · ');
}

function onFocusTube(unit: SpatialTreeUnitNode, tube: SpatialTreeTubeNode) {
  emit('focusTube', unit, tube);
}

function onToggleTubeVisible(unit: SpatialTreeUnitNode, tube: SpatialTreeTubeNode) {
  emit('toggleTubeVisible', unit, tube);
}
</script>

<style scoped>
.intersection-room { @apply flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md py-1 pl-6 pr-2 text-left hover:bg-muted; }
.intersection-room[aria-current="true"] { @apply bg-brand-subtle; box-shadow: inset 2px 0 var(--workbench-blue); }
.unit-expanded { flex-wrap: wrap; gap: 2px 8px; padding-block-end: 5px; }
.unit-expanded .unit-name-open { flex-basis: 100%; }
.unit-name-open { overflow-wrap: anywhere; padding-block-start: 5px; line-height: 1.5; font-weight: 500; }
.tree-branch { margin-inline-start: 12px; padding-inline-start: 3px; border-inline-start: 1px solid hsl(var(--border)); }
@container (max-width: 336px) {
  .tree-branch { margin-inline-start: 6px; padding-inline-start: 1px; }
  .unit-label:not(.unit-expanded) [data-testid="spatial-tree-tube-count"] { display: none; }
}
</style>
