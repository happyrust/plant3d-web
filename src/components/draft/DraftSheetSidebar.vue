<script setup lang="ts">
import { computed, ref } from 'vue';

import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-vue-next';

import type { DraftSheetListItem } from '@/api/draftApi';

import { groupSheetsByOwner } from '@/components/draft/draftViewport';

const props = defineProps<{
  sheets: DraftSheetListItem[];
  total: number;
  loading: boolean;
  error: string | null;
  notice: string | null;
  selectedRefno: string | null;
  searchQuery: string;
  ownerFilter: string;
  ownerOptions: string[];
  collapsed: boolean;
}>();

const emit = defineEmits<{
  'update:searchQuery': [value: string];
  'update:ownerFilter': [value: string];
  'update:collapsed': [value: boolean];
  select: [refno: string];
  refresh: [];
}>();

const collapsedOwners = ref<Set<string>>(new Set());
const groupedSheets = computed(() => groupSheetsByOwner(props.sheets));
const hasActiveFilters = computed(
  () => props.searchQuery.trim().length > 0 || props.ownerFilter.trim().length > 0,
);

function onSearchInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  emit('update:searchQuery', input.value);
}

function clearSearch(): void {
  emit('update:searchQuery', '');
}

function clearAllFilters(): void {
  emit('update:searchQuery', '');
  emit('update:ownerFilter', '');
}

function onOwnerChange(event: Event): void {
  const select = event.target as HTMLSelectElement;
  emit('update:ownerFilter', select.value);
}

function toggleOwnerGroup(ownerName: string): void {
  const next = new Set(collapsedOwners.value);
  if (next.has(ownerName)) {
    next.delete(ownerName);
  } else {
    next.add(ownerName);
  }
  collapsedOwners.value = next;
}

function isOwnerCollapsed(ownerName: string): boolean {
  return collapsedOwners.value.has(ownerName);
}
</script>

<template>
  <aside class="draft-sidebar"
    :class="collapsed ? 'is-collapsed' : ''"
    data-testid="draft-sheet-sidebar">
    <div v-if="collapsed"
      class="draft-sidebar-rail">
      <button class="rail-btn"
        type="button"
        title="展开图纸列表"
        @click="emit('update:collapsed', false)">
        <ChevronRight class="w-4 h-4" />
      </button>
      <span class="rail-label">图纸 ({{ total }})</span>
    </div>

    <template v-else>
      <div class="sidebar-header">
        <div class="sidebar-title">
          <FileText class="w-3.5 h-3.5 text-brand shrink-0" />
          <span>图纸列表</span>
          <span class="count-pill tabular-nums">{{ sheets.length }}/{{ total }}</span>
        </div>
        <div class="sidebar-actions">
          <button class="icon-btn"
            type="button"
            title="刷新图纸索引"
            :disabled="loading"
            @click="emit('refresh')">
            <RefreshCw class="w-3.5 h-3.5"
              :class="loading ? 'animate-spin' : ''" />
          </button>
          <button class="icon-btn"
            type="button"
            title="折叠图纸列表"
            @click="emit('update:collapsed', true)">
            <ChevronLeft class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div class="sidebar-filters">
        <div class="search-box">
          <Search class="w-3.5 h-3.5 search-icon" />
          <input class="search-input"
            type="text"
            placeholder="搜索图名 / 标题 / refno..."
            :value="searchQuery"
            @input="onSearchInput" />
          <button v-if="searchQuery"
            class="search-clear-btn"
            type="button"
            title="清空搜索"
            @click="clearSearch">
            <X class="w-3 h-3" />
          </button>
        </div>
        <select class="owner-select"
          :value="ownerFilter"
          @change="onOwnerChange">
          <option value="">全部卷册 ({{ ownerOptions.length }})</option>
          <option v-for="owner in ownerOptions"
            :key="owner"
            :value="owner">
            {{ owner }}
          </option>
        </select>
      </div>

      <div v-if="error"
        class="state-banner is-error">
        {{ error }}
      </div>
      <div v-else-if="notice"
        class="state-banner is-warn">
        {{ notice }}
      </div>

      <div class="sidebar-list">
        <div v-if="loading && sheets.length === 0"
          class="empty-state">
          <Loader2 class="w-5 h-5 animate-spin text-brand" />
          <span>正在加载 PADD 图纸...</span>
        </div>

        <div v-else-if="groupedSheets.length === 0"
          class="empty-state">
          <span>没有匹配的二维图纸</span>
          <button v-if="hasActiveFilters"
            class="reset-filter-btn"
            type="button"
            @click="clearAllFilters">
            清空筛选
          </button>
        </div>

        <div v-for="group in groupedSheets"
          v-else
          :key="group.ownerName"
          class="sheet-group">
          <button class="group-header"
            type="button"
            @click="toggleOwnerGroup(group.ownerName)">
            <ChevronRight v-if="isOwnerCollapsed(group.ownerName)"
              class="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
            <ChevronDown v-else
              class="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
            <span class="truncate flex-1 text-left">{{ group.ownerName }}</span>
            <span class="group-count tabular-nums">{{ group.items.length }}</span>
          </button>

          <div v-if="!isOwnerCollapsed(group.ownerName)"
            class="group-items">
            <button v-for="sheet in group.items"
              :key="sheet.refno"
              type="button"
              class="sheet-item"
              :class="selectedRefno === sheet.refno ? 'is-active' : ''"
              :data-sheet-refno="sheet.refno"
              @click="emit('select', sheet.refno)">
              <div class="sheet-row-top">
                <span class="sheet-name truncate">{{ sheet.name }}</span>
                <span v-if="sheet.has_picture"
                  class="gw-badge"
                  title="包含 GW 矢量图元">
                  <ImageIcon class="w-2.5 h-2.5" />
                  GW
                </span>
              </div>
              <div class="sheet-row-sub">
                <span class="font-mono tabular-nums">{{ sheet.refno }}</span>
                <span class="tabular-nums">{{ Math.round(sheet.width_mm) }}×{{ Math.round(sheet.height_mm) }}</span>
              </div>
              <div v-if="sheet.title"
                class="sheet-row-title truncate">
                {{ sheet.title }}
              </div>
            </button>
          </div>
        </div>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.draft-sidebar {
  width: 248px;
  min-width: 210px;
  max-width: 300px;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: hsl(var(--background));
  border-right: 1px solid hsl(var(--border));
  color: hsl(var(--foreground));
  user-select: none;
  flex-shrink: 0;
}

.draft-sidebar.is-collapsed {
  width: 34px;
  min-width: 34px;
  background: hsl(var(--muted) / 0.35);
}

.draft-sidebar-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 8px 0;
  gap: 10px;
}

.rail-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: hsl(var(--muted-foreground));
  cursor: pointer;
  transition: color 0.15s, background-color 0.15s;
}

.rail-btn:hover {
  color: hsl(var(--foreground));
  background: hsl(var(--muted));
}

.rail-label {
  writing-mode: vertical-rl;
  font-size: 11px;
  color: hsl(var(--muted-foreground));
  letter-spacing: 0.08em;
}

.sidebar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-bottom: 1px solid hsl(var(--border));
}

.sidebar-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: hsl(var(--foreground));
}

.count-pill {
  padding: 1px 6px;
  border-radius: 999px;
  background: hsl(var(--muted));
  color: hsl(var(--muted-foreground));
  font-size: 10px;
  font-weight: 500;
  font-family: var(--font-mono, monospace);
}

.sidebar-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: hsl(var(--muted-foreground));
  cursor: pointer;
  transition: color 0.15s, background-color 0.15s;
}

.icon-btn:hover:not(:disabled) {
  color: hsl(var(--foreground));
  background: hsl(var(--muted));
}

.icon-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.sidebar-filters {
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-bottom: 1px solid hsl(var(--border));
  background: hsl(var(--muted) / 0.25);
}

.search-box {
  position: relative;
  display: flex;
  align-items: center;
}

.search-icon {
  position: absolute;
  left: 8px;
  color: hsl(var(--muted-foreground));
  pointer-events: none;
}

.search-input,
.owner-select {
  width: 100%;
  height: 28px;
  font-size: 12px;
  font-family: inherit;
  color: hsl(var(--foreground));
  background: hsl(var(--background));
  border: 1px solid hsl(var(--input));
  border-radius: 6px;
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.search-input {
  padding: 0 26px;
}

.search-input::placeholder {
  color: hsl(var(--muted-foreground));
}

.search-clear-btn {
  position: absolute;
  right: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: hsl(var(--muted-foreground));
  cursor: pointer;
}

.search-clear-btn:hover {
  background: hsl(var(--muted));
  color: hsl(var(--foreground));
}

.owner-select {
  padding: 0 8px;
  cursor: pointer;
}

.search-input:focus,
.owner-select:focus {
  border-color: hsl(var(--brand));
  box-shadow: 0 0 0 2px hsl(var(--brand) / 0.14);
}

.state-banner {
  margin: 8px 10px 0;
  padding: 7px 9px;
  border-radius: 6px;
  font-size: 11px;
  line-height: 1.4;
}

.state-banner.is-error {
  background: hsl(var(--danger-subtle));
  border: 1px solid hsl(var(--danger) / 0.35);
  color: hsl(var(--danger));
}

.state-banner.is-warn {
  background: hsl(var(--warning-subtle));
  border: 1px solid hsl(var(--warning) / 0.35);
  color: hsl(var(--warning));
}

.sidebar-list {
  flex: 1;
  overflow-y: auto;
  padding: 6px;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 28px 12px;
  font-size: 12px;
  color: hsl(var(--muted-foreground));
  text-align: center;
}

.reset-filter-btn {
  padding: 4px 10px;
  border-radius: 5px;
  border: 1px solid hsl(var(--border));
  background: hsl(var(--background));
  color: hsl(var(--foreground));
  font-size: 11px;
  cursor: pointer;
}

.reset-filter-btn:hover {
  background: hsl(var(--muted));
}

.sheet-group {
  margin-bottom: 8px;
}

.group-header {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 6px;
  border: 0;
  border-radius: 5px;
  background: hsl(var(--muted) / 0.55);
  font-size: 11px;
  font-weight: 600;
  color: hsl(var(--foreground));
  cursor: pointer;
  transition: background-color 0.12s;
}

.group-header:hover {
  background: hsl(var(--muted));
}

.group-count {
  padding: 0 5px;
  border-radius: 999px;
  background: hsl(var(--background));
  color: hsl(var(--muted-foreground));
  font-size: 10px;
  font-weight: 500;
  font-family: var(--font-mono, monospace);
}

.group-items {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-top: 4px;
}

.sheet-item {
  width: 100%;
  text-align: left;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  display: flex;
  flex-direction: column;
  gap: 2px;
  cursor: pointer;
  transition: background-color 0.12s, border-color 0.12s;
}

.sheet-item:hover {
  background: hsl(var(--muted) / 0.65);
}

.sheet-item.is-active {
  background: hsl(var(--brand-subtle));
  border-color: hsl(var(--brand) / 0.45);
}

.sheet-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.sheet-name {
  font-size: 12px;
  font-weight: 500;
  color: hsl(var(--foreground));
}

.sheet-item.is-active .sheet-name {
  color: hsl(var(--brand));
  font-weight: 600;
}

.gw-badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 4px;
  border-radius: 4px;
  font-size: 9px;
  font-weight: 600;
  color: hsl(var(--success));
  background: hsl(var(--success-subtle));
  flex-shrink: 0;
}

.sheet-row-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  color: hsl(var(--muted-foreground));
}

.sheet-row-title {
  font-size: 11px;
  color: hsl(var(--muted-foreground));
}
</style>
