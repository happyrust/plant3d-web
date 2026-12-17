/**
 * 测量命令条 Snap 目标名（E3D `Snap :VALVE` 口径）。
 *
 * 数据优先级（r5 §3）：
 *   sourceInfo.label（P-Point #n / Item 原点 …）
 *   → 元素类型 noun（按 refno 查 model-tree，本模块带缓存）
 *   → formatPdmsRef(refno) 兜底（不再裸显 o:<refno>:<idx>）。
 */
import { ref } from 'vue';

import { formatPdmsRef } from '@/utils/pdmsRefno';
import { nounLabel } from '@/utils/propertyDisplay';

export type MeasurementSnapLabelInput = {
  label?: string | null;
  noun?: string | null;
  refno?: string | null;
};

/**
 * 组合 Snap 目标显示名：`VALVE 100-A` / `VALVE 24381/145018` / `P-Point #3`。
 * 全部缺失时返回空字符串，由调用方决定回落文案。
 */
export function formatMeasurementSnapLabel(input: MeasurementSnapLabelInput): string {
  const label = input.label?.trim() ?? '';
  const noun = input.noun?.trim() ?? '';
  const refnoText = formatPdmsRef(input.refno ?? null);
  if (noun && label) return `${noun} ${label}`;
  if (noun) return refnoText ? `${noun} ${refnoText}` : noun;
  if (label) return label;
  return refnoText;
}

// 只识别测量系统生成的整段标记，保留工程名称、编号和原始记录。
const pointLabels = new Map([
  ['Mesh Pick Point', '模型表面点'], ['Annotation Pick Point', '标注点'],
  ['Primitive Key Point', '几何关键点'], ['Graphics 边', '网格边'], ['Graphics 面', '网格面'],
  ['Item 原点', '构件原点'], ['P-Point', '连接点'], ['PTSET', '连接点'],
  ['Snap', '就近捕捉'], ['Mid-Point', '中点'], ['Cursor', '光标位置'],
]);

function displayToken(token: string): string {
  const text = pointLabels.get(token);
  if (text) return text;
  return token
    .replace(/^(?:P-Point|PTSET) #(\d+)$/, '连接点 $1')
    .replace(/^Item 原点 (\d+[_/]\d+)$/, '构件原点 $1')
    .replace(/^PLINE(?=$| [\w./:+-]+(?: 起点| 终点)?$)/, '型材线')
    .replace(/^Distance\[(-?\d+(?:\.\d+)?)\]$/, '定距 $1 mm')
    .replace(/^Fraction\[(\d+)\]$/, '$1 等分')
    .replace(/^Proportion\[(\d+(?:\.\d+)?)\]$/, '比例 $1')
    .replace(/^Intersection\[(\d+)\]$/, '交点 $1');
}

// 直管轴线的英文端点标记只用于追溯，提示条和记录展示构件类型及非默认捕捉方式。
const tubingAxis = /^(?:TUBI |BRAN )?轴线（(?:[A-Z0-9_]+ )?P-Point #\d+(?: → (?:[A-Z0-9_]+ )?P-Point #\d+)?）$/;

export function measurementDisplayLabel(raw?: string | null): string {
  if (!raw) return '';
  const parts = raw.split(' · ');
  const head = parts[0]!.replace(/（线）$/, '');
  if (tubingAxis.test(head) || head === 'TUBI 轴线') {
    parts[0] = '直管轴线' + parts[0]!.slice(head.length);
    if (parts[1] === 'Snap' || parts[1] === 'Snap（线）') {
      parts[0] += parts[1].slice(4);
      parts.splice(1, 1);
    }
  }
  return parts.map((part) => {
    const core = part.replace(/(?: (?:圆面|轴线|法向面|所在平面))?(?:垂足)?(?:（[点线面]）)?$/, '');
    const match = /^([A-Z][A-Z0-9_]*) (.+)$/.exec(core);
    if (match) {
      const source = displayToken(match[2]!);
      if (source !== match[2] || /^\d+[_/]\d+$/.test(source)) {
        return `${nounLabel(match[1])} ${source}${part.slice(core.length)}`;
      }
    }
    return displayToken(core) + part.slice(core.length);
  }).join(' · ');
}

const nounByRefno = new Map<string, string | null>();
const pendingNounRefnos = new Set<string>();
/** 缓存写入时自增，让 computed 在异步 noun 到达后重新求值。 */
const nounCacheRevision = ref(0);

/** 读取已缓存的元素类型；未缓存返回 null（同时触发响应式依赖）。 */
export function getCachedNounForRefno(refno: string | null | undefined): string | null {
  void nounCacheRevision.value;
  if (!refno) return null;
  return nounByRefno.get(refno) ?? null;
}

/**
 * 异步预取 refno 的元素类型（fire-and-forget，带去重）。
 * 查询失败缓存 null，避免对同一 refno 反复请求。
 * 模型数据源走动态 import：避免测量链路静态背上整套适配器。
 */
export function requestNounForRefno(refno: string | null | undefined): void {
  if (!refno || nounByRefno.has(refno) || pendingNounRefnos.has(refno)) return;
  pendingNounRefnos.add(refno);
  import('@/model-source')
    .then(({ getModelSource }) => getModelSource().tree.node(refno))
    .then((response) => {
      const noun = response?.node?.noun?.trim() || null;
      nounByRefno.set(refno, noun);
    })
    .catch(() => {
      nounByRefno.set(refno, null);
    })
    .finally(() => {
      pendingNounRefnos.delete(refno);
      nounCacheRevision.value += 1;
    });
}

/** 测试专用：清空 noun 缓存。 */
export function __resetMeasurementSnapNounCacheForTest(): void {
  nounByRefno.clear();
  pendingNounRefnos.clear();
  nounCacheRevision.value += 1;
}
