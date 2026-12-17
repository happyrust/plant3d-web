import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';

import SpatialResultTree from './SpatialResultTree.vue';

import type { SpatialTreeResult, SpatialTreeTubeNode, SpatialTreeUnitNode } from '@/api/genModelSpatialApi';
import type { SpatialQueryResultItem, SpatialTreeExpansion } from '@/types/spatialQuery';

/**
 * 房间层级树组件（ADR 0068，plan 2026-09-20 spatial-room-hierarchy-tree §4.3）：五层渲染与计数、缺省折叠、
 * 行文字只放主标识而名字 / refno / 说明进 `title`、动作按钮不占行宽、叶子按需取、跨房小标。
 */

/** 两间房：R1 里 BRAN b1（两条）+ EQUI e1（一条）+ 其他构件 PANE 一条；R2 里 b1 的一条跨房构件。 */
function tree(overrides: Partial<SpatialTreeResult> = {}): SpatialTreeResult {
  return {
    success: true,
    total_count: 4,
    candidate_count: 5,
    truncated_candidates: false,
    candidate_cap: 200000,
    leaves_inline: true,
    leaf_cap: 5000,
    leaf_count: 5,
    inlined: null,
    delivery_unit_types: ['BRAN', 'HANG', 'SUPPO', 'EQUI'],
    center: { x: 1, y: 2, z: 3, source: 'refno_aabb_center' },
    radius: 3000,
    shape: 'sphere',
    room_status: { rooms: [{ refno: 'r1', room_num: 'R1' }, { refno: 'r2', room_num: 'R2' }], source: 'memory', matched: 4, unresolved: 0, definition_version: 'g', library_alignment_current: null },
    warnings: [],
    coverage: 'global-tree',
    spatial_state: 'ready',
    rooms: [
      {
        refno: 'r1',
        room_num: 'R432',
        name: '/1RX-RM04-R432-A-VERY-LONG-ROOM-NAME',
        count: 4,
        specs: [
          {
            spec_value: 0,
            count: 1,
            unit_types: [],
            others: { count: 1, by_noun: [{ noun: 'PANE', count: 1, min_distance: 9000, elements: [{ refno: 'p1', noun: 'PANE', distance: 9000 }] }] },
          },
          {
            spec_value: 3,
            count: 3,
            unit_types: [
              { noun: 'BRAN', count: 2, units: [{ refno: 'b1', noun: 'BRAN', name: '/Copy-of-100-B-1-VERY-LONG-BRANCH-NAME', count: 2, min_distance: 210, elements: [{ refno: 't1', noun: 'TUBI', distance: 210 }, { refno: 'x1', noun: 'ELBO', distance: 5000, shared_rooms: 2 }] }] },
              { noun: 'EQUI', count: 1, units: [{ refno: 'e1', noun: 'EQUI', name: null, count: 1, min_distance: 2000, elements: [{ refno: 'n1', noun: 'NOZZ', distance: 2000 }] }] },
            ],
            others: { count: 0, by_noun: [] },
          },
        ],
      },
      {
        refno: 'r2',
        room_num: 'R143',
        name: null,
        count: 1,
        specs: [
          {
            spec_value: 3,
            count: 1,
            unit_types: [{ noun: 'BRAN', count: 1, units: [{ refno: 'b1', noun: 'BRAN', name: '/Copy-of-100-B-1-VERY-LONG-BRANCH-NAME', count: 1, min_distance: 5000, elements: [{ refno: 'x1', noun: 'ELBO', distance: 5000, shared_rooms: 2 }] }] }],
            others: { count: 0, by_noun: [] },
          },
        ],
      },
    ],
    ...overrides,
  };
}

function item(refno: string, overrides: Partial<SpatialQueryResultItem> = {}): SpatialQueryResultItem {
  return {
    refno,
    noun: 'TUBI',
    specValue: 3,
    specName: '仪表系统',
    dbnum: 7997,
    distance: 210,
    loaded: true,
    visible: true,
    matchedBy: 'server-spatial-index',
    name: null,
    position: null,
    bbox: null,
    sourceModel: null,
    ...overrides,
  };
}

type Emitted = {
  selectRoom: string[];
  focus: SpatialQueryResultItem[][];
  toggleVisible: SpatialQueryResultItem[][];
  load: [string[], string][];
  showOnly: string[][][];
  isolate: string[][][];
  expand: unknown[][];
  focusTube: [SpatialTreeUnitNode, SpatialTreeTubeNode][];
  toggleTubeVisible: [SpatialTreeUnitNode, SpatialTreeTubeNode][];
};

let unmountCurrent: (() => void) | null = null;

function mountTree(options: {
  tree?: SpatialTreeResult;
  resumeExpansion?: SpatialTreeExpansion;
  items?: SpatialQueryResultItem[];
  activeRefno?: string | null;
  leafErrors?: ReadonlyMap<string, string>;
  busy?: boolean;
  /** 直段行眼睛的状态桩（逐段眼睛，T4）：不给时组件读 DTX 加载链的运行时索引（测试里空表 → 全部「未装进场景」） */
  tubeSegmentHidden?: (key: string) => boolean;
  tubeSegmentLoaded?: (key: string) => boolean;
} = {}) {
  const emitted: Emitted = { selectRoom: [], focus: [], toggleVisible: [], load: [], showOnly: [], isolate: [], expand: [], focusTube: [], toggleTubeVisible: [] };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({
    render: () => h(SpatialResultTree, {
      tree: options.tree ?? tree(),
      resumeExpansion: options.resumeExpansion,
      items: options.items ?? [],
      activeRefno: options.activeRefno ?? null,
      busy: options.busy ?? false,
      leafErrors: options.leafErrors,
      ...(options.tubeSegmentHidden ? { tubeSegmentHidden: options.tubeSegmentHidden } : {}),
      ...(options.tubeSegmentLoaded ? { tubeSegmentLoaded: options.tubeSegmentLoaded } : {}),
      onSelectRoom: (id: string) => emitted.selectRoom.push(id),
      onFocus: (value: SpatialQueryResultItem) => emitted.focus.push([value]),
      onToggleVisible: (value: SpatialQueryResultItem) => emitted.toggleVisible.push([value]),
      onLoad: (refnos: string[], label: string) => emitted.load.push([refnos, label]),
      onShowOnly: (refnos: string[]) => emitted.showOnly.push([refnos]),
      onIsolate: (refnos: string[]) => emitted.isolate.push([refnos]),
      onExpand: (selector: unknown) => emitted.expand.push([selector]),
      onFocusTube: (unit: SpatialTreeUnitNode, tube: SpatialTreeTubeNode) => emitted.focusTube.push([unit, tube]),
      onToggleTubeVisible: (unit: SpatialTreeUnitNode, tube: SpatialTreeTubeNode) => emitted.toggleTubeVisible.push([unit, tube]),
    }),
  });
  app.mount(host);
  unmountCurrent = () => {
    app.unmount();
    host.remove();
    unmountCurrent = null;
  };
  return { host, emitted };
}

afterEach(() => {
  unmountCurrent?.();
  vi.restoreAllMocks();
});

const q = (root: ParentNode, testid: string) => Array.from(root.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`));
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('SpatialResultTree（ADR 0068 房间层级树）', () => {
  it('五层各一行，房间 / 专业 / 单元类型缺省展开、单元与其他构件收起；计数贴在每行', () => {
    const { host } = mountTree();

    const rooms = q(host, 'spatial-tree-room');
    expect(rooms.map((el) => el.dataset.roomRefno)).toEqual(['r1', 'r2']);

    const r1 = rooms[0]!;
    expect(q(r1, 'spatial-tree-spec').map((el) => el.dataset.specValue)).toEqual(['0', '3']);
    expect(q(r1, 'spatial-tree-unit-type').map((el) => el.dataset.noun)).toEqual(['BRAN', 'EQUI']);
    expect(q(r1, 'spatial-tree-unit').map((el) => el.dataset.refno)).toEqual(['b1', 'e1']);
    expect(q(r1, 'spatial-tree-others')).toHaveLength(1);
    // 单元、其他构件缺省收起：叶子与 noun 组都还没画
    expect(q(r1, 'spatial-tree-leaf')).toHaveLength(0);
    expect(q(r1, 'spatial-tree-other-noun')).toHaveLength(0);

    // 每行右侧的计数：房间 4 → 专业 1 / 3 → 单元类型 2 / 1 → 单元 2 / 1 → 其他构件 1
    expect(q(r1, 'spatial-tree-count').map((el) => text(el))).toEqual(['4', '1', '1', '3', '2', '2', '1', '1']);
    expect(q(rooms[1]!, 'spatial-tree-count').map((el) => text(el))).toEqual(['1', '1', '1', '1']);
  });

  it('行上只放主标识，名字 / refno / 说明 / 构件数进 title；短尾巴（距离、N 个单元）不参与截断', () => {
    const { host } = mountTree();
    const r1 = q(host, 'spatial-tree-room')[0]!;

    // 房间行：只显房号，名字 / refno / 数量在 title
    const roomTitle = r1.querySelector<HTMLElement>('[title*="R432"]')!;
    expect(text(roomTitle)).toBe('R432');
    expect(roomTitle.title).toBe('R432 · /1RX-RM04-R432-A-VERY-LONG-ROOM-NAME · r1 · 4 个构件');
    // 没名字的房间：title 里也没有空段
    const r2Title = q(host, 'spatial-tree-room')[1]!.querySelector<HTMLElement>('[title*="R143"]')!;
    expect(r2Title.title).toBe('R143 · r2 · 1 个构件');

    // 专业行
    const specTitles = q(r1, 'spatial-tree-spec').map((el) => el.querySelector<HTMLElement>('[title*="专业"]')!.title);
    expect(specTitles[0]).toMatch(/· 专业 0$/);
    expect(specTitles[1]).toMatch(/· 专业 3$/);

    // 单元类型行：noun 是可截段，「· 1 个单元」是短尾巴
    const bran = q(r1, 'spatial-tree-unit-type')[0]!;
    const branRow = bran.querySelector<HTMLElement>('[title^="BRAN"]')!;
    expect(branRow.title).toBe('BRAN · 1 个单元 · 2 个构件');
    const [branNoun, branTail] = Array.from(branRow.children) as [HTMLElement, HTMLElement];
    expect(text(branNoun)).toBe('管道分支');
    expect(branNoun.className).toContain('truncate');
    expect(text(branTail)).toBe('1 个单元');
    expect(branTail.className).toContain('shrink-0');

    // 单元行：名字上行、refno 进 title；距离 shrink-0
    const b1 = q(r1, 'spatial-tree-unit')[0]!;
    const b1Row = b1.querySelector<HTMLElement>('[title*="b1"]')!;
    expect(b1Row.title).toBe('/Copy-of-100-B-1-VERY-LONG-BRANCH-NAME · BRAN b1 · 最近 0.21 m · 2 个构件');
    const [b1Name, b1Distance] = Array.from(b1Row.children) as [HTMLElement, HTMLElement];
    expect(text(b1Name)).toBe('/Copy-of-100-B-1-VERY-LONG-BRANCH-NAME');
    expect(b1Name.className).toContain('truncate');
    expect(text(b1Distance)).toBe('0.21 m');
    expect(b1Distance.className).toContain('shrink-0');
    // 没名字的单元：行上是 refno，title 不带空段
    const e1Row = q(r1, 'spatial-tree-unit')[1]!.querySelector<HTMLElement>('[title*="e1"]')!;
    expect(text(e1Row.children[0]!)).toBe('e1');
    expect(e1Row.title).toBe('EQUI e1 · 最近 2.00 m · 1 个构件');

    // 其他构件行：四个字，说明进 title
    const others = q(r1, 'spatial-tree-others')[0]!;
    const othersRow = others.querySelector<HTMLElement>('[title^="未归入交付单元"]')!;
    expect(text(othersRow)).toBe('其他构件');
    expect(othersRow.title).toBe('未归入交付单元，按构件类型分组 · 1 个');
  });

  it('操作可用独立按钮打开，Escape 关闭并把焦点还给触发按钮，不影响节点展开', async () => {
    const { host } = mountTree();
    const trigger = q(host, 'spatial-tree-more')[0]!;
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(q(host, 'spatial-tree-node-actions')).toHaveLength(0);
    trigger.click();
    await nextTick();
    const actions = q(host, 'spatial-tree-node-actions')[0]!;
    expect(trigger.getAttribute('aria-controls')).toBe(actions.id);
    q(actions, 'spatial-tree-node-load')[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(document.activeElement).toBe(trigger);
    expect(q(host, 'spatial-tree-node-actions')).toHaveLength(0);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(q(host, 'spatial-tree-toggle')[0]?.getAttribute('aria-expanded')).toBe('true');
  });

  it('仅范围相交的房间支持搜索与查看房间属性，没有空展开或构件操作', async () => {
    const t = tree({ room_intersections: 'complete' });
    t.rooms.push({ refno: '123_19', room_num: 'R19', name: '泵间', intersects_range: true, count: 0, specs: [] });
    const { host, emitted } = mountTree({ tree: t });
    expect(q(host, 'spatial-tree-room')).toHaveLength(3);
    const only = q(host, 'spatial-tree-intersection-filter')[0] as HTMLInputElement;
    expect(only.checked).toBe(false);
    only.click();
    await nextTick();
    expect(q(host, 'spatial-tree-room').map(r => r.dataset.roomRefno)).toEqual(['123_19']);
    expect(q(host, 'spatial-tree-fold')).toHaveLength(0);
    only.click();
    await nextTick();
    expect(q(host, 'spatial-tree-room')).toHaveLength(3);
    const search = q(host, 'spatial-tree-search')[0] as HTMLInputElement;
    for (const value of ['R19', '泵间', '123_19', '123/19', '=123/19']) {
      search.value = value;
      search.dispatchEvent(new Event('input'));
      await nextTick();
      expect(q(host, 'spatial-tree-room')).toHaveLength(1);
      expect(q(host, 'spatial-tree-intersection')[0]?.textContent).toContain('仅范围相交');
      expect(q(host, 'spatial-tree-more')).toHaveLength(0);
      expect(q(host, 'spatial-tree-toggle')).toHaveLength(0);
      expect(q(host, 'spatial-tree-fold')).toHaveLength(0);
      expect(q(host, 'spatial-tree-spec')).toHaveLength(0);
    }
    q(host, 'spatial-tree-intersection')[0]!.click();
    expect(emitted.selectRoom).toEqual(['123_19']);
  });

  it('只有相交房间时不显示无构件空态，不凭空添加层级', () => {
    const t = tree({ room_intersections: 'complete', total_count: 0, leaf_count: 0,
      rooms: [{ refno: 'r3', room_num: 'R3', name: null, count: 0, specs: [], intersects_range: true }] });
    const { host } = mountTree({ tree: t });
    expect(host.textContent).toContain('R3');
    expect(host.textContent).not.toContain('未找到构件');
    expect(q(host, 'spatial-tree-intersection-filter')).toHaveLength(0);
    expect(q(host, 'spatial-tree-more')).toHaveLength(0);
    expect(q(host, 'spatial-tree-unit')).toHaveLength(0);
  });

  it('按命中数排列真实房间，未归属置后，大结果先展开一间，搜索和收起只改变显示', async () => {
    const t = tree();
    const a = t.rooms[0]!;
    t.rooms.unshift({ ...a, refno: 'unassigned', room_num: '未归属房间', name: null, count: 100 });
    t.rooms.push({ ...a, refno: 'r3', room_num: 'R003', count: 8 }, { ...a, refno: 'r4', room_num: 'R004', count: 0 });
    const { host } = mountTree({ tree: t });
    const roomIds = () => q(host, 'spatial-tree-room').map((room) => room.dataset.roomRefno);
    expect(roomIds()).toEqual(['r3', 'r1', 'r2', 'unassigned']);
    expect(q(host, 'spatial-tree-unit')).toHaveLength(2);
    const search = q(host, 'spatial-tree-search')[0] as HTMLInputElement;
    search.value = 'r143';
    search.dispatchEvent(new Event('input'));
    await nextTick();
    expect(roomIds()).toEqual(['r2']);
    expect(q(host, 'spatial-tree-unit')).toHaveLength(1);
    q(host, 'spatial-tree-fold')[0]!.click();
    await nextTick();
    expect(q(host, 'spatial-tree-unit')).toHaveLength(0);
    expect(t.rooms).toHaveLength(5);
  });

  it('动作：加载 / 仅显示 / 隔离按节点下的 refno 集合发出；加载带节点标签', async () => {
    const { host, emitted } = mountTree();
    const r1 = q(host, 'spatial-tree-room')[0]!;

    q(r1, 'spatial-tree-more')[0]!.click();
    await nextTick();
    q(r1, 'spatial-tree-node-load')[0]!.click();
    expect(emitted.load).toEqual([[['p1', 't1', 'x1', 'n1'], '房间 R432']]);

    // 专业 3 的「仅显示」
    const spec3 = q(r1, 'spatial-tree-spec')[1]!;
    q(spec3, 'spatial-tree-more')[0]!.click();
    await nextTick();
    q(spec3, 'spatial-tree-node-show-only')[0]!.click();
    expect(emitted.showOnly).toEqual([[['t1', 'x1', 'n1']]]);

    // 单元 b1 的「隔离」
    const b1 = q(r1, 'spatial-tree-unit')[0]!;
    q(b1, 'spatial-tree-more')[0]!.click();
    await nextTick();
    q(b1, 'spatial-tree-node-isolate')[0]!.click();
    expect(emitted.isolate).toEqual([[['t1', 'x1']]]);

    // 操作反馈用中文，加载的构件编号和分组代码不变
    const equi = q(r1, 'spatial-tree-unit-type')[1]!;
    q(equi, 'spatial-tree-more')[0]!.click();
    await nextTick();
    q(equi, 'spatial-tree-node-load')[0]!.click();
    expect(equi.dataset.noun).toBe('EQUI');
    expect(emitted.load[1]).toEqual([['n1'], '设备']);
  });

  it('展开单元出叶子：refno 是唯一可截段、noun / 距离 shrink-0，title 带 refno · noun · 距离（· 跨 N 房）（· 未加载）；点行定位、眼睛切显隐', async () => {
    const { host, emitted } = mountTree({ items: [item('t1', { name: '/T1', visible: false })], activeRefno: 't1' });
    const r1 = q(host, 'spatial-tree-room')[0]!;
    const b1 = q(r1, 'spatial-tree-unit')[0]!;

    q(b1, 'spatial-tree-toggle')[0]!.click();
    await nextTick();

    expect(q(b1, 'spatial-tree-unit-refno')[0]?.textContent).toBe('b1');
    const leaves = q(b1, 'spatial-tree-leaf');
    expect(leaves.map((el) => el.dataset.refno)).toEqual(['t1', 'x1']);
    // 叶子已内联：不发 expand
    expect(emitted.expand).toEqual([]);

    const t1Button = leaves[0]!.querySelector<HTMLButtonElement>('button[title]')!;
    expect(t1Button.title).toBe('t1 · TUBI · 0.21 m · /T1');
    expect(t1Button.className).toContain('text-foreground');
    const [t1Refno, t1Noun, t1Distance] = Array.from(t1Button.children) as [HTMLElement, HTMLElement, HTMLElement];
    expect(text(t1Refno)).toBe('t1');
    expect(t1Refno.className).toContain('truncate');
    expect(t1Noun.className).toContain('shrink-0');
    expect(t1Distance.className).toContain('shrink-0');
    expect(leaves[0]!.className).toContain('bg-brand-subtle');

    // x1 不在 store 里：灰字、title 带「未加载」与「跨 2 房」，行尾有跨房小标
    const x1Button = leaves[1]!.querySelector<HTMLButtonElement>('button[title]')!;
    expect(x1Button.title).toBe('x1 · ELBO · 5.00 m · 跨 2 房 · 未加载');
    expect(x1Button.className).toContain('text-muted-foreground');
    expect(text(q(leaves[1]!, 'spatial-tree-shared')[0])).toBe('跨 2 房');
    expect(q(leaves[0]!, 'spatial-tree-shared')).toHaveLength(0);

    t1Button.click();
    expect(emitted.focus).toHaveLength(1);
    expect(emitted.focus[0]![0]!.refno).toBe('t1');

    const eye = q(leaves[0]!, 'spatial-tree-leaf-visibility')[0]!;
    expect(eye.title).toBe('显示');
    eye.click();
    expect(emitted.toggleVisible).toHaveLength(1);
    expect(emitted.toggleVisible[0]![0]!.refno).toBe('t1');

    expect(q(leaves[1]!, 'spatial-tree-leaf-visibility')).toHaveLength(0);
    expect(q(leaves[1]!, 'spatial-tree-leaf-locate')[0]?.title).toBe('加载并定位');
    // 不在 store 里的叶子合成最小项定位
    x1Button.click();
    expect(emitted.focus[1]![0]).toMatchObject({ refno: 'x1', noun: 'ELBO', loaded: false, distance: 5000 });
  });

  it('重查后只展开之前点击的房间路径，跨房单元不重复请求', () => {
    const { host, emitted } = mountTree({ resumeExpansion: { roomRefno: 'r2', specValue: 3, selector: { unit: 'b1' } } });
    const rooms = q(host, 'spatial-tree-room');
    expect(q(rooms[0]!, 'spatial-tree-leaf')).toHaveLength(0);
    expect(q(rooms[1]!, 'spatial-tree-leaf')).toHaveLength(1);
    expect(emitted.expand).toEqual([]);
  });

  it('重查后恢复其他构件的类型路径', () => {
    const { host } = mountTree({ resumeExpansion: { roomRefno: 'r1', specValue: 0, selector: { otherNoun: 'PANE' } } });
    expect(q(host, 'spatial-tree-other-noun')).toHaveLength(1);
    expect(q(host, 'spatial-tree-leaf')).toHaveLength(1);
  });

  it('叶子未内联（服务端超上限）：单元第一次展开发 expand 且只发一次、显示「取构件中…」；高层动作不可点并给原因', async () => {
    const capped = tree({ leaves_inline: false, leaf_count: 9000 });
    for (const room of capped.rooms) {
      for (const spec of room.specs) {
        for (const group of spec.unit_types) for (const unit of group.units) unit.elements = undefined;
        for (const group of spec.others.by_noun) group.elements = undefined;
      }
    }
    const { host, emitted } = mountTree({ tree: capped });
    const r1 = q(host, 'spatial-tree-room')[0]!;

    // 房间行的动作：不可点，title 说明要先展开
    q(r1, 'spatial-tree-more')[0]!.click();
    await nextTick();
    const roomLoad = q(r1, 'spatial-tree-node-load')[0] as HTMLButtonElement;
    expect(roomLoad.disabled).toBe(true);
    expect(roomLoad.title).toBe('请先展开单元或构件类型');

    const b1 = q(r1, 'spatial-tree-unit')[0]!;
    q(b1, 'spatial-tree-more')[0]!.click();
    await nextTick();
    const b1Load = q(b1, 'spatial-tree-node-load')[0] as HTMLButtonElement;
    expect(b1Load.disabled).toBe(true);
    expect(b1Load.title).toBe('请先展开此组');

    const toggle = q(b1, 'spatial-tree-toggle')[0]!;
    toggle.click();
    await nextTick();
    expect(emitted.expand).toEqual([[{ unit: 'b1' }]]);
    expect(q(b1, 'spatial-tree-leaves-pending')).toHaveLength(1);

    // 收起再展开不重复请求
    toggle.click();
    await nextTick();
    toggle.click();
    await nextTick();
    expect(emitted.expand).toHaveLength(1);

    // 其他构件 → noun 组展开走 other_noun 选择器
    const others = q(r1, 'spatial-tree-others')[0]!;
    q(others, 'spatial-tree-toggle')[0]!.click();
    await nextTick();
    const pane = q(others, 'spatial-tree-other-noun')[0]!;
    q(pane, 'spatial-tree-toggle')[0]!.click();
    await nextTick();
    expect(emitted.expand[1]).toEqual([{ otherNoun: 'PANE' }]);
  });

  it('展开失败在原位显示重试，重新展开失败的单元也可重试', async () => {
    const capped = tree({ leaves_inline: false });
    const unit = capped.rooms[0]!.specs[1]!.unit_types[0]!.units[0]!;
    delete unit.elements;
    const { host, emitted } = mountTree({ tree: capped, leafErrors: new Map([['unit:b1', '读取中断']]) });
    const el = q(host, 'spatial-tree-unit')[0]!;
    const toggle = q(el, 'spatial-tree-toggle')[0]!;
    toggle.click();
    await nextTick();
    expect(el.textContent).toContain('读取中断');
    q(el, 'spatial-tree-retry')[0]!.click();
    expect(emitted.expand).toHaveLength(2);
    toggle.click();
    await nextTick();
    toggle.click();
    await nextTick();
    expect(emitted.expand).toHaveLength(3);
  });

  it('仅余直管时每层说明段数，仍可展开定位，不提供空构件动作', async () => {
    const filtered = tree({ total_count: 0, total_tube_count: 1, leaf_count: 1 });
    const room = filtered.rooms[0]!;
    const spec = room.specs[1]!;
    const type = spec.unit_types[0]!;
    const unit = type.units[0]!;
    filtered.rooms = [room];
    room.specs = [spec];
    spec.unit_types = [type];
    spec.others = { by_noun: [], count: 0 };
    unit.elements = [];
    unit.tubes = [{ ordinal: 0, from: 't1', to: 'x1', from_noun: 'TUBI', to_noun: 'ELBO',
      distance: 8, length: 275, aabb: { min: [0, 0, 0], max: [1, 1, 1] }, invalid: false }];
    room.count = spec.count = type.count = unit.count = 0;
    room.tube_count = spec.tube_count = type.tube_count = unit.tube_count = 1;
    const { host, emitted } = mountTree({ tree: filtered });
    const toggles = q(host, 'spatial-tree-toggle');
    expect(toggles).toHaveLength(4);
    for (const toggle of toggles) {
      expect(toggle.getAttribute('aria-label')).toContain('1 段直管');
      expect(text(q(toggle, 'spatial-tree-count')[0])).toBe('1 段直管');
    }
    expect(q(host, 'spatial-tree-more')).toHaveLength(0);
    toggles[3]!.click();
    await nextTick();
    expect(q(host, 'spatial-tree-leaf')).toHaveLength(0);
    expect(q(host, 'spatial-tree-leaves-pending')).toHaveLength(0);
    expect(q(host, 'spatial-tree-tube-row')).toHaveLength(1);
    q(host, 'spatial-tree-tube-locate')[0]!.click();
    expect(emitted.focusTube).toHaveLength(1);
  });

  it('直段行（方案 B）：BRAN 单元展开后构件行之后列直段——「直管 · A → B · 长度」、无效小标、跨房小标；单元行尾「N 段直管」、各层 title 带「· M 段直管」；点行 / 箭头发 focusTube；老服务端没给就一切照旧', async () => {
    const withTubes = tree({ total_tube_count: 3 });
    const r1 = withTubes.rooms[0]!;
    r1.tube_count = 3;
    r1.specs[1]!.tube_count = 3;
    r1.specs[1]!.unit_types[0]!.tube_count = 3;
    r1.specs[1]!.unit_types[1]!.tube_count = 0;
    r1.specs[1]!.unit_types[1]!.units[0]!.tube_count = 0;
    const b1 = r1.specs[1]!.unit_types[0]!.units[0]!;
    b1.tube_count = 3;
    const seg = (from: string, to: string, ordinal: number, extra: Partial<SpatialTreeTubeNode> = {}): SpatialTreeTubeNode => ({
      ordinal, from, to, from_noun: from === 'b1' ? 'BRAN' : 'TUBI', to_noun: 'ELBO', distance: 210, length: 141.5,
      aabb: { min: [0, 0, 0], max: [1, 1, 1] }, invalid: false, ...extra,
    });
    b1.tubes = [seg('b1', 't1', 0), seg('t1', 'x1', 0, { shared_rooms: 2, length: 2500 }), seg('t1', 'x1', 1, { invalid: true })];

    const { host, emitted } = mountTree({ tree: withTubes });
    const roomEl = q(host, 'spatial-tree-room')[0]!;
    expect(roomEl.querySelector<HTMLElement>('[title]')!.title).toContain('4 个构件 · 3 段直管');
    const b1El = q(roomEl, 'spatial-tree-unit')[0]!;
    expect(text(q(b1El, 'spatial-tree-tube-count')[0])).toBe('3 段直管');
    expect(b1El.querySelector<HTMLElement>('[title]')!.title).toContain('2 个构件 · 3 段直管');
    // EQUI 单元 tube_count=0：不画尾巴，title 仍说 0 段
    const e1El = q(roomEl, 'spatial-tree-unit')[1]!;
    expect(q(e1El, 'spatial-tree-tube-count')).toHaveLength(0);
    expect(e1El.querySelector<HTMLElement>('[title]')!.title).toContain('1 个构件 · 0 段直管');
    // 收起时不画
    expect(q(b1El, 'spatial-tree-tube-row')).toHaveLength(0);

    q(b1El, 'spatial-tree-toggle')[0]!.click();
    await nextTick();
    const leaves = q(b1El, 'spatial-tree-leaf');
    const rows = q(b1El, 'spatial-tree-tube-row');
    expect(rows).toHaveLength(3);
    expect(rows.map((el) => el.dataset.tubeKey)).toEqual(['b1#b1-t1#0', 'b1#t1-x1#0', 'b1#t1-x1#1']);
    // 构件行在前、直段行在后
    expect(leaves[1]!.compareDocumentPosition(rows[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const firstButton = rows[0]!.querySelector<HTMLButtonElement>('button[title]')!;
    const [mark, label, length] = Array.from(firstButton.children) as [HTMLElement, HTMLElement, HTMLElement];
    expect([text(mark), text(label), text(length)]).toEqual(['直管', '管道分支 → 弯头', '142 mm']);
    expect(label.className, '两端 noun 是唯一可截段').toContain('truncate');
    expect(mark.className).toContain('shrink-0');
    expect(length.className).toContain('shrink-0');
    expect(firstButton.title).toBe('直管 管道分支 → 弯头 · 142 mm · 距 0.21 m · b1 → t1');
    expect(text(q(rows[1]!, 'spatial-tree-shared')[0])).toBe('跨 2 房');
    expect(text(rows[1]!.querySelector('button[title]'))).toContain('2.5 m');
    expect(q(rows[2]!, 'spatial-tree-tube-invalid')).toHaveLength(1);
    expect(rows[2]!.dataset.invalid).toBe('true');
    expect(rows[2]!.querySelector<HTMLButtonElement>('button[title]')!.title).toContain('第 2 段 · 无效直管');
    // 直段行的眼睛是自己的一颗（逐段，T4），不是构件行那颗；没装进场景时画淡、title 说先加载
    expect(q(rows[0]!, 'spatial-tree-leaf-visibility')).toHaveLength(0);
    const eye0 = q(rows[0]!, 'spatial-tree-tube-visibility')[0] as HTMLButtonElement;
    expect(eye0.title).toContain('请先加载所属管道');
    expect(rows[0]!.dataset.tubeLoaded).toBe('false');
    expect(rows[0]!.dataset.tubeHidden).toBeUndefined();

    rows[0]!.querySelector<HTMLButtonElement>('button[title]')!.click();
    q(rows[2]!, 'spatial-tree-tube-locate')[0]!.click();
    expect(emitted.focusTube).toHaveLength(2);
    expect(emitted.focusTube[0]![0].refno).toBe('b1');
    expect(emitted.focusTube[0]![1]).toMatchObject({ from: 'b1', to: 't1', ordinal: 0 });
    expect(emitted.focusTube[1]![1]).toMatchObject({ ordinal: 1, invalid: true });
    expect(emitted.focus, '直段行不走构件的 focus').toHaveLength(0);
    // 眼睛发 toggleTubeVisible（没装进来也发——由 store 决定提示先加载），不走构件的 toggleVisible、不触发 focusTube
    eye0.click();
    expect(emitted.toggleTubeVisible).toHaveLength(1);
    expect(emitted.toggleTubeVisible[0]![0].refno).toBe('b1');
    expect(emitted.toggleTubeVisible[0]![1]).toMatchObject({ from: 'b1', to: 't1', ordinal: 0 });
    expect(emitted.toggleVisible).toHaveLength(0);
    expect(emitted.focusTube).toHaveLength(2);
    unmountCurrent?.();

    // 逐段眼睛的三态（状态桩）：装进来且可见 → 亮眼睛「仅隐藏此段」；被单独藏起来 → 暗眼睛「显示这段直管」+ data-tube-hidden，行文字变灰
    const hidden = new Set(['b1#t1-x1#0']);
    const loaded = new Set(['b1#b1-t1#0', 'b1#t1-x1#0']);
    const staged = mountTree({ tree: withTubes, tubeSegmentHidden: (key) => hidden.has(key), tubeSegmentLoaded: (key) => loaded.has(key) });
    const stagedUnit = q(q(staged.host, 'spatial-tree-room')[0]!, 'spatial-tree-unit')[0]!;
    q(stagedUnit, 'spatial-tree-toggle')[0]!.click();
    await nextTick();
    const stagedRows = q(stagedUnit, 'spatial-tree-tube-row');
    expect(stagedRows.map((el) => [el.dataset.tubeLoaded, el.dataset.tubeHidden ?? null])).toEqual([['true', null], ['true', 'true'], ['false', null]]);
    expect((q(stagedRows[0]!, 'spatial-tree-tube-visibility')[0] as HTMLButtonElement).title).toContain('仅隐藏此段');
    expect((q(stagedRows[1]!, 'spatial-tree-tube-visibility')[0] as HTMLButtonElement).title).toBe('显示这段直管');
    expect(stagedRows[1]!.querySelector<HTMLButtonElement>('button[title]')!.className).toContain('text-muted-foreground');
    expect(stagedRows[0]!.querySelector<HTMLButtonElement>('button[title]')!.className).not.toContain('text-muted-foreground');
    unmountCurrent?.();

    // 老服务端：没有 tube_count / tubes——尾巴、直段行都没有，title 只说构件数
    const legacy = mountTree();
    const legacyUnit = q(legacy.host, 'spatial-tree-unit')[0]!;
    expect(q(legacyUnit, 'spatial-tree-tube-count')).toHaveLength(0);
    expect(legacyUnit.querySelector<HTMLElement>('[title]')!.title).toContain('2 个构件');
    expect(legacyUnit.querySelector<HTMLElement>('[title]')!.title).not.toContain('直管');
    q(legacyUnit, 'spatial-tree-toggle')[0]!.click();
    await nextTick();
    expect(q(legacyUnit, 'spatial-tree-tube-row')).toHaveLength(0);
    expect(q(legacyUnit, 'spatial-tree-tubes')).toHaveLength(0);
  });

  it('busy 时动作按钮全部禁用；没有房间命中时给一句空态', async () => {
    const { host } = mountTree({ busy: true });
    q(host, 'spatial-tree-more')[0]!.click();
    await nextTick();
    const buttons = [
      ...q(host, 'spatial-tree-node-load'),
      ...q(host, 'spatial-tree-node-show-only'),
      ...q(host, 'spatial-tree-node-isolate'),
    ] as HTMLButtonElement[];
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((button) => button.disabled)).toBe(true);
    unmountCurrent?.();

    const empty = mountTree({ tree: tree({ rooms: [], total_count: 0, leaf_count: 0 }) });
    expect(text(q(empty.host, 'spatial-tree')[0])).toContain('未找到构件。');
    expect(q(empty.host, 'spatial-tree-room')).toHaveLength(0);
  });
});
