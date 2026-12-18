import { withHierarchicalMenuCommandSteps } from '../hierarchicalMenuGuide';

import type { GuideContext, GuideDefinition, GuideStep } from '../types';

import { ensurePanelAndActivate } from '@/composables/useDockApi';

export function buildDesignerGuide(ctx: GuideContext): GuideDefinition {
  const isRibbon = ctx.menuMode === 'ribbon';
  const isActiveWorkflow = ctx.workflowMode !== 'external';

  const steps: GuideStep[] = [];

  // Ribbon 模式：先引导到校审标签页
  if (isRibbon) {
    steps.push({
      id: 'ribbon-review-tab',
      targetSelector: '[data-ribbon-tab="review"]',
      title: '校审功能区',
      description: '设计相关的编校审、进度跟踪和复审入口都在「校审」标签页中。',
      placement: 'bottom',
      menuMode: 'ribbon',
      actionHint: '请在顶部 Ribbon 栏中找到「校审」标签页并点击。',
    });
    steps.push({
      id: 'initiate-review-btn',
      targetSelector: '[data-command="panel.initiateReview"]',
      title: '打开编校审入口',
      description: '点击「发起编校审」进入设计师工作台，开始整理本次需要送审的三维内容。',
      placement: 'bottom',
      menuMode: 'ribbon',
      actionHint: '请先点击顶部「校审」标签页展开功能区，再找到「发起编校审」按钮。',
    });
  }

  // 分层菜单：先从「校审」子菜单进入「发起编校审」（展开步骤由 withHierarchicalMenuCommandSteps 插入）
  if (!isRibbon) {
    steps.push({
      id: 'menu-open-initiate-review',
      targetSelector: '[data-command="panel.initiateReview"]',
      title: '菜单：发起编校审',
      description: '在顶部「校审」菜单中点击「发起编校审」，打开设计师工作台。',
      placement: 'bottom',
      actionHint: '请先展开「校审」菜单，再点击「发起编校审」。',
      onBeforeShow: () => ensurePanelAndActivate('initiateReview'),
    });
  }

  // 编校审面板核心步骤（两种菜单模式通用）
  steps.push(
    {
      id: 'initiate-review-panel',
      targetSelector: '[data-panel="initiateReview"] [aria-label="数据包名称"]',
      targetPanelId: 'initiateReview',
      title: '填写编校审信息',
      description: isActiveWorkflow
        ? '填写数据包名称和编校审说明，再选择校对人和审核·批准人。'
        : '填写数据包名称和编校审说明。保存后由 PMS 指定负责人并送审。',
      placement: 'left',
      actionHint: '请在右侧面板中找到「发起编校审」标签页，或通过菜单「校审 → 发起编校审」打开。',
      onBeforeShow: () => ensurePanelAndActivate('initiateReview'),
    },
    {
      id: 'select-component',
      targetSelector: '[data-guide="add-component-btn"]',
      targetPanelId: 'initiateReview',
      title: '选择送审构件',
      description: '可直接输入或粘贴构件名称、参考号，也可先在三维模型中选中构件，再点击「添加所选」，把它们纳入本次编校审范围。',
      placement: 'left',
      actionHint: '请先打开「发起编校审」面板，在构件明细区域输入构件名称/参考号，或按以下步骤操作：1. 在三维视图中点击选中构件 → 2. 点击「添加所选」。',
      onBeforeShow: () => ensurePanelAndActivate('initiateReview'),
    },
    {
      id: 'upload-attachment',
      targetSelector: '[data-guide="upload-section"]',
      targetPanelId: 'initiateReview',
      title: '补充附件材料',
      description: '可上传设计说明、计算书或参考图纸，帮助校核员与审核员更快理解设计意图。',
      placement: 'left',
      canSkip: true,
      actionHint: '请在「发起编校审」面板中向下滚动，找到「模型附件」上传区域。此步骤可跳过。',
      onBeforeShow: () => ensurePanelAndActivate('initiateReview'),
    },
    {
      id: 'submit-review',
      targetSelector: '[data-guide="submit-btn"]',
      targetPanelId: 'initiateReview',
      title: isActiveWorkflow ? '提交编校审单' : '保存编校审单',
      description: isActiveWorkflow
        ? '核对构件、附件与负责人后，点击「提交编校审单」。'
        : '核对构件和附件，点击「保存编校审单」，然后在 PMS 中送审。',
      placement: 'top',
      actionHint: '先填写数据包名称并添加构件，再到面板底部确认。',
      onBeforeShow: () => ensurePanelAndActivate('initiateReview'),
    },
  );

  // "我的编校审" — 仅 active workflow 下可用
  if (isActiveWorkflow) {
    steps.push({
      id: 'my-tasks-panel',
      targetSelector: '[data-command="panel.myTasks"]',
      title: '查看我的编校审',
      description: '在「我的编校审」里跟踪已发起任务的状态、附件和流转进度。',
      placement: isRibbon ? 'bottom' : 'left',
      requiresActiveWorkflow: true,
      actionHint: isRibbon ? '请点击「校审」标签页，找到「我的编校审」按钮。' : '请先展开「校审」菜单，再点「我的编校审」；或在右侧面板打开对应标签页。',
      onBeforeShow: () => ensurePanelAndActivate('myTasks'),
    });
  }

  // 驳回与复审：仅内部工作流；PMS 等外部驱动下退回/复审在平台侧处理
  if (isActiveWorkflow) {
    steps.push({
      id: 'resubmission-panel',
      targetSelector: '[data-command="panel.resubmissionTasks"]',
      title: '处理退回批注',
      description: '若任务被驳回，设计批注处理页会出现在这里。根据意见逐条处理批注并确认当前数据。',
      placement: isRibbon ? 'bottom' : 'left',
      actionHint: isRibbon ? '请点击「校审」标签页，找到「批注处理」按钮。' : '请先展开「校审」菜单，再点「批注处理」；或在右侧面板打开对应标签页。',
      onBeforeShow: () => ensurePanelAndActivate('resubmissionTasks'),
    });
    steps.push({
      id: 'annotation-table-btn',
      targetSelector: '[data-command="panel.annotationTable"]',
      title: '统一批注单',
      description: '在「批注单」中可搜索、筛选、排序和导出。单击一行会在原位展开完整处理卡；模型定位请使用行内的「定位到模型」按钮。',
      placement: isRibbon ? 'bottom' : 'left',
      canSkip: true,
      actionHint: isRibbon ? '请点击「校审」标签页，找到「批注处理」旁边的「批注单」按钮。' : '请先展开「校审」菜单，再点「批注单」；也可直接打开「批注处理」面板。',
      onBeforeShow: () => ensurePanelAndActivate('designerCommentHandling'),
    });
  }

  return {
    role: 'designer',
    title: '设计师校审向导',
    description: ctx.workflowMode === 'external'
      ? '了解如何在外部流程模式下发起编校审并跟踪进度。'
      : '了解如何发起编校审、跟踪进度，并在驳回后完成修改与复提。',
    steps: withHierarchicalMenuCommandSteps(steps, ctx.menuMode),
  };
}

// 兼容旧代码：提供默认上下文的静态导出
export const designerGuide: GuideDefinition = buildDesignerGuide({
  workflowRole: 'sj',
  workflowMode: 'manual',
  menuMode: 'hierarchical',
});
