import type { RibbonIconName } from '@/ribbon/ribbonIcons';
import type { RibbonButtonItem, RibbonGroupConfig, RibbonItem, RibbonTabConfig } from '@/ribbon/ribbonTypes';

import { isReviewDebugUiEnabled } from '@/components/review/debugUiGate';
import { isMyTasksAvailableInWorkflowMode } from '@/components/review/workflowMode';
import { DISPLAY_THEME_PRESETS, useDisplayThemeStore, type DisplayTheme } from '@/composables/useDisplayThemeStore';
import { MODEL_TREE_SOURCE_PRESETS, useModelTreeSourceStore } from '@/composables/useModelTreeSourceStore';
import { RENDER_STYLE_PRESETS, useRenderStyleStore } from '@/composables/useRenderStyleStore';
import { UserRole } from '@/types/auth';

// 画布菜单和顶部功能区共用创建与净距命令。
export const MEASUREMENT_GROUPS = [
  {
    id: 'measurement.create',
    label: '创建',
    items: [
      { kind: 'button', id: 'measurement.distance', label: '距离', icon: 'ruler', commandId: 'measurement.distance' },
      { kind: 'button', id: 'measurement.elevation_point', label: '点标高', icon: 'arrow_up_from_line', commandId: 'measurement.elevation_point' },
      { kind: 'button', id: 'measurement.elevation_delta', label: '高差', icon: 'move_vertical', commandId: 'measurement.elevation_delta' },
      { kind: 'button', id: 'measurement.angle', label: '角度', icon: 'drafting_compass', commandId: 'measurement.angle' },
    ],
  },
  {
    id: 'measurement.nearest',
    label: '最近距离',
    items: [
      { kind: 'button', id: 'measurement.shortest', label: '最短距离', icon: 'fold_horizontal', commandId: 'measurement.shortest' },
      { kind: 'button', id: 'measurement.point_to_mesh', label: '点到面', icon: 'scan_line', commandId: 'measurement.point_to_mesh' },
      { kind: 'button', id: 'measurement.object_to_object', label: '构件最近点', icon: 'between_vertical_start', commandId: 'measurement.object_to_object' },
      { kind: 'button', id: 'measurement.pipe_to_structure', label: '管道至墙柱净距', icon: 'align_vertical_space_between', commandId: 'measurement.pipe_to_structure' },
      { kind: 'button', id: 'measurement.pipe_to_pipe', label: '管间中心距', icon: 'diameter', commandId: 'measurement.pipe_to_pipe' },
      // 构件 → 墙外表面净距（真实网格精算，docs/plans/2026-09-17-component-to-wall-surface-clearance-plan.md §6.3）：先选中构件再点墙。
      { kind: 'button', id: 'clearance.componentToWall', label: '构件至墙净距', icon: 'move_horizontal', commandId: 'clearance.componentToWall' },
      { kind: 'button', id: 'panel.pipeRows', label: '排管标注', icon: 'between_vertical_start', commandId: 'panel.pipeRows' },
      { kind: 'button', id: 'panel.pipeDistance', label: '管道距离', icon: 'between_vertical_start', commandId: 'panel.pipeDistance' },
      { kind: 'button', id: 'measurement.structure', label: '结构净距', icon: 'calculator', commandId: 'panel.spatialCompute' },
    ],
  },
] satisfies (RibbonGroupConfig & { items: (RibbonButtonItem & { icon: RibbonIconName })[] })[];

const showDebugUi = isReviewDebugUiEnabled();
const showMyTasksEntry = isMyTasksAvailableInWorkflowMode();

const displayThemeStore = useDisplayThemeStore();
const modelTreeSourceStore = useModelTreeSourceStore();
const renderStyleStore = useRenderStyleStore();

/** ribbon「设置 → 模型显示」按钮图标（与 ViewerPanel 弹层共用 DISPLAY_THEME_PRESETS 的 mode/label） */
const DISPLAY_THEME_RIBBON_ICONS: Record<DisplayTheme, string> = {
  e3d: 'palette',
  e3dFactory: 'circle_dot',
  default: 'cube',
  design3d: 'component',
};

/** 「项目」页签（清库重建 / E3D 登录配置）只给管理员与项目管理员 */
const PROJECT_ADMIN_ROLES = [UserRole.ADMIN, UserRole.MANAGER];

const ALL_RIBBON_TABS: RibbonTabConfig[] = [
  {
    id: 'view',
    label: '视图',
    groups: [
      {
        id: 'view.panel.tree',
        label: '模型树',
        items: [
          { kind: 'button', id: 'panel.tree', label: '模型树', icon: 'tree', commandId: 'panel.tree' },
        ],
      },
      {
        id: 'view.panel.query',
        label: '空间查询',
        items: [
          { kind: 'button', id: 'panel.spatialQuery', label: '空间查询', icon: 'search', commandId: 'panel.spatialQuery' },
        ],
      },
      {
        id: 'view.panel.modelgen',
        label: '模型生成',
        items: [
          { kind: 'button', id: 'panel.modelGeneration', label: '模型生成', icon: 'database', commandId: 'panel.modelGeneration' },
        ],
      },
      {
        id: 'view.panel.measurement',
        label: '测量',
        items: [
          { kind: 'button', id: 'panel.measurement', label: '测量', icon: 'ruler', commandId: 'panel.measurement' },
        ],
      },
      {
        id: 'view.panel.dimension',
        label: '尺寸标注',
        items: [
          { kind: 'button', id: 'panel.dimension', label: '尺寸标注', icon: 'ruler', commandId: 'panel.dimension' },
        ],
      },
      {
        id: 'view.panel.annotation',
        label: '批注',
        items: [
          { kind: 'button', id: 'panel.annotation', label: '批注', icon: 'note', commandId: 'panel.annotation' },
        ],
      },
      {
        id: 'view.panel.draft',
        label: '二维图纸',
        items: [
          { kind: 'button', id: 'panel.draft', label: '二维图纸', icon: 'file_text', commandId: 'panel.draft' },
        ],
      },
      {
        id: 'view.panel.manager',
        label: '管理',
        items: [
          { kind: 'button', id: 'panel.manager', label: '管理', icon: 'settings', commandId: 'panel.manager' },
        ],
      },
      {
        id: 'view.panel.properties',
        label: '属性',
        items: [
          { kind: 'button', id: 'panel.properties', label: '属性', icon: 'info', commandId: 'panel.properties' },
        ],
      },
      {
        id: 'view.panel.console',
        label: '控制台',
        items: [
          { kind: 'button', id: 'panel.console', label: '控制台', icon: 'console', commandId: 'panel.console' },
        ],
      },
      {
        id: 'view.panel.material',
        label: '颜色配置',
        items: [
          { kind: 'button', id: 'panel.materialConfig', label: '颜色配置', icon: 'tag', commandId: 'panel.materialConfig' },
        ],
      },
      {
        id: 'view.attributes',
        label: '属性显示',
        items: [
          {
            kind: 'stack',
            id: 'view.attributes.display',
            items: [
              { kind: 'button', id: 'view.attr.all', label: '全部属性', icon: 'list', commandId: 'view.attr.all' },
              { kind: 'button', id: 'view.attr.general', label: '通用属性', icon: 'file_text', commandId: 'view.attr.general' },
              { kind: 'button', id: 'view.attr.component', label: '元件属性', icon: 'component', commandId: 'view.attr.component' },
              { kind: 'button', id: 'view.attr.uda', label: '自定义属性', icon: 'tag', commandId: 'view.attr.uda' },
            ],
          },
        ],
      },
      {
        id: 'view.layout',
        label: '布局',
        items: [
          { kind: 'button', id: 'layout.popout', label: '弹出', icon: 'layout_left', commandId: 'layout.popout' },
          { kind: 'button', id: 'layout.save', label: '保存布局', icon: 'file', commandId: 'layout.save' },
          { kind: 'button', id: 'layout.reset', label: '重置布局', icon: 'undo', commandId: 'layout.reset' },
        ],
      },
    ],
  },
  {
    id: 'measurement',
    label: '测量',
    groups: [
      ...MEASUREMENT_GROUPS,
      {
        id: 'measurement.access', label: '工程净空',
        items: [
          { kind: 'button', id: 'access.support', label: '支吊架净距', icon: 'ruler', commandId: 'access.support' },
          { kind: 'button', id: 'access.opening', label: '穿墙与孔洞', icon: 'between_vertical_start', commandId: 'access.opening' },
          { kind: 'button', id: 'access.valve', label: '阀门操作空间', icon: 'diameter', commandId: 'access.valve' },
          { kind: 'button', id: 'access.equipment', label: '设备检修空间', icon: 'cube', commandId: 'access.equipment' },
          { kind: 'button', id: 'access.path', label: '通道净空', icon: 'align_vertical_space_between', commandId: 'access.path' },
          { kind: 'button', id: 'access.preview', label: '动态移位试算', icon: 'move_horizontal', commandId: 'access.preview' },
          { kind: 'button', id: 'access.workbench', label: '净空检查工作台', icon: 'clipboard_list', commandId: 'access.workbench' },
          { kind: 'button', id: 'access.rules', label: '规范校验', icon: 'clipboard_list', commandId: 'panel.ruleCheck' },
        ],
      },
      {
        id: 'measurement.manage',
        label: '管理',
        items: [
          { kind: 'button', id: 'clearance.clear', label: '清空净距', icon: 'trash', commandId: 'clearance.clear' },
          { kind: 'button', id: 'measurement.clear', label: '清空测量', icon: 'trash', commandId: 'measurement.clear' },
        ],
      },
    ],
  },
  {
    id: 'space_calc',
    label: '空间计算',
    groups: [
      {
        id: 'space_calc.query',
        label: '查询',
        items: [
          { kind: 'button', id: 'space_calc.range_query', label: '空间查询', icon: 'search', commandId: 'panel.spatialQuery' },
          { kind: 'button', id: 'space_calc.bran_clearance', label: '结构净距', icon: 'calculator', commandId: 'panel.spatialCompute' },
          { kind: 'button', id: 'space_calc.support', label: '支吊架计算', icon: 'ruler', commandId: 'panel.supportCompute' },
          { kind: 'button', id: 'space_calc.rule_check', label: '规范校验', icon: 'clipboard_list', commandId: 'panel.ruleCheck' },
        ],
      },
    ],
  },
  {
    id: 'review',
    label: '校审',
    groups: [
      {
        id: 'review.mode',
        label: '模式',
        items: [
          { kind: 'button', id: 'review.confirm', label: '确认数据', icon: 'check_circle', commandId: 'review.confirm' },
        ],
      },
      {
        id: 'review.panel',
        label: '面板',
        items: [
          { kind: 'button', id: 'panel.initiateReview', label: '发起编校审', icon: 'plus', commandId: 'panel.initiateReview' },
          { kind: 'button', id: 'panel.review', label: '校审面板', icon: 'clipboard_list', commandId: 'panel.review' },
          { kind: 'button', id: 'panel.reviewerTasks', label: '待审核', icon: 'clipboard_check', commandId: 'panel.reviewerTasks' },
          { kind: 'button', id: 'panel.resubmissionTasks', label: '批注处理', icon: 'redo', commandId: 'panel.resubmissionTasks' },
          {
            kind: 'button',
            id: 'panel.annotationTable',
            label: '批注单',
            icon: 'table',
            commandId: 'panel.annotationTable',
            roles: [
              UserRole.DESIGNER,
              UserRole.PROOFREADER,
              UserRole.REVIEWER,
              UserRole.MANAGER,
              UserRole.ADMIN,
            ],
          },
          { kind: 'button', id: 'panel.myTasks', label: '我的编校审', icon: 'file_text', commandId: 'panel.myTasks' },
        ],
      },
      {
        id: 'review.data',
        label: '数据',
        items: [
          { kind: 'button', id: 'review.export', label: '导出', icon: 'download', commandId: 'review.export' },
          { kind: 'button', id: 'review.clear', label: '清空', icon: 'trash', commandId: 'review.clear' },
        ],
      },
    ],
  },
  {
    id: 'task',
    label: '任务',
    groups: [
      {
        id: 'task.create',
        label: '模型',
        items: [
          // 旧后端的任务创建 / 监控 / 导出 / 增量更新 / Parquet SQL 调试 2026-09-20 随 legacy 退役（D1）：
          // gen-model 自己监听 E3D 库变化做增量，模型「变了什么」看版本对比，每一轮的账看增量记录。
          { kind: 'button', id: 'task.modelVersionCompare', label: '模型历史查询', icon: 'compare', commandId: 'panel.modelVersionCompare' },
          { kind: 'button', id: 'task.incrementRecords', label: '增量记录', icon: 'history', commandId: 'panel.incrementRecords' },
          { kind: 'button', id: 'task.rvmCheck', label: 'RVM 核对', icon: 'compare', commandId: 'panel.rvmCheck' },
        ],
      },
    ],
  },
  {
    id: 'project',
    label: '项目',
    groups: [
      {
        id: 'project.deploy',
        label: '部署',
        items: [
          { kind: 'button', id: 'project.redeploy', label: '一键重新部署', icon: 'database', commandId: 'project.redeploy', roles: PROJECT_ADMIN_ROLES },
          { kind: 'button', id: 'project.redeployStatus', label: '部署状态', icon: 'activity', commandId: 'project.redeployStatus', roles: PROJECT_ADMIN_ROLES },
        ],
      },
      {
        id: 'project.e3d',
        label: 'E3D 连接',
        items: [
          { kind: 'button', id: 'project.settings', label: '项目设置', icon: 'settings', commandId: 'project.settings', roles: PROJECT_ADMIN_ROLES },
          { kind: 'button', id: 'project.testConnection', label: '测试连接', icon: 'link', commandId: 'project.testConnection', roles: PROJECT_ADMIN_ROLES },
        ],
      },
    ],
  },
  {
    id: 'settings',
    label: '设置',
    groups: [
      {
        id: 'settings.render',
        label: '渲染',
        items: [
          { kind: 'button', id: 'settings.renderMode', label: '渲染模式', icon: 'cube', commandId: 'settings.renderMode' },
        ],
      },
      {
        id: 'settings.style',
        label: '样式',
        items: [
          { kind: 'button', id: 'settings.annotationStyle', label: '批注样式', icon: 'settings', commandId: 'annotation.settings' },
        ],
      },
      {
        id: 'settings.display',
        label: '模型显示',
        items: [
          {
            kind: 'stack',
            id: 'settings.display.theme',
            items: DISPLAY_THEME_PRESETS.map((preset) => ({
              kind: 'button' as const,
              id: `settings.displayTheme.${preset.mode}`,
              label: preset.label,
              icon: DISPLAY_THEME_RIBBON_ICONS[preset.mode],
              commandId: `displayTheme.${preset.mode}`,
              active: () => displayThemeStore.currentTheme.value === preset.mode,
            })),
          },
        ],
      },
      {
        id: 'settings.drawStyle',
        label: '绘制样式',
        items: [
          {
            kind: 'stack',
            id: 'settings.drawStyle.style',
            items: RENDER_STYLE_PRESETS.map((preset) => ({
              kind: 'button' as const,
              id: `settings.renderStyle.${preset.mode}`,
              label: preset.label,
              icon: preset.icon,
              commandId: `renderStyle.${preset.mode}`,
              active: () => renderStyleStore.currentStyle.value === preset.mode,
            })),
          },
        ],
      },
      {
        id: 'settings.treeSource',
        label: '模型树数据源',
        items: MODEL_TREE_SOURCE_PRESETS.map((preset) => ({
          kind: 'button' as const,
          id: `settings.treeSource.${preset.source}`,
          label: preset.label,
          icon: preset.source === 'direct' ? 'tree' : 'database',
          commandId: `treeSource.${preset.source}`,
          active: () => modelTreeSourceStore.source.value === preset.source,
        })),
      },
    ],
  },
  {
    id: 'help',
    label: '帮助',
    groups: [
      {
        id: 'help.basic',
        label: '帮助',
        items: [
          { kind: 'button', id: 'help.reviewGuide', label: '校审导航', icon: 'help', commandId: 'help.reviewGuide' },
          { kind: 'button', id: 'help.about', label: '关于', icon: 'help', commandId: 'help.about' },
          { kind: 'button', id: 'help.releaseNotes', label: '更新说明', icon: 'help', commandId: 'help.releaseNotes' },
        ],
      },
    ],
  },
];

// 「调试」页签随 Parquet SQL 面板退役后已空；`showDebugUi` 仍留给别处的调试入口判定。
const BASE_RIBBON_TABS: RibbonTabConfig[] = showDebugUi
  ? ALL_RIBBON_TABS
  : ALL_RIBBON_TABS.filter((tab) => tab.id !== 'debug');

export function shouldHideAnnotationTabForReviewDock(url: URL): boolean {
  return url.pathname.includes('/review/3d-view')
    || url.searchParams.has('form_id')
    || url.searchParams.has('task_id')
    || url.searchParams.get('automation_review') === '1';
}

function shouldHideAnnotationTabForCurrentPage(): boolean {
  if (typeof window === 'undefined') return false;
  return shouldHideAnnotationTabForReviewDock(new URL(window.location.href));
}

export function filterReviewDockAnnotationTab(tabs: RibbonTabConfig[], hideAnnotationTab: boolean): RibbonTabConfig[] {
  if (!hideAnnotationTab) return tabs;
  return tabs.filter((tab) => tab.id !== 'annotation');
}

function filterPassiveWorkflowEntries(tabs: RibbonTabConfig[]): RibbonTabConfig[] {
  if (showMyTasksEntry) return tabs;

  return tabs.map((tab): RibbonTabConfig => ({
    ...tab,
    groups: tab.groups.map((group): RibbonGroupConfig => ({
      ...group,
      // flatMap 的返回元素必须显式收窄成 RibbonItem：分支里既有 `[item]`（RibbonButtonItem）
      // 又有 `{...item, items: nextItems}`（RibbonStackItem），不标注时 TS 会推成联合数组，
      // 无法满足 RibbonGroupConfig.items 的 RibbonItem[]。逻辑与原来一致。
      items: group.items.flatMap((item): RibbonItem[] => {
        if (item.kind === 'button') {
          if (item.commandId === 'panel.myTasks' || item.commandId === 'review.clear') return [];
          return [item];
        }
        if (item.kind === 'stack') {
          const nextItems = item.items.filter((subItem) => subItem.commandId !== 'panel.myTasks');
          return nextItems.length > 0 ? [{ ...item, items: nextItems }] : [];
        }
        return [item];
      }),
    })).filter((group) => group.items.length > 0),
  }));
}

export const RIBBON_TABS: RibbonTabConfig[] = filterReviewDockAnnotationTab(
  filterPassiveWorkflowEntries(BASE_RIBBON_TABS),
  shouldHideAnnotationTabForCurrentPage(),
);
