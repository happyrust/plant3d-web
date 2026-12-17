import type { GenModelV1ApiError } from '@/api/genModelV1Api';

const serviceErrors: Readonly<Record<string, string>> = {
  spatial_not_ready: '空间数据尚未就绪',
  initialization_not_ready: '模型服务正在启动',
  generation_pending: '模型正在生成',
  model_dependency_unavailable: '模型数据暂不可用',
  invalid_response: '返回数据格式有误',
  cancelled: '请求已取消',
  timeout: '请求超时',
  network: '无法连接模型服务',
  SOURCE_CHANGED: '模型正在更新',
  HISTORY_BUSY: '历史查询繁忙，请稍后重试',
  HISTORY_QUERY_TIMEOUT: '历史查询超时',
  CLIENT_TIMEOUT: '请求超时',
  SESSION_NOT_FOUND: '未找到该版本',
  REFNO_NOT_IN_CHAIN: '构件不在该版本记录中',
  UNIT_NOT_PRESENT: '该版本不存在此单元',
  NETWORK: '无法连接模型服务',
};

/** 只处理面向用户的失败提示，原始异常和响应仍供诊断使用。 */
export function modelOperationError(error: unknown, fallback = '操作失败，请稍后重试'): string {
  const value = error && typeof error === 'object' && 'message' in error ? error.message : error;
  const message = String(value ?? '').trim();
  const { code, status, abortSource } = (error ?? {}) as Partial<GenModelV1ApiError>;
  if (abortSource === 'timeout') return '请求超时';
  if (code && Object.prototype.hasOwnProperty.call(serviceErrors, code)) return serviceErrors[code]!;
  if (/timed? ?out|超时/i.test(message)) return '请求超时';
  if (/Failed to fetch|NetworkError|network (?:broken|error|unavailable)|ECONNREFUSED|ERR_CONNECTION|fetch failed|Load failed/i.test(message)) {
    return '无法连接模型服务';
  }
  if (/unknown historical query tool/i.test(message)) return '暂不支持查询历史属性';
  if (/no_model_mesh/i.test(message)) return '缺少模型网格';
  if (/missing (?:BRAN )?centerline|no centerline/i.test(message)) return '缺少管道中心线';
  if (/^\[db_meta\]/.test(message)) return message.includes('未命中') ? '未找到构件所属数据库' : '数据库信息暂不可用';
  if (/^not_found\s*\(404\)/i.test(message)) return '未找到模型数据（404）';
  if (/响应不符合契约/.test(message)) {
    return message.includes('accuracy_class') ? '净距精度信息有误' : '净距数据格式有误';
  }
  if (/[\u4e00-\u9fff]/.test(message) && !/https?:\/\/|\/api\/|gen-model|<html/i.test(message)) {
    return message.replace('不是 BRAN，不能按中心线量距', '不是管道分支，无法沿中心线测量')
      .replace(/（sesno\s+(\d+)）/gi, '（$1）').replace(/sesno\s+(\d+)/gi, '版本 $1');
  }
  const http = status || Number(message.match(/\b(?:HTTP|centerline|nearest-clearance|surface-clearance)\s+([45]\d\d)\b/i)?.[1]);
  if (http >= 500) return `模型服务异常（${http}）`;
  if (http === 404) return '未找到模型数据（404）';
  if (http === 401 || http === 403) return `无访问权限（${http}）`;
  if (http >= 400) return `请求未通过（${http}）`;
  return fallback;
}

/** 归属、房间树与筛选共用。保留简短中文原因，避免展示配置键和服务端状态码。 */
export function roomStatusMessage(status?: string, reason?: string | null): string {
  const detail = reason?.trim() ?? '';
  const readable = detail.length <= 56 && /[\u4e00-\u9fff]/.test(detail)
    && !/[a-z]{3,}|[a-z]_|_[a-z]|[=<>]|\r|\n/i.test(detail);
  switch (status) {
    case 'disabled': return '未启用房间归属计算';
    case 'unsupported': return '暂不支持房间查询';
    case 'initializing': return readable ? detail : '房间模型加载中，请稍后重试';
    case 'degraded': return readable ? detail : '部分房间数据不完整';
    case 'failed': return readable ? detail : '房间模型生成失败';
    case 'error': return readable ? detail : '无法获取房间清单';
    case 'not_computed': return readable ? detail : '尚未计算该构件的房间归属';
    default: return readable ? detail : '房间数据暂不可用';
  }
}
