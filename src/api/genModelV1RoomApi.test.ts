import { describe, expect, it, vi } from 'vitest';

import { GenModelV1ApiError } from './genModelV1Api';
import { genModelV1RoomLookup, normalizeElementRoomsReply, roomRefnosOf } from './genModelV1RoomApi';

import { useRoomInfo } from '@/composables/useRoomInfo';

const BASE = 'http://gm.test:8022';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function textResponse(status: number, body: string): Response {
  return new Response(body, { status });
}

describe('genModelV1RoomLookup', () => {
  it('优先调用 GET /api/v1/element/rooms 并保留 via_member 与归一化 a_b refno', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, {
        refno: '24384/127866',
        caliber: 'self_and_descendants',
        source: 'durable',
        status: 'ready',
        settled: true,
        memberships: [
          {
            room: '24384/100',
            room_num: 'R201',
            room_code: 'RM-201',
            panel: '24384/101',
            inside_count: 8,
            center_dist: 120.5,
            via_member: true,
          },
          {
            room: '24384/200',
            room_num: 'R440',
            room_code: 'RM-440',
            panel: '24384/201',
            inside_count: 4,
            center_dist: 512,
            via_member: true,
          },
        ],
      }),
    );

    const result = await genModelV1RoomLookup('24384/127866', { fetchImpl, baseUrl: BASE });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [input, init] = fetchImpl.mock.calls[0]!;
    const url = new URL(String(input));
    expect(url.pathname).toBe('/api/v1/element/rooms');
    expect(url.searchParams.get('refno')).toBe('24384_127866');
    expect(init?.method).toBe('GET');

    expect(result).toEqual({
      refno: '24384_127866',
      caliber: 'self_and_descendants',
      calculationStatus: 'ready_nonempty',
      roomMembership: true,
      settled: true,
      settledReason: null,
      reason: null,
      memberships: [
        {
          roomRefno: '24384_100',
          roomNum: 'R201',
          roomCode: 'RM-201',
          panelRefno: '24384_101',
          insideCount: 8,
          centerDist: 120.5,
          viaMember: true,
        },
        {
          roomRefno: '24384_200',
          roomNum: 'R440',
          roomCode: 'RM-440',
          panelRefno: '24384_201',
          insideCount: 4,
          centerDist: 512,
          viaMember: true,
        },
      ],
    });
    expect(roomRefnosOf(result)).toEqual(['24384_100', '24384_200']);
  });

  it('区分 settled=true 空表与 settled=false 未算定', () => {
    const settledEmpty = normalizeElementRoomsReply('24384_1', {
      refno: '24384_1',
      status: 'ready',
      settled: true,
      memberships: [],
    });
    expect(settledEmpty.calculationStatus).toBe('ready_empty');
    expect(settledEmpty.roomMembership).toBe(true);
    expect(settledEmpty.settled).toBe(true);

    const unsettled = normalizeElementRoomsReply('24384_2', {
      refno: '24384_2',
      status: 'ready',
      settled: false,
      settled_reason: '该库房间归属尚未重算完成',
      memberships: [],
    });
    expect(unsettled.calculationStatus).toBe('not_computed');
    expect(unsettled.settled).toBe(false);
    expect(unsettled.settledReason).toBe('该库房间归属尚未重算完成');

    const degradedUnsettled = normalizeElementRoomsReply('24384_3', {
      refno: '24384_3',
      status: 'degraded',
      reason: '2 块面板没有几何',
      settled: false,
      settled_reason: '所在库 7997 欠整库房间重算',
      memberships: [],
    });
    expect(degradedUnsettled.calculationStatus).toBe('not_computed');
    expect(degradedUnsettled.roomMembership).toBe(true);
    expect(degradedUnsettled.settledReason).toBe('所在库 7997 欠整库房间重算');

    const degradedSettledEmpty = normalizeElementRoomsReply('24384_4', {
      refno: '24384_4',
      status: 'degraded',
      reason: '2 块面板没有几何',
      settled: true,
      memberships: [],
    });
    expect(degradedSettledEmpty.calculationStatus).toBe('ready_empty');
  });

  it('emptyStatusText 在 not_computed 时优先 settledReason，并在无原因时覆盖 disabled / unsupported', () => {
    const { emptyStatusText } = useRoomInfo();
    expect(
      emptyStatusText('not_computed', true, {
        reason: '2 块面板没有几何',
        settledReason: '所在库 7997 欠整库房间重算',
      }),
    ).toBe('所在库 7997 欠整库房间重算');
    expect(
      emptyStatusText('initializing', true, {
        reason: '房间模型正在装载',
        settledReason: '房间体制没有就绪',
      }),
    ).toBe('房间模型正在装载');
    expect(emptyStatusText('disabled', false)).toBe('未启用房间归属计算');
    expect(emptyStatusText('unsupported', false)).toBe('暂不支持房间归属查询');
    expect(emptyStatusText('computed', true)).toBe('该构件不属于任何房间');
    expect(emptyStatusText('not_computed', false)).toBe('未启用房间归属计算');
    expect(emptyStatusText('not_computed', true)).toBe('尚未计算该构件的房间归属');
    expect(emptyStatusText('new_state', true)).toBe('房间数据暂不可用');
  });

  it.each([404, 405])('旧后端无此路由（裸 %i）时自动回退 POST /api/v1/query', async (status) => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(textResponse(status, ''))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          tool: 'e3d.room.lookup',
          result: {
            refno: '24384/127867',
            calculation_status: 'ready_nonempty',
            room_membership: true,
            memberships: [
              {
                room_refno: '24384/100',
                room_num: 'R201',
                panel_refno: '24384/101',
                inside_count: 8,
                center_dist: 10,
              },
            ],
          },
        }),
      );

    const result = await genModelV1RoomLookup('24384_127867', { fetchImpl, baseUrl: BASE });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const secondUrl = new URL(String(fetchImpl.mock.calls[1]![0]));
    expect(secondUrl.pathname).toBe('/api/v1/query');
    expect(fetchImpl.mock.calls[1]![1]?.method).toBe('POST');
    expect(result.calculationStatus).toBe('ready_nonempty');
    expect(result.memberships[0]?.roomRefno).toBe('24384_100');
  });

  it('带信封的 422 container 与 404 not_found 不回退并直接抛出', async () => {
    const containerFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse(422, {
        code: 'container',
        message: 'SITE 是层级容器，范围太大，不答房间归属',
        detail: null,
      }),
    );
    await expect(genModelV1RoomLookup('24384_10', { fetchImpl: containerFetch, baseUrl: BASE })).rejects.toMatchObject({
      name: 'GenModelV1ApiError',
      code: 'container',
      status: 422,
      hasEnvelope: true,
    } satisfies Partial<GenModelV1ApiError>);
    expect(containerFetch).toHaveBeenCalledTimes(1);

    const notFoundFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse(404, {
        code: 'not_found',
        message: '未找到构件',
        detail: null,
      }),
    );
    await expect(genModelV1RoomLookup('24384_99', { fetchImpl: notFoundFetch, baseUrl: BASE })).rejects.toMatchObject({
      name: 'GenModelV1ApiError',
      code: 'not_found',
      status: 404,
      hasEnvelope: true,
    } satisfies Partial<GenModelV1ApiError>);
    expect(notFoundFetch).toHaveBeenCalledTimes(1);
  });
});
