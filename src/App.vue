<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, ref, watch } from 'vue';

import { Box, CircleHelp, Menu, PanelTop } from 'lucide-vue-next';

import { authVerifyToken } from '@/api/reviewApi';
import AboutDialog from '@/components/AboutDialog.vue';
import DockLayout from '@/components/DockLayout.vue';
import GenModelV1HealthBadge from '@/components/model-tree/GenModelV1HealthBadge.vue';
import ModelGetWorkButton from '@/components/model-tree/ModelGetWorkButton.vue';
import OnboardingOverlay from '@/components/onboarding/OnboardingOverlay.vue';
import ReviewGuideCenter from '@/components/onboarding/ReviewGuideCenter.vue';
import ReleaseNotesDialog from '@/components/ReleaseNotesDialog.vue';
import HierarchicalMenuBar from '@/components/ribbon/HierarchicalMenuBar.vue';
import RibbonBar from '@/components/ribbon/RibbonBar.vue';
import RoomInfoDialog from '@/components/room/RoomInfoDialog.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import LayoutToggleButtons from '@/components/ui/LayoutToggleButtons.vue';
import SelectionHistoryButtons from '@/components/ui/SelectionHistoryButtons.vue';
import UserAvatar from '@/components/user/UserAvatar.vue';
import { useMenuMode } from '@/composables/useMenuMode';
import { useModelProjects } from '@/composables/useModelProjects';
import { useOnboardingGuide } from '@/composables/useOnboardingGuide';

const { isRibbonMode, toggleMenuMode } = useMenuMode();
const ribbonBarRef = ref<InstanceType<typeof RibbonBar> | null>(null);
const ribbonCollapsed = computed(() => ribbonBarRef.value?.collapsed ?? false);
const extensionHeight = computed(() => {
  return isRibbonMode.value && !ribbonCollapsed.value ? 128 : 40;
});

const urlParams = new URLSearchParams(window.location.search);
const isRvmCheckPage = urlParams.get('page')?.trim() === 'rvm-check';
const RvmCheckPage = defineAsyncComponent(() => import('@/components/rvm-check/RvmCheckPage.vue'));
const RvmCheckLoginDialog = defineAsyncComponent(() => import('@/components/rvm-check/RvmCheckLoginDialog.vue'));
const requestedOutputProject = urlParams.get('output_project')?.trim() ?? '';
const hasRequestedOutputProject = requestedOutputProject.length > 0;

const { currentProject, loadProjects, switchProjectById, projects } = useModelProjects();

const projectLabel = computed(() => currentProject.value?.name || requestedOutputProject || 'Plant3D');
const menuModeLabel = computed(() => isRibbonMode.value ? '切换到普通菜单' : '切换到功能区菜单');
const onboarding = useOnboardingGuide();
// 带 user_token 的嵌入链接一进来就置 pending：否则首帧先挂一次 DockLayout，onMounted 里置 pending
// 又把它卸掉、预选完项目再挂第二次——第一份实例的异步启动链还在跑，会把 postMessage 桥泄漏成两份。
const embedBootstrapPending = ref(Boolean(urlParams.get('user_token')?.trim()));
// 工程还没落定（`useModelProjects` 首屏解析中）：旧的「概览 / 项目卡片」首页随 legacy 工作台 2026-09-20 退役，
// 工程一落定就挂 DockLayout。
const projectPending = computed(() =>
  !currentProject.value && !embedBootstrapPending.value && !hasRequestedOutputProject,
);

function reloadPage() {
  window.location.reload();
}

function isCurrentProjectMatched(projectId: string): boolean {
  return currentProject.value?.id === projectId || currentProject.value?.path === projectId;
}

async function bootstrapEmbedProjectFromToken() {
  const token = urlParams.get('user_token')?.trim();
  if (!token) return;

  embedBootstrapPending.value = true;
  try {
    const verifyResponse = await authVerifyToken(token, undefined);
    const claims = verifyResponse.data?.valid ? verifyResponse.data.claims : null;
    const projectId = claims?.projectId?.trim();
    if (!projectId) return;

    await loadProjects();
    const outputProjectAlreadySelected =
      hasRequestedOutputProject && isCurrentProjectMatched(requestedOutputProject);
    if (outputProjectAlreadySelected && requestedOutputProject !== projectId) {
      console.warn('[App] output_project 与 token claims.project_id 不一致，保留 output_project 直达:', {
        outputProject: requestedOutputProject,
        projectId,
      });
      return;
    }

    const matched = switchProjectById(projectId);
    if (!matched && !isCurrentProjectMatched(projectId)) {
      console.warn('[App] 嵌入模式 project_id 未命中项目列表:', {
        projectId,
        availableProjects: projects.value.map((project) => ({
          id: project.id,
          path: project.path,
        })),
      });
    }
  } catch (error) {
    console.warn('[App] 嵌入模式项目预选失败:', error);
  } finally {
    embedBootstrapPending.value = false;
  }
}

// 用户反馈：进入项目后不要自动弹向导，只在右上角"?"按钮（openGuideCenter）显式触发时再展示。
// 保留 currentProject 的 watch 以备后续接入项目级初始化；当前不再调 autoStartIfNeeded。
watch(currentProject, async (project) => {
  if (project) {
    await nextTick();
  }
});

onMounted(() => {
  void bootstrapEmbedProjectFromToken();
});
</script>

<template>
  <v-app class="h-screen">
    <RvmCheckPage v-if="isRvmCheckPage" />
    <template v-else>
      <ConfirmDialog />
      <OnboardingOverlay />
      <ReviewGuideCenter />
      <RoomInfoDialog />
      <RvmCheckLoginDialog />
    
      <div v-if="projectPending || embedBootstrapPending"
        class="grid h-screen w-full place-content-center gap-3 text-center text-sm text-[var(--workbench-ink)]"
        :data-testid="projectPending ? 'project-bootstrap-loading' : 'embed-bootstrap-loading'">
        <p role="status">{{ embedBootstrapPending ? '正在验证身份并打开工程…' : '正在连接模型服务…' }}</p>
        <button type="button" class="text-[var(--workbench-blue)] underline" @click="reloadPage">重新连接</button>
      </div>
    
      <template v-else>
        <v-app-bar class="ribbon-app-bar" :height="0" :extension-height="extensionHeight">
          <template #extension>
            <component :is="isRibbonMode ? RibbonBar : HierarchicalMenuBar" ref="ribbonBarRef" class="w-full">
              <template #header-left>
                <div class="project-title" :title="projectLabel">
                  <Box :size="21" aria-hidden="true" />
                  <span>{{ projectLabel }}</span>
                </div>
                <SelectionHistoryButtons />
              </template>
              <template #header-right>
                <div class="workspace-actions">
                  <LayoutToggleButtons />
                  <button type="button" :title="menuModeLabel" :aria-label="menuModeLabel" @click="toggleMenuMode">
                    <component :is="isRibbonMode ? Menu : PanelTop" :size="17" />
                  </button>
                  <button type="button" title="三维校审导航" aria-label="三维校审导航"
                    @click="onboarding.startContextualGuide('currentRole')">
                    <CircleHelp :size="17" />
                  </button>
                  <AboutDialog />
                  <ReleaseNotesDialog />
                  <UserAvatar />
                </div>
              </template>
            </component>
          </template>
        </v-app-bar>

        <!-- 首帧工具栏还未向 Vuetify 注册高度。提前预留同一高度，防止画布拾取后再缩小。 -->
        <v-main class="workbench-main flex-1 min-h-0 d-flex flex-row"
          :style="{ flex: '1 1 auto', paddingTop: extensionHeight + 'px' }">
          <h1 class="sr-only">{{ projectLabel }} 三维工作台</h1>
          <!-- min-w-0：窗口变窄时这一列要能跟着变窄。没有它，这一列被停靠布局上一次排好的宽度撑着缩不动，
               右边超出窗口的那一截（停靠布局的右侧，和状态栏最右端的「取最新」）被切掉、看不见也点不到 -->
          <div class="flex-1 min-h-0 min-w-0 flex flex-col">
            <div class="min-h-0 flex-1">
              <DockLayout />
            </div>
            <div class="flex h-7 shrink-0 items-center border-t border-border bg-background px-2"
              data-testid="app-status-bar">
              <GenModelV1HealthBadge />
              <!-- 钉在最右端：位置固定，不随左边的提示出没而挪动（原因见组件里的说明）。提示条不压状态栏见下面的全局样式 -->
              <ModelGetWorkButton class="ml-auto pl-2" />
            </div>
          </div>
        </v-main>
      </template>
    </template>
  </v-app>
</template>

<style>
.workbench-main.v-main,
.ribbon-app-bar .v-toolbar__extension {
  transition: none;
}

.ribbon-app-bar {
  color: var(--workbench-ink);
  font-size: 13px;
}

.project-title,
.workspace-actions {
  display: flex;
  align-items: center;
  flex: none;
}

.project-title {
  gap: 8px;
  max-width: min(21vw, 320px);
  padding-right: 14px;
  margin-right: 4px;
  border-right: 1px solid var(--workbench-line);
  font-size: 14px;
  font-weight: 600;
}

.project-title svg {
  flex: none;
  color: var(--workbench-blue);
}

.project-title span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-actions > button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 3px;
  color: var(--workbench-ink);
}

.workspace-actions > button:hover {
  background: var(--workbench-hover);
}

@media (max-width: 960px) {
  .project-title {
    padding-right: 8px;
    max-width: 16vw;
  }
}

@media (max-width: 740px) {
  .project-title {
    max-width: 32px;
    gap: 0;
  }
  .project-title span {
    display: none;
  }
  .workspace-actions > button {
    width: 26px;
  }
}

@media (max-width: 440px) {
  /* 校审导航和关于依然能从「帮助」打开。 */
  .project-title,
  .workspace-actions > [aria-label="三维校审导航"],
  .workspace-actions > [aria-label="关于"] {
    display: none;
  }
}

/*
 * 全局提示条（菜单栏里的 v-snackbar）缺省贴着视口底边、画在正中，正好压在底部状态栏（上面模板里的 h-7 = 1.75rem）的中段上：
 * 「数据已更新」提示上的「重载」「忽略」就在那一段，鼠标停在提示条上时它又不会自己消失——压住了就点不到
 * （2026-11-12 实测：窗口宽 1600 时提示条占 464–1136，「重载」在 712–734）。
 * 画在底部的提示条一律抬到状态栏上面：下边距 = 状态栏的高度 + Vuetify 原有的 8px。状态栏的高度改了，这里要跟着改。
 */
.v-snackbar:not(.v-snackbar--top):not(.v-snackbar--center) {
  margin-bottom: calc(1.75rem + 8px);
}
</style>
