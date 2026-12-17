// 仅翻译已知类型，名称、编号、自定义类型及持久化键保留原值。
const nouns = new Map<string, string>([
  ['PIPE', '管道'], ['BRAN', '管道分支'], ['TUBI', '直管'], ['EQUI', '设备'], ['NOZZ', '管嘴'],
  ['VALV', '阀门'], ['VALVE', '阀门'], ['BEND', '弯管'], ['ELBO', '弯头'], ['COUP', '管接头'], ['TEE', '三通'],
  ['CROS', '四通'], ['HANG', '支吊架'], ['FLAN', '法兰'], ['ATTA', '附件'], ['REDU', '变径管'],
  ['GASK', '垫片'], ['INST', '仪表'], ['OLET', '支管台'], ['PCOM', '管件组件'], ['FTUB', '扁管'],
  ['CAP', '管帽'], ['CTOR', '连接器'], ['FILT', '过滤器'], ['FIXING', '固定件'], ['STRU', '结构'],
  ['COLU', '柱'], ['COLUMN', '柱'], ['BEAM', '梁'], ['SLAB', '楼板'], ['GENSEC', '通用型材'], ['GWALL', '通用墙'],
  ['SCTN', '型钢'], ['WALL', '墙体'], ['STWALL', '钢墙'], ['FLOOR', '楼板'], ['PANE', '面板'],
  ['BOX', '箱体'], ['CYLI', '圆柱'], ['DISH', '封头'], ['SLCY', '斜圆柱'], ['CONE', '锥体'],
  ['PYRA', '棱锥'], ['POHE', '多面体'], ['SITE', '站点'], ['ZONE', '区域'], ['UNKNOWN', '未知类型'],
  ['GPWL', '分组世界'], ['GPSET', '分组'], ['GPITEM', '引用项'], ['SCOSEL', '分组规则'],
  ['HVAC', '暖通'], ['SUPP', '支架'], ['SUPPO', '支架'], ['FRMW', '框架'], ['FITT', '管件'], ['CATE', '类别'],
]);

export function nounLabel(noun: string | null | undefined): string {
  return noun ? nouns.get(noun.toUpperCase()) ?? noun : '';
}

/** 属性名只在展示时翻译。自定义属性、模型名称和未知代码保留原文。 */
const labels = new Map<string, string>([
  ['NAME', '名称'], ['REFNO', '构件编号'], ['TYPE', '类型'], ['OWNER', '所属对象'],
  ['LOCK', '已锁定'], ['BUIL', '已建造'], ['BUILT', '已建造'], ['SHOP', '车间预制'],
  ['PURP', '用途'], ['PURPOSE', '用途'], ['DESC', '描述'], ['DESCRIPTION', '描述'],
  ['FUNC', '功能'], ['FUNCTION', '功能'], ['DBREF', '数据库引用'],
  ['POS', '位置'], ['POSITION', '位置'], ['ORI', '朝向'], ['ORIENTATION', '朝向'],
  ['DIR', '方向'], ['DIRECTION', '方向'], ['ANGL', '角度'], ['ANGLE', '角度'],
  ['LENG', '长度'], ['LENGTH', '长度'], ['HEIG', '高度'], ['HEIGHT', '高度'], ['WIDT', '宽度'], ['WIDTH', '宽度'],
  ['BORE', '公称通径'], ['DIAM', '直径'], ['DIAMETER', '直径'], ['RADI', '半径'], ['RADIUS', '半径'],
  ['THIC', '厚度'], ['THICKNESS', '厚度'], ['DEPT', '深度'], ['DEPTH', '深度'],
  ['TEMP', '温度'], ['PRES', '压力'], ['ISPE', '保温等级'], ['PSPE', '管道等级'],
  ['STYP', '子类型'], ['SPEC', '规格'], ['SPRE', '规格引用'], ['CATR', '目录引用'],
]);

export function propertyLabel(key: string): string {
  return labels.get(key.toUpperCase()) ?? key;
}

const flags = new Set(['LOCK', 'SHOP', 'BUIL', 'BUILT']);

export function propertyValue(key: string, value: unknown): string {
  if (value == null || value === '') return '—';
  if (typeof value === 'string' && key.toUpperCase() === 'TYPE') return nounLabel(value);
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'string' && flags.has(key.toUpperCase())) {
    if (/^true$/i.test(value)) return '是';
    if (/^false$/i.test(value)) return '否';
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value) ?? '—';
    } catch {
      return String(value);
    }
  }
  return String(value);
}
