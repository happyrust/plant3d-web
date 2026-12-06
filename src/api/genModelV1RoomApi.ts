/**
 * gen-model v1 的房间归属点查：`POST /api/v1/query` 的 `e3d.room.lookup` 工具（spec §4.x `query`；
 * plant3d-web ADR 0067 / 计划 2026-09-20 §4.3）。
 *
 * 给两处用：抽屉「当前选中构件所在房间」一键带入过滤（Q4 (c)），与结果区「房间列表」（当前页条目所在房间，
 * 此前打旧后端 `:3100 /api/room-tree/ancestors`，v1 源下那条路是断的，Q7 (a) 改接这里）。
 *
 * 单独成文件、只 import `genModelV1Api.ts` 的基座：那份文件里有别的会话在飞的改动，这里不往它身上加东西。
 */
import {
  fromV1Refno,
  genModelV1Fetch,
  isGenModelV1ApiError,
  toV1Refno,
  type GenModelV1RequestOptions,
} from '@/api/genModelV1Api';

/** `e3d.room.lookup` 的 `calculation_status`：空 `memberships` 是「算过、不在任何房间」还是「还没算」。 */
export type RoomLookupCalculationStatus =
  | 'computed'
  | 'ready_empty'
  | 'ready_nonempty'
  | 'not_computed'
  | 'initializing'
  | 'disabled'
  | 'unsupported'
  | 'failed'
  | (string & {});

export type RoomLookupMembership = {
  /** 房间元素 refno（`a_b`）；面板不在任何在册房间名下时为 null */
  roomRefno: string | null;
  roomNum: string | null;
  roomCode?: string | null;
  /** 归属挂在哪块面板上（`a_b`） */
  panelRefno: string;
  /** 元素 AABB 八顶点落在面板内的个数（0–8），越大归属越强；读透形态给，落盘形态可能没有 */
  insideCount: number | null;
  centerDist: number | null;
  /** 该条归属来自后代构件而非元素自身 */
  viaMember?: boolean;
};

export type RoomLookupResult = {
  /** `a_b` */
  refno: string;
  /** 按 `inside_count` 降序 → `center_dist` 升序 → `room_num` 升序；首条是材料表取的主归属 */
  memberships: RoomLookupMembership[];
  calculationStatus: RoomLookupCalculationStatus;
  /** 服务端 `room_membership` 总开关 */
  roomMembership: boolean;
  settled?: boolean | null;
  settledReason?: string | null;
  reason?: string | null;
  caliber?: string;
};

type RawMembership = {
  room_refno?: string | null;
  room_num?: string | null;
  panel_refno?: string | null;
  inside_count?: number | null;
  center_dist?: number | null;
};

type RawRoomLookup = {
  refno?: string;
  memberships?: RawMembership[];
  calculation_status?: string;
  room_membership?: boolean;
};

type RawElementRoomsMembership = {
  room?: string | null;
  room_num?: string | null;
  room_code?: string | null;
  panel?: string | null;
  inside_count?: number | null;
  center_dist?: number | null;
  via_member?: boolean;
};

export type RawElementRoomsReply = {
  refno?: string;
  caliber?: string;
  source?: string;
  status?: string;
  reason?: string | null;
  settled?: boolean | null;
  settled_reason?: string | null;
  memberships?: RawElementRoomsMembership[];
};

type QueryResponse<T> = {
  tool: string;
  result: T;
};

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** `QueryResponse.result` → 前端形状；refno 一律归一 `a_b`。 */
export function normalizeRoomLookup(refno: string, raw: RawRoomLookup | null | undefined): RoomLookupResult {
  const memberships = (raw?.memberships ?? [])
    .filter((membership): membership is RawMembership => !!membership && typeof membership === 'object')
    .map((membership) => ({
      roomRefno: membership.room_refno ? fromV1Refno(membership.room_refno) : null,
      roomNum: membership.room_num?.trim() || null,
      panelRefno: membership.panel_refno ? fromV1Refno(membership.panel_refno) : '',
      insideCount: asFiniteNumber(membership.inside_count),
      centerDist: asFiniteNumber(membership.center_dist),
    }));
  return {
    refno: raw?.refno ? fromV1Refno(raw.refno) : fromV1Refno(refno),
    memberships,
    calculationStatus: raw?.calculation_status ?? 'not_computed',
    roomMembership: raw?.room_membership ?? false,
  };
}

function mapElementRoomsStatus(
  status: string | undefined,
  settled: boolean | null | undefined,
  membershipCount: number,
): { roomMembership: boolean; calculationStatus: RoomLookupCalculationStatus } {
  switch (status) {
    case 'disabled':
      return { roomMembership: false, calculationStatus: 'disabled' };
    case 'unavailable':
    case 'unsupported':
      return { roomMembership: false, calculationStatus: status };
    case 'initializing':
    case 'rebuilding':
    case 'loading':
      return { roomMembership: true, calculationStatus: 'initializing' };
    case 'failed':
      return { roomMembership: true, calculationStatus: 'failed' };
    case 'degraded':
    case 'ready':
      return {
        roomMembership: true,
        calculationStatus: membershipCount > 0 ? 'ready_nonempty' : settled === true ? 'ready_empty' : 'not_computed',
      };
    default:
      return {
        roomMembership: status !== 'disabled',
        calculationStatus: status ?? 'not_computed',
      };
  }
}

/** `GET /api/v1/element/rooms` → 前端 `RoomLookupResult`；refno 一律归一 `a_b`。 */
export function normalizeElementRoomsReply(
  refno: string,
  raw: RawElementRoomsReply | null | undefined,
): RoomLookupResult {
  const memberships = (raw?.memberships ?? [])
    .filter((membership): membership is RawElementRoomsMembership => !!membership && typeof membership === 'object')
    .map((membership) => ({
      roomRefno: membership.room ? fromV1Refno(membership.room) : null,
      roomNum: membership.room_num?.trim() || null,
      roomCode: membership.room_code?.trim() || null,
      panelRefno: membership.panel ? fromV1Refno(membership.panel) : '',
      insideCount: asFiniteNumber(membership.inside_count),
      centerDist: asFiniteNumber(membership.center_dist),
      viaMember: Boolean(membership.via_member),
    }));
  const { roomMembership, calculationStatus } = mapElementRoomsStatus(
    raw?.status,
    raw?.settled,
    memberships.length,
  );
  return {
    refno: raw?.refno ? fromV1Refno(raw.refno) : fromV1Refno(refno),
    memberships,
    calculationStatus,
    roomMembership,
    settled: raw?.settled ?? null,
    settledReason: raw?.settled_reason ?? null,
    reason: raw?.reason ?? null,
    caliber: raw?.caliber,
  };
}

/**
 * 某构件及其全部后代属于哪些房间。
 * 优先走 Spec 045 `GET /api/v1/element/rooms`（覆盖 EQUI/BRAN/PIPE 等单元容器）；
 * 仅当旧服务端无此路由（裸 404/405 且 `hasEnvelope === false`）时回退 `POST /api/v1/query` `e3d.room.lookup`。
 */
export async function genModelV1RoomLookup(
  refno: string,
  options?: GenModelV1RequestOptions,
): Promise<RoomLookupResult> {
  try {
    const reply = await genModelV1Fetch<RawElementRoomsReply>('/api/v1/element/rooms', {
      ...options,
      method: 'GET',
      query: { refno: fromV1Refno(refno) },
    });
    return normalizeElementRoomsReply(refno, reply);
  } catch (error) {
    if (isGenModelV1ApiError(error) && !error.hasEnvelope && (error.status === 404 || error.status === 405)) {
      const resp = await genModelV1Fetch<QueryResponse<RawRoomLookup>>('/api/v1/query', {
        ...options,
        method: 'POST',
        body: { tool: 'e3d.room.lookup', arguments: { refno: toV1Refno(refno) } },
      });
      return normalizeRoomLookup(refno, resp?.result);
    }
    throw error;
  }
}

/**
 * 该构件所在房间的 refno 列表（去重、保持归属强弱序）。给「当前选中所在房间」与「房间列表」用；
 * 归属不含在册房间（`room_refno` 为 null）的边不算。
 */
export function roomRefnosOf(lookup: RoomLookupResult): string[] {
  const out: string[] = [];
  for (const membership of lookup.memberships) {
    if (membership.roomRefno && !out.includes(membership.roomRefno)) {
      out.push(membership.roomRefno);
    }
  }
  return out;
}
