<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';

import { Menu } from 'lucide-vue-next';

import { useUserStore } from '@/composables/useUserStore';
import { emitCommand } from '@/ribbon/commandBus';
import { buildHierarchicalMenuTabs } from '@/ribbon/hierarchicalMenu';
import { RIBBON_TABS } from '@/ribbon/ribbonConfig';
import { ribbonIcons, type RibbonIconName } from '@/ribbon/ribbonIcons';
import { useToastSnackbar } from '@/ribbon/toastQueue';

const userStore = useUserStore();
const menuTabs = computed(() => buildHierarchicalMenuTabs(RIBBON_TABS, userStore.currentUser.value?.role));
const activeTabId = ref(menuTabs.value[0]?.id ?? '');
const openTabId = ref<string | null>(null);
const openMode = ref<'hover' | 'pinned' | null>(null);
const menuRootRef = ref<HTMLElement | null>(null);
const MENU_CLOSE_DELAY_MS = 120;
const menuLeft = ref(0);
const compactTrigger = ref<HTMLButtonElement | null>(null);

function isCompact() {
  return !!compactTrigger.value?.offsetWidth;
}

function toggleCompactMenu() {
  if (openTabId.value) closeMenu(undefined, { force: true, immediate: true });
  else if (activeTab.value) openTab(activeTab.value.id, 'pinned');
}

function alignMenu() {
  if (!openTabId.value) return;
  if (isCompact()) {
    openMode.value = 'pinned';
    return;
  }
  const button = menuRootRef.value?.querySelector<HTMLElement>(`[data-ribbon-tab="${openTabId.value}"]`);
  if (!button) return;
  const { left } = button.getBoundingClientRect();
  menuLeft.value = Math.max(4, Math.min(left, window.innerWidth - 232));
}

const activeTab = computed(() => {
  return menuTabs.value.find((tab) => tab.id === activeTabId.value) ?? menuTabs.value[0] ?? null;
});

const {
  snackbarOpen,
  snackbarText,
  snackbarColor,
  snackbarTimeout,
  onSnackbarModelUpdate,
} = useToastSnackbar();

let closeTimer: number | null = null;

function clearCloseTimer() {
  if (closeTimer !== null) {
    window.clearTimeout(closeTimer);
    closeTimer = null;
  }
}

function applyClose(tabId?: string, force = false) {
  if (openMode.value === 'pinned' && !force) return;
  if (!tabId || openTabId.value === tabId) {
    openTabId.value = null;
    openMode.value = null;
  }
}

function handlePointerDownOutside(event: PointerEvent) {
  if (!openTabId.value) return;
  const target = event.target as Node | null;
  if (target && (menuRootRef.value?.querySelector('.hierarchical-menu-tabs')?.contains(target)
    || compactTrigger.value?.contains(target))) return;
  closeMenu(undefined, { force: true, immediate: true });
}

function handleWindowKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !openTabId.value) return;
  if (isCompact()) compactTrigger.value?.focus();
  else menuRootRef.value?.querySelector<HTMLElement>(`[data-ribbon-tab="${openTabId.value}"]`)?.focus();
  closeMenu(undefined, { force: true, immediate: true });
}

onMounted(() => {
  document.addEventListener('pointerdown', handlePointerDownOutside, { capture: true });
  window.addEventListener('keydown', handleWindowKeydown);
  window.addEventListener('resize', alignMenu);
});

onUnmounted(() => {
  clearCloseTimer();
  document.removeEventListener('pointerdown', handlePointerDownOutside, { capture: true });
  window.removeEventListener('keydown', handleWindowKeydown);
  window.removeEventListener('resize', alignMenu);
});

function resolveIcon(name?: string) {
  if (!name) return null;
  return ribbonIcons[name as RibbonIconName] ?? null;
}

function openTab(tabId: string, mode: 'hover' | 'pinned' = 'hover') {
  if (mode === 'hover' && isCompact()) return;
  clearCloseTimer();
  activeTabId.value = tabId;
  openTabId.value = tabId;
  alignMenu();
  if (mode === 'pinned') {
    openMode.value = 'pinned';
    return;
  }
  if (openMode.value !== 'pinned') {
    openMode.value = 'hover';
  }
}

function closeMenu(tabId?: string, options: { force?: boolean; immediate?: boolean } = {}) {
  clearCloseTimer();
  if (options.immediate) {
    applyClose(tabId, options.force === true);
    return;
  }
  if (openMode.value === 'pinned' && options.force !== true) {
    return;
  }
  closeTimer = window.setTimeout(() => {
    applyClose(tabId, options.force === true);
    closeTimer = null;
  }, MENU_CLOSE_DELAY_MS);
}

function toggleTab(tabId: string) {
  if (!isCompact() && openTabId.value === tabId && openMode.value === 'pinned') {
    closeMenu(tabId, { force: true, immediate: true });
    activeTabId.value = tabId;
    return;
  }
  openTab(tabId, 'pinned');
}

function onClickCommand(commandId: string) {
  emitCommand(commandId);
  closeMenu(undefined, { force: true, immediate: true });
}
</script>

<template>
  <div ref="menuRootRef" class="hierarchical-menu-root">
    <div class="hierarchical-menu-bar">
      <div class="hierarchical-menu-start">
        <slot name="header-left" />
        <button ref="compactTrigger" type="button" class="compact-menu-trigger"
          :aria-expanded="!!openTabId" aria-controls="workspace-menu" aria-label="主菜单" @click="toggleCompactMenu">
          <Menu :size="16" aria-hidden="true" />
          <span>菜单</span>
        </button>
        <nav id="workspace-menu" class="hierarchical-menu-tabs" :class="{ 'is-open': openTabId }"
          :style="{ '--tab-count': menuTabs.length }" aria-label="主菜单" @scroll="alignMenu">
          <div v-for="tab in menuTabs"
            :key="tab.id"
            class="hierarchical-menu-tab"
            :data-hierarchical-tab="tab.id"
            @mouseenter="openTab(tab.id)"
            @mouseleave="closeMenu(tab.id)">
            <button type="button"
              class="hierarchical-menu-tab__trigger"
              :class="{ 'hierarchical-menu-tab__trigger--active': activeTab?.id === tab.id }"
              :aria-expanded="openTabId === tab.id ? 'true' : 'false'"
              :data-ribbon-tab="tab.id"
              @click="toggleTab(tab.id)">
              {{ tab.label }}
            </button>

            <div v-if="openTabId === tab.id"
              class="hierarchical-menu-dropdown"
              :style="{ '--menu-left': menuLeft + 'px' }"
              @mouseenter="openTab(tab.id)"
              @mouseleave="closeMenu(tab.id)">
              <section v-for="group in tab.groups"
                :key="group.id"
                class="hierarchical-menu-group">
                <div v-if="group.commands.length > 1" class="hierarchical-menu-group__label">{{ group.label }}</div>
                <button v-for="command in group.commands"
                  :key="command.id"
                  type="button"
                  class="hierarchical-menu-item"
                  :class="{ 'hierarchical-menu-item--current': command.active?.() === true }"
                  :data-command="command.commandId"
                  :disabled="command.disabled"
                  @click="onClickCommand(command.commandId)">
                  <component :is="resolveIcon(command.icon)" v-if="command.icon" class="hierarchical-menu-item__icon" />
                  <span class="hierarchical-menu-item__text">{{ command.label }}</span>
                  <component :is="ribbonIcons.check"
                    v-if="command.active?.() === true"
                    class="hierarchical-menu-item__check" />
                </button>
              </section>
            </div>
          </div>
        </nav>
      </div>

      <div class="hierarchical-menu-actions">
        <slot name="header-right" />
      </div>
    </div>

    <v-snackbar :model-value="snackbarOpen" :timeout="snackbarTimeout" :color="snackbarColor" multi-line @update:model-value="onSnackbarModelUpdate">
      {{ snackbarText }}
    </v-snackbar>
  </div>
</template>

<style scoped>
.hierarchical-menu-root {
  width: 100%;
  background: white;
  border-bottom: 1px solid var(--workbench-line);
}

.hierarchical-menu-bar,
.hierarchical-menu-start,
.hierarchical-menu-tabs,
.hierarchical-menu-actions {
  display: flex;
  align-items: center;
  min-width: 0;
}

.hierarchical-menu-bar {
  height: 39px;
  padding: 0 8px 0 12px;
  justify-content: space-between;
  gap: 10px;
}

.hierarchical-menu-start {
  gap: 8px;
}

.hierarchical-menu-actions,
.hierarchical-menu-tab {
  flex: none;
}

.hierarchical-menu-tabs {
  overflow-x: auto;
  scrollbar-width: none;
}

.hierarchical-menu-tab__trigger {
  height: 39px;
  white-space: nowrap;
  padding: 0 clamp(7px, 0.85vw, 14px);
  color: var(--workbench-ink);
  font-size: 13px;
}

.hierarchical-menu-tab__trigger:hover,
.hierarchical-menu-item:hover:enabled {
  background: var(--workbench-hover);
}

.hierarchical-menu-tab__trigger--active {
  box-shadow: inset 0 -2px var(--workbench-blue);
  color: var(--workbench-blue);
}

.hierarchical-menu-tab__trigger[aria-expanded='true'],
.hierarchical-menu-item--current {
  background: var(--workbench-selected);
  color: var(--workbench-blue);
}

.hierarchical-menu-dropdown {
  position: fixed;
  top: 39px;
  left: var(--menu-left);
  z-index: 10;
  width: min(228px, 100vw - 8px);
  max-height: calc(100dvh - 48px);
  overflow: auto;
  background: white;
  color: var(--workbench-ink);
  border: 1px solid var(--workbench-line);
  border-radius: 0 0 3px 3px;
  box-shadow: 0 5px 14px rgb(23 42 63 / 15%);
}

.hierarchical-menu-group {
  padding: 2px 4px;
}

.hierarchical-menu-group:has(.hierarchical-menu-group__label) {
  padding-block: 4px;
}

.hierarchical-menu-group + .hierarchical-menu-group:has(.hierarchical-menu-group__label),
.hierarchical-menu-group:has(.hierarchical-menu-group__label) + .hierarchical-menu-group {
  border-top: 1px solid var(--workbench-line);
}

.hierarchical-menu-group__label {
  padding: 3px 8px;
  color: var(--workbench-muted);
  font-size: 12px;
}

.hierarchical-menu-item {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 32px;
  gap: 10px;
  padding: 4px 8px;
  border-radius: 2px;
  text-align: left;
  font-size: 13px;
}

.hierarchical-menu-item:disabled {
  opacity: 0.5;
}

.hierarchical-menu-item__icon,
.hierarchical-menu-item__check {
  flex: none;
  width: 16px;
  height: 16px;
}

.hierarchical-menu-item__check {
  margin-left: auto;
}

.compact-menu-trigger {
  display: none;
}

@media (max-width: 900px) {
  .compact-menu-trigger {
    display: flex;
    flex: none;
    align-items: center;
    gap: 5px;
    padding: 0 8px;
    height: 32px;
    white-space: nowrap;
    border-radius: 3px;
  }
  .compact-menu-trigger[aria-expanded='true'] {
    color: var(--workbench-blue);
    background: var(--workbench-selected);
  }
  .hierarchical-menu-tabs {
    display: none;
    position: fixed;
    top: 39px;
    left: 4px;
    z-index: 10;
    width: min(330px, 100vw - 8px);
    max-height: calc(100dvh - 48px);
    background: var(--workbench-surface);
    border: 1px solid var(--workbench-line);
    box-shadow: 0 5px 14px rgb(23 42 63 / 15%);
  }
  .hierarchical-menu-tabs.is-open {
    display: grid;
    grid-template-columns: 88px minmax(0, 1fr);
    grid-template-rows: repeat(var(--tab-count), 38px) auto;
    overflow-y: auto;
    align-items: stretch;
  }
  .hierarchical-menu-tab { display: contents; }
  .hierarchical-menu-tab__trigger {
    grid-column: 1;
    height: 38px;
    text-align: left;
    padding-inline: 14px;
    box-shadow: none;
  }
  .hierarchical-menu-dropdown {
    position: static;
    grid-column: 2;
    grid-row: 1 / -1;
    width: auto;
    max-height: calc(100dvh - 50px);
    border: 0;
    box-shadow: none;
  }
  .hierarchical-menu-item { min-height: 34px; }
}

@media (max-width: 740px) {
  .hierarchical-menu-bar {
    padding: 0 4px;
    gap: 2px;
  }

  .hierarchical-menu-start {
    gap: 2px;
  }
}
@media (max-width: 375px) {
  .compact-menu-trigger span { display: none; }
}
</style>
