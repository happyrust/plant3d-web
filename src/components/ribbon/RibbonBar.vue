<script setup lang="ts">
import { computed, ref } from 'vue';

import { useUserStore } from '@/composables/useUserStore';
import { emitCommand } from '@/ribbon/commandBus';
import { RIBBON_TABS } from '@/ribbon/ribbonConfig';
import { ribbonIcons, type RibbonIconName } from '@/ribbon/ribbonIcons';
import { filterRibbonItemsForUser, filterRibbonTabsForUser } from '@/ribbon/ribbonItemVisibility';
import { useToastSnackbar } from '@/ribbon/toastQueue';

const activeTabId = ref(RIBBON_TABS[0]?.id ?? '');
const collapsed = ref(false);

const userStore = useUserStore();

const visibleTabs = computed(() => filterRibbonTabsForUser(RIBBON_TABS, userStore.currentUser.value?.role));

const activeTab = computed(() => {
  return visibleTabs.value.find((t) => t.id === activeTabId.value) ?? visibleTabs.value[0];
});

const activeTabVisibleGroups = computed(() => {
  const tab = activeTab.value;
  if (!tab) return [];
  const userRole = userStore.currentUser.value?.role;
  return tab.groups.map((group) => {
    const items = filterRibbonItemsForUser(group.items, userRole);
    const single = items.length === 1 && items[0]?.kind === 'button' && items[0].label === group.label;
    return { ...group, items, single };
  }).filter((group) => group.items.length > 0);
});

function toggleCollapse() {
  collapsed.value = !collapsed.value;
}

defineExpose({ collapsed });

const {
  snackbarOpen,
  snackbarText,
  snackbarColor,
  snackbarTimeout,
  onSnackbarModelUpdate,
} = useToastSnackbar();

function onClickCommand(commandId: string) {
  console.log('[RibbonBar] onClickCommand:', commandId);
  emitCommand(commandId);
}

function resolveIcon(name?: string) {
  if (!name) return null;
  return ribbonIcons[name as RibbonIconName] ?? null;
}

/** 按钮当前态（如「显示主题」指示当前主题）；谓词在渲染期求值，读响应式 ref 可联动 */
function isItemActive(item: { active?: () => boolean }): boolean {
  return item.active?.() === true;
}
function onTabClick(tabId: string) {
  if (activeTabId.value === tabId) {
    // 点击当前选中的标签，切换折叠状态
    collapsed.value = !collapsed.value;
  } else {
    // 切换到新标签，并展开
    activeTabId.value = tabId;
    collapsed.value = false;
  }
}
</script>

<template>
  <div class="ribbon-root">
    <!-- Tab Header -->
    <div class="ribbon-tab-header">
      <slot name="header-left" />
      <select class="ribbon-tab-select" aria-label="功能区选项卡"
        :value="activeTab?.id" @change="onTabClick(($event.target as HTMLSelectElement).value)">
        <option v-for="tab in visibleTabs" :key="tab.id" :value="tab.id">{{ tab.label }}</option>
      </select>
      <div class="ribbon-tabs">
        <button v-for="tab in visibleTabs"
          :key="tab.id"
          type="button"
          class="ribbon-tab-btn"
          :class="{ 'ribbon-tab-btn--active': tab.id === activeTab?.id }"
          :data-ribbon-tab="tab.id"
          @click="onTabClick(tab.id)">
          {{ tab.label }}
        </button>
      </div>
      <!-- Spacer to push right-side items to the right -->
      <div class="ribbon-tab-spacer" />
      <!-- Collapse/Expand Button -->
      <button type="button" class="ribbon-collapse-btn" :aria-expanded="!collapsed" :title="collapsed ? '展开' : '折叠'" @click="toggleCollapse">
        <component :is="collapsed ? ribbonIcons.chevron_down : ribbonIcons.chevron_up" class="ribbon-collapse-icon" />
      </button>
      <!-- Slot for extra right-side content (toggle buttons, avatar, etc.) -->
      <slot name="header-right" />
    </div>

    <!-- Tab Content Panel -->
    <div v-show="!collapsed" :key="activeTab?.id" class="ribbon-content-panel">
      <div v-for="group in activeTabVisibleGroups"
        :key="group.id"
        class="ribbon-group"
        :class="{ 'ribbon-group--single': group.single }">
        <!-- Group Content -->
        <div class="ribbon-group__content">
          <template v-for="item in group.items" :key="item.id">
            <!-- Large Button -->
            <button v-if="item.kind === 'button'"
              type="button"
              class="ribbon-btn ribbon-btn--large"
              :class="{ 'ribbon-btn--current': isItemActive(item) }"
              :disabled="item.disabled"
              :data-command="item.commandId"
              @click="onClickCommand(item.commandId)">
              <component :is="resolveIcon(item.icon)" v-if="item.icon" class="ribbon-btn__icon--large" />
              <span class="ribbon-btn__text--large">{{ item.label }}</span>
            </button>

            <!-- Stack (small buttons) -->
            <div v-else-if="item.kind === 'stack'" class="ribbon-stack">
              <button v-for="sub in item.items"
                :key="sub.id"
                type="button"
                class="ribbon-btn ribbon-btn--small"
                :class="{ 'ribbon-btn--current': isItemActive(sub) }"
                :disabled="sub.disabled"
                :data-command="sub.commandId"
                @click="onClickCommand(sub.commandId)">
                <component :is="resolveIcon(sub.icon)" v-if="sub.icon" class="ribbon-btn__icon--small" />
                <span class="ribbon-btn__text--small">{{ sub.label }}</span>
              </button>
            </div>

            <!-- Separator -->
            <div v-else-if="item.kind === 'separator'" class="ribbon-separator" />
          </template>
        </div>
        <!-- Group Label -->
        <div v-if="!group.single" class="ribbon-group__label">{{ group.label }}</div>
      </div>
    </div>

    <v-snackbar :model-value="snackbarOpen" :timeout="snackbarTimeout" :color="snackbarColor" multi-line @update:model-value="onSnackbarModelUpdate">
      {{ snackbarText }}
    </v-snackbar>
  </div>
</template>

<style scoped>
.ribbon-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  background-color: hsl(var(--background));
  border-bottom: 1px solid var(--workbench-line);
}

/* Tab Header */
.ribbon-tab-header {
  display: flex;
  flex-direction: row;
  align-items: center;
  height: 39px;
  flex: none;
  padding: 0 8px 0 12px;
  gap: 4px;
}

.ribbon-tabs {
  display: flex;
  overflow-x: auto;
  scrollbar-width: thin;
  white-space: nowrap;
}

.ribbon-tab-btn {
  position: relative;
  padding: 7px 10px;
  font-size: 13px;
  color: var(--workbench-ink);
  background: transparent;
  border: none;
  cursor: pointer;
  border-radius: 4px 4px 0 0;
}

.ribbon-tab-btn:hover {
  background-color: var(--workbench-hover);
}

.ribbon-tab-btn--active {
  font-weight: 600;
}

.ribbon-tab-btn--active::after {
  content: "";
  position: absolute;
  bottom: 0;
  left: 8px;
  right: 8px;
  height: 2px;
  background-color: var(--workbench-blue);
}

/* Spacer to push collapse button to the right */
.ribbon-tab-spacer {
  flex: 1;
}

/* Collapse/Expand Button */
.ribbon-collapse-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px 8px;
  margin-right: 4px;
  background: transparent;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  color: var(--workbench-muted);
}

.ribbon-collapse-btn:hover {
  background-color: var(--workbench-hover);
  color: var(--workbench-ink);
}

.ribbon-collapse-icon {
  width: 16px;
  height: 16px;
}

/* Content Panel */
.ribbon-content-panel {
  height: 88px;
  display: flex;
  flex-direction: row;
  overflow-x: auto;
  background-color: hsl(var(--background));
  border-top: 1px solid var(--workbench-line);
}

.ribbon-content-panel::-webkit-scrollbar {
  height: 6px;
}

.ribbon-content-panel::-webkit-scrollbar-thumb {
  background: var(--workbench-muted);
  border-radius: 5px;
}

/* Group */
.ribbon-group {
  position: relative;
  display: grid;
  grid-template-rows: minmax(0, 1fr) 20px;
  justify-items: center;
  flex-shrink: 0;
  padding: 0 6px;
}

.ribbon-group--single {
  grid-template-rows: minmax(0, 1fr);
  padding: 0 1px;
}

.ribbon-group::after {
  content: "";
  position: absolute;
  right: 0;
  top: 8px;
  bottom: 8px;
  width: 1px;
  background-color: var(--workbench-line);
}

.ribbon-group--single:has(+ .ribbon-group--single)::after,
.ribbon-group:last-child::after {
  display: none;
}

.ribbon-group__content {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  min-height: 0;
  gap: 2px;
  color: var(--workbench-ink);
}

.ribbon-group__label {
  font-size: 11px;
  color: var(--workbench-muted);
  line-height: 16px;
  padding: 0 4px 4px;
  text-align: center;
}

/* Large Button */
.ribbon-btn--large {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 2px 6px;
  min-width: 48px;
  height: 56px;
  border: none;
  background: transparent;
  border-radius: 4px;
  cursor: pointer;
  gap: 4px;
}

.ribbon-btn--large:hover {
  background-color: var(--workbench-hover);
}

.ribbon-btn--large:active {
  background-color: var(--workbench-selected);
}

/* 当前态（如显示主题指示当前主题） */
.ribbon-btn--current {
  background-color: var(--workbench-hover);
  box-shadow: inset 0 0 0 1px var(--workbench-blue);
}

.ribbon-btn--current .ribbon-btn__text--large,
.ribbon-btn--current .ribbon-btn__text--small {
  color: var(--workbench-blue);
  font-weight: 600;
}

.ribbon-btn--large:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ribbon-btn__icon--large {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
}

.ribbon-btn__text--large {
  font-size: 12px;
  color: var(--workbench-ink);
  text-align: center;
  white-space: nowrap;
  line-height: 1.2;
}

/* Stack */
.ribbon-stack {
  display: grid;
  grid-template-rows: repeat(2, 28px);
  grid-auto-flow: column;
  gap: 2px;
}

/* Small Button */
.ribbon-btn--small {
  display: flex;
  flex-direction: row;
  align-items: center;
  padding: 2px 6px;
  border: none;
  background: transparent;
  border-radius: 4px;
  cursor: pointer;
  gap: 6px;
}

.ribbon-btn--small:hover {
  background-color: var(--workbench-hover);
}

.ribbon-btn--small:active {
  background-color: var(--workbench-selected);
}

.ribbon-btn--small:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ribbon-btn__icon--small {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.ribbon-btn__text--small {
  font-size: 12px;
  color: var(--workbench-ink);
  white-space: nowrap;
}

/* Separator */
.ribbon-separator {
  width: 1px;
  height: 48px;
  margin: 0 4px;
  background-color: var(--workbench-line);
}
.ribbon-tab-select { display: none; }

@media (max-width: 960px) {
  .ribbon-tabs { display: none; }
  .ribbon-tab-select {
    display: block;
    appearance: auto;
    flex: none;
    width: 84px;
    height: 28px;
    padding: 0 4px;
    border: 1px solid var(--workbench-line);
    border-radius: 3px;
    color: var(--workbench-ink);
  }
}
@media (max-width: 740px) {
  .ribbon-tab-header { padding: 0 4px; gap: 2px; }
  .ribbon-collapse-btn { padding: 4px; margin: 0; }
}
@media (max-width: 440px) {
  .ribbon-tab-header { gap: 0; }
  .ribbon-tab-select { width: 76px; padding: 0 2px; font-size: 12px; }
}
</style>
