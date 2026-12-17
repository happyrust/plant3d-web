<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next';

const model = defineModel<string>({ default: '#EF4444' });
defineProps<{ open: boolean }>();
const emit = defineEmits<{ toggle: []; close: [] }>();

const presetColors = {
  '#EF4444': '红色', '#F97316': '橙色', '#EAB308': '黄色', '#22C55E': '绿色',
  '#3B82F6': '蓝色', '#8B5CF6': '紫色', '#EC4899': '粉色', '#6B7280': '灰色',
  '#000000': '黑色', '#FFFFFF': '白色',
};

function selectColor(color: string) {
  model.value = color;
  emit('close');
}
</script>

<template>
  <div class="color-picker-container flex">
    <button type="button"
      aria-label="批注颜色"
      :aria-expanded="open"
      title="批注颜色"
      class="inline-flex h-8 items-center justify-center gap-1 rounded-sm px-1 hover:bg-muted"
      @click.stop="emit('toggle')">
      <span class="h-4 w-4 rounded-sm border border-black/20" :style="{ backgroundColor: model }" />
      <ChevronDown class="h-3 w-3 text-muted-foreground" />
    </button>
    <div v-if="open"
      data-annotation-popup
      data-testid="annotation-color-picker-popover"
      class="left-1/2 grid w-44 -translate-x-1/2 grid-cols-5 gap-1 bg-white p-2">
      <button v-for="(name, color) in presetColors"
        :key="color"
        type="button"
        :aria-label="'批注颜色 ' + name"
        :title="name + ' ' + color"
        :aria-pressed="model === color"
        class="h-7 rounded-sm border border-black/20 hover:outline hover:outline-1 hover:outline-slate-700"
        :class="model === color ? 'ring-2 ring-primary ring-offset-1' : ''"
        :style="{ backgroundColor: color }"
        @click.stop="selectColor(color)" />
    </div>
  </div>
</template>
