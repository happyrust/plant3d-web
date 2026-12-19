// Fira Code（tailwind `font-mono`，ID / 数字 / 工程标签的等宽数据层）本地打包，替代 index.html 里原来的 Google Fonts 外链。
import '@fontsource/fira-code/400.css';
import '@fontsource/fira-code/500.css';
import '@fontsource/fira-code/600.css';
import '@/assets/tailwind.css';
import '@/assets/main.scss';
import '@/utils/three/patches/applyMeshLineShaderCompat';
import 'dockview-vue/dist/styles/dockview.css';
import { createApp, defineAsyncComponent } from 'vue';

import { VueQueryPlugin } from '@tanstack/vue-query';

import App from '@/App.vue';
import ModelTreePanelDock from '@/components/dock_panels/ModelTreePanelDock.vue';
import PropertiesPanelDock from '@/components/dock_panels/PropertiesPanelDock.vue';
import ViewerPanel from '@/components/dock_panels/ViewerPanel.vue';
import vuetify from '@/plugins/vuetify';

const app = createApp(App);

app.use(VueQueryPlugin);
app.component('ViewerPanel', ViewerPanel);
app.component('ModelTreePanel', ModelTreePanelDock);
app.component('MeasurementPanel', defineAsyncComponent(() => import('@/components/dock_panels/MeasurementPanelDock.vue')));
app.component('DimensionPanel', defineAsyncComponent(() => import('@/dimension/ui/DimensionPanelDock.vue')));
app.component('AnnotationPanel', defineAsyncComponent(() => import('@/components/dock_panels/AnnotationPanelDock.vue')));
app.component('AnnotationStylePanel', defineAsyncComponent(() => import('@/components/dock_panels/AnnotationStylePanelDock.vue')));
app.component('HydraulicPanel', defineAsyncComponent(() => import('@/components/dock_panels/HydraulicPanelDock.vue')));
app.component('ManagerPanel', defineAsyncComponent(() => import('@/components/dock_panels/ManagerPanelDock.vue')));
app.component('PropertiesPanel', PropertiesPanelDock);
app.component('PtsetPanel', defineAsyncComponent(() => import('@/components/dock_panels/PtsetPanelDock.vue')));
const reviewPanel = defineAsyncComponent(() => import('@/components/dock_panels/ReviewPanelDock.vue'));
app.component('ReviewPanel', reviewPanel);
app.component('ReviewPanelDock', reviewPanel);
app.component('InitiateReviewPanel', defineAsyncComponent(() => import('@/components/dock_panels/InitiateReviewPanelDock.vue')));
app.component('ReviewerTaskListPanel', defineAsyncComponent(() => import('@/components/dock_panels/ReviewerTaskListPanelDock.vue')));
app.component('DesignerTaskListPanel', defineAsyncComponent(() => import('@/components/dock_panels/DesignerTaskListPanelDock.vue')));
app.component('DesignerCommentHandlingPanel', defineAsyncComponent(() => import('@/components/dock_panels/DesignerCommentHandlingPanelDock.vue')));
app.component('ModelVersionComparePanel', defineAsyncComponent(() => import('@/components/dock_panels/ModelVersionComparePanelDock.vue')));
app.component('ReviewAttachmentPreviewPanel', defineAsyncComponent(() => import('@/components/dock_panels/ReviewAttachmentPreviewPanelDock.vue')));
app.component('DraftPanel', defineAsyncComponent(() => import('@/components/dock_panels/DraftPanelDock.vue')));
app.component('ConsolePanel', defineAsyncComponent(() => import('@/components/dock_panels/ConsolePanelDock.vue')));
app.component('AccessPanel', defineAsyncComponent(() => import('@/clearance/access/AccessPanelDock.vue')));
app.component('SpatialComputePanel', defineAsyncComponent(() => import('@/components/dock_panels/SpatialComputePanelDock.vue')));
app.component('RuleCheckPanel', defineAsyncComponent(() => import('@/components/dock_panels/RuleCheckPanelDock.vue')));
app.component('IncrementRecordsPanel', defineAsyncComponent(() => import('@/components/dock_panels/IncrementRecordsPanelDock.vue')));
app.component('RvmCheckPanel', defineAsyncComponent(() => import('@/components/dock_panels/RvmCheckPanelDock.vue')));
app.component('DtxMaterialConfigPanel', defineAsyncComponent(() => import('@/components/dock_panels/DtxMaterialConfigPanelDock.vue')));
app.component('RenderModeSettingsPanel', defineAsyncComponent(() => import('@/components/dock_panels/RenderModeSettingsPanelDock.vue')));

app.use(vuetify).mount('#app');
