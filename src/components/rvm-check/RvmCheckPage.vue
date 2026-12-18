<script setup lang="ts">
import { onMounted, ref } from 'vue';

import RvmCheckConfigForm from './RvmCheckConfigForm.vue';
import { rvmRefnoKey } from './rvmCheckFormat';
import RvmCheckLoginDialog from './RvmCheckLoginDialog.vue';
import RvmCheckPanel from './RvmCheckPanel.vue';
import RvmCheckTree from './RvmCheckTree.vue';
import RvmStoreBrowser from './RvmStoreBrowser.vue';
import RvmStoreTabs from './RvmStoreTabs.vue';
import { RVM_CHECK_VIEW_TABS, useRvmStoreBrowser } from './useRvmStoreBrowser';

import { useRvmCheckStore } from '@/composables/useRvmCheckStore';

const store = useRvmCheckStore();
const { view } = useRvmStoreBrowser();
const selected = ref<{ refno: string; name: string; noun: string } | null>(null);

function choose(node: { refno: string; name: string; noun: string }): void {
  selected.value = node;
  const taskId = store.statusByRefno.value[rvmRefnoKey(node.refno)]?.taskId;
  if (taskId) void store.openRun(taskId);
}

async function compare(): Promise<void> {
  const target = selected.value;
  if (!target) return;
  const ok = await store.ensureLogin();
  if (ok) store.enqueue([target]);
}

function backToWorkbench(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete('page');
  window.location.assign(url.toString());
}

onMounted(() => {
  void store.restoreFromHistory();
});
</script>

<template>
  <div class="flex h-screen flex-col bg-background text-foreground">
    <RvmCheckLoginDialog />
    <header class="flex flex-wrap items-center gap-x-6 border-b border-border px-4">
      <div class="py-2">
        <h1 class="text-sm font-semibold">RVM 核对</h1>
        <div class="text-sm text-[var(--workbench-muted)]">我们生成的 RVM 与 E3D TTY 导出的 RVM</div>
      </div>
      <RvmStoreTabs v-model="view" class="self-end" :tabs="RVM_CHECK_VIEW_TABS" label="RVM 核对的两个视图" />
      <button type="button" class="ml-auto rounded border border-border px-2 py-1 text-xs" @click="backToWorkbench">返回工作台</button>
    </header>
    <RvmStoreBrowser v-if="view === 'store'" class="min-h-0 flex-1" :locatable="false" />
    <!-- 切到库内结果时只藏起来不卸载：选中的节点、展开的树、正在跑的队列都留着 -->
    <div v-show="view === 'check'" class="check-layout min-h-0 flex-1">
      <aside aria-label="配置与节点" class="check-source flex min-h-0 flex-col gap-3 overflow-auto border-r border-border p-3">
        <details class="shrink-0">
          <summary class="cursor-pointer py-1 text-sm font-medium">E3D 环境与登录设置</summary>
          <RvmCheckConfigForm class="mt-2" />
        </details>
        <RvmCheckTree @select="choose" />
        <details class="shrink-0 text-sm leading-relaxed text-[var(--workbench-muted)]">
          <summary class="cursor-pointer py-1">许可证与运行环境说明</summary>
          <p>登录会给打开的库追加一条只含 DBMDAT 的尾会话，增量监听可能因此空转一轮。宏本身不保存。</p>
          <p class="mt-1">本机若已开着 E3D 图形界面，TTY 会再占一份许可证，图形界面里没保存的修改这里看不到。</p>
          <p class="mt-1">默认的 e3d31-runtime 安装在 TTY 下会崩溃，安装目录请填实际能跑 des.exe -tty 的那一份。</p>
        </details>
      </aside>
      <main class="flex min-h-0 min-w-0 flex-col">
        <div class="flex items-center justify-between gap-3 border-b border-border px-4 py-2">
          <div class="min-w-0 break-all text-sm">
            <template v-if="selected">
              <span class="text-muted-foreground">{{ selected.noun }}</span>
              {{ selected.name }}
              <span class="text-muted-foreground">{{ selected.refno }}</span>
            </template>
            <span v-else class="text-muted-foreground">请先在模型树中选择节点</span>
          </div>
          <button type="button"
            class="shrink-0 rounded bg-foreground px-3 py-1.5 text-xs text-background disabled:opacity-40"
            :disabled="!selected"
            @click="compare">
            核对这个节点
          </button>
        </div>
        <RvmCheckPanel class="min-h-0 flex-1" :locatable="false" />
      </main>
    </div>
  </div>
</template>

<style scoped>
.check-layout {
  display: grid;
  grid-template-columns: minmax(260px, min(32%, 340px)) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
}
@media (max-width: 760px) {
  .check-layout {
    display: flex;
    flex-direction: column;
    overflow: auto;
  }
  .check-source { flex: none; border-right: 0; border-bottom: 1px solid var(--workbench-line); }
  .check-source :deep(.rvm-tree) { flex: none; height: clamp(9rem, 25dvh, 22rem); }
  .check-layout > main { flex: 1 0 max(28rem, 66dvh); }
}
</style>
