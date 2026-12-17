import { describe, expect, it } from 'vitest';

import { modelOperationError, roomStatusMessage } from './modelOperationError';

describe('模型操作提示', () => {
  it.each([
    ['Failed to fetch', '无法连接模型服务'],
    ['HTTP 503 Service Unavailable', '模型服务异常（503）'],
    ['centerline 404', '未找到模型数据（404）'],
    ['not_found: no_model_mesh', '缺少模型网格'],
    ['not_found (404): no_model_mesh', '缺少模型网格'],
    ['读取失败 gen-model 服务', '请重新选择'],
    ['missing BRAN centerline data', '缺少管道中心线'],
    ['operation timed out', '请求超时'],
    ['构件 24381/1001 不存在', '构件 24381/1001 不存在'],
    ['[db_meta] 未命中 ref0=123', '未找到构件所属数据库'],
    ['[db_meta] 未加载', '数据库信息暂不可用'],
    ['invalid input', '请重新选择'],
  ])('显示 %s 时给出可读原因', (message, expected) => {
    expect(modelOperationError(new Error(message), '请重新选择')).toBe(expected);
  });

  it('优先使用错误码，隐藏请求路径，并区分取消与超时', () => {
    const error = Object.assign(new Error('gen-model 请求失败 GET /api/spatial'), { status: 503 });
    expect(modelOperationError(error)).toBe('模型服务异常（503）');
    expect(modelOperationError(Object.assign(error, { code: 'spatial_not_ready' }))).toBe('空间数据尚未就绪');
    expect(modelOperationError(Object.assign(error, { code: 'cancelled' }))).toBe('请求已取消');
    expect(modelOperationError(Object.assign(error, { code: 'network', abortSource: 'timeout' }))).toBe('请求超时');
  });
});

describe('房间状态提示', () => {
  it.each([
    ['disabled', 'room_membership=false：服务端未开启房间归属计算', '未启用房间归属计算'],
    ['initializing', 'initializing', '房间模型加载中，请稍后重试'],
    ['unsupported', null, '暂不支持房间查询'],
    ['degraded', '2 块面板没有几何', '2 块面板没有几何'],
    ['failed', '服务异常（failed）', '房间模型生成失败'],
    ['not_computed', '  库 7997 需要重算  ', '库 7997 需要重算'],
    ['failed', '房间 24381_1001 缺少边界', '房间 24381_1001 缺少边界'],
    ['other', '未就绪 /api/v1', '房间数据暂不可用'],
  ])('%s 只展示可读的中文原因', (status, reason, text) => {
    expect(roomStatusMessage(status, reason)).toBe(text);
  });
});
