<script setup lang="ts">
import { computed, ref } from 'vue';

import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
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
}>();

const emit = defineEmits<{
  'update:searchQuery': [value: string];
  'update:ownerFilter': [value: string];
  select: [refno: string];
  refresh: [];
}>();

const collapsed = ref(false);
const groupedSheets = computed(() => groupSheetsByOwner(props.sheets));

function onSearchInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  emit('update:searchQuery', input.value);
}

function onOwnerChange(event: Event): void {
  const select = event.target as HTMLSelectElement;
  emit('update:ownerFilter', select.value);
}
</script>

<template>
  <aside class="draft-sidebar"
    :class="collapsed ? 'collapsed' : ''">
    <div v-if="collapsed"
      class="draft-sidebar-rail">
      <button class="rail-btn"
        type="button"
        title="展开图纸列表"
        @click="collapsed = false">
        <ChevronRight class="w-4 h-4" />
      </button>
      <span class="rail-label">图纸 ({{ total }})</span>
    </div>

    <template v-else>
      <div class="sidebar-header">
        <div class="sidebar-title">
          <FileText class="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span>图纸列表</span>
          <span class="count-pill">{{ sheets.length }}/{{ total }}</span>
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
            title="折叠列表"
            @click="collapsed = true">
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
          <Loader2 class="w-5 h-5 animate-spin text-sky-400" />
          <span>正在加载 PADD 图纸...</span>
        </div>

        <div v-else-if="groupedSheets.length === 0"
          class="empty-state">
          <span>没有匹配的二维图纸</span>
        </div>

        <div v-for="group in groupedSheets"
          v-else
          :key="group.ownerName"
          class="sheet-group">
          <div class="group-header">
            <span class="truncate">{{ group.ownerName }}</span>
            <span class="group-count">{{ group.items.length }}</span>
          </div>
          <button v-for="sheet in group.items"
            :key="sheet.refno"
            type="button"
            class="sheet-item"
            :class="selectedRefno === sheet.refno ? 'active' : ''"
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
              <span class="font-mono">{{ sheet.refno }}</span>
              <span>{{ Math.round(sheet.width_mm) }}×{{ Math.round(sheet.height_mm) }}</span>
            </div>
            <div v-if="sheet.title"
              class="sheet-row-title truncate">
              {{ sheet.title }}
            </div>
          </button>
        </div>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.draft-sidebar {
  width: 264px;
  min-width: 220px;
  max-width: 320px;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: #141820;
  border-right: 1px solid rgba(148, 163, 184, 0.16);
  color: #e2e8f0;
  user-select: none;
  flex-shrink: 0;
}

.draft-sidebar.collapsed {
  width: 32px;
  min-width: 32px;
}

.draft-sidebar-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 8px 0;
  gap: 12px;
}

.rail-btn {
  padding: 4px;
  border-radius: 4px;
  color: #94a3b8;
}

.rail-btn:hover {
  color: #f8fafc;
  background: rgba(148, 163, 184, 0.15);
}

.rail-label {
  writing-mode: vertical-rl;
  font-size: 11px;
  color: #94a3b8;
  letter-spacing: 0.08em;
}

.sidebar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.12);
}

.sidebar-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
}

.count-pill {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.14);
  color: #7dd3fc;
  font-size: 10px;
  font-family: var(--font-mono, monospace);
}

.sidebar-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.icon-btn {
  padding: 4px;
  border-radius: 4px;
  color: #94a3b8;
  transition: color 0.15s, background-color 0.15s;
}

.icon-btn:hover:not(:disabled) {
  color: #f8fafc;
  background: rgba(148, 163, 184, 0.16);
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
  border-bottom: 1px solid rgba(148, 163, 184, 0.12);
}

.search-box {
  position: relative;
  display: flex;
  align-items: center;
}

.search-icon {
  position: absolute;
  left: 8px;
  color: #64748b;
  pointer-events: none;
}

.search-input,
.owner-select {
  width: 100%;
  height: 28px;
  font-size: 12px;
  color: #e2e8f0;
  background: #0f131a;
  border: 1px solid rgba(148, 163, 184, 0.22);
  border-radius: 5px;
  outline: none;
}

.search-input {
  padding: 0 8px 0 26px;
}

.owner-select {
  padding: 0 8px;
}

.search-input:focus,
.owner-select:focus {
  border-color: #38bdf8;
}

.state-banner {
  margin: 8px 10px 0;
  padding: 7px 9px;
  border-radius: 5px;
  font-size: 11px;
  line-height: 1.4;
}

.state-banner.is-error {
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.35);
  color: #fca5a5;
}

.state-banner.is-warn {
  background: rgba(245, 158, 11, 0.14);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: #fcd34d;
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
  color: #94a3b8;
  text-align: center;
}

.sheet-group {
  margin-bottom: 10px;
}

.group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 6px;
  font-size: 10px;
  font-weight: 600;
  color: #64748b;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.group-count {
  font-family: var(--font-mono, monospace);
}

.sheet-item {
  width: 100%;
  text-align: left;
  padding: 6px 8px;
  border-radius: 5px;
  border: 1px solid transparent;
  display: flex;
  flex-direction: column;
  gap: 2px;
  transition: background-color 0.12s, border-color 0.12s;
}

.sheet-item:hover {
  background: rgba(148, 163, 184, 0.1);
}

.sheet-item.active {
  background: rgba(56, 189, 248, 0.15);
  border-color: rgba(56, 189, 248, 0.45);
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
  color: #f1f5f9;
}

.gw-badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 4px;
  border-radius: 3px;
  font-size: 9px;
  font-weight: 600;
  color: #6ee7b7;
  background: rgba(16, 185, 129, 0.15);
  flex-shrink: 0;
}

.sheet-row-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  color: #94a3b8;
}

.sheet-row-title {
  font-size: 11px;
  color: #cbd5e1;
}
</style>
