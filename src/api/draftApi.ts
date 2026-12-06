import { GenModelV1ApiError, genModelV1FetchRaw } from '@/api/genModelV1Api';
import { buildGenModelV1Url } from '@/utils/apiBase';
import { toRefnoKey } from '@/utils/refnoKey';

export type DraftTheme = 'light' | 'cad_dark';

export type DraftLayerKind =
  | 'paper'
  | 'background'
  | 'view_graphics'
  | 'view_frame'
  | 'annotation';

export type DraftSheetListItem = {
  refno: string;
  refno_key: string;
  name: string;
  owner_name: string;
  owner_noun: string;
  title: string;
  width_mm: number;
  height_mm: number;
  has_picture: boolean;
  has_thumbnail: boolean;
};

export type DraftSheetsResponse = {
  project: string;
  mdb: string;
  total: number;
  sheets: DraftSheetListItem[];
  notice: string | null;
};

export type DraftLayerMeta = {
  id: string;
  name: string;
  kind: DraftLayerKind;
  visible: boolean;
  item_count: number;
};

export type DraftElementRef = {
  refno: string;
  refno_key: string;
  noun: string;
  name: string;
  layer: string;
};

export type DraftCheckSummary = {
  positions_checked: number;
  position_mismatches: number;
  texts_checked: number;
  texts_resolved: number;
  texts_cached_fallback: number;
  text_mismatches: number;
  drawn_by_noun: Record<string, number>;
};

export type DraftSheetDetail = {
  refno: string;
  refno_key: string;
  name: string;
  owner_name: string;
  title: string;
  width_mm: number;
  height_mm: number;
  theme: DraftTheme;
  svg: string;
  layers: DraftLayerMeta[];
  elements: DraftElementRef[];
  warnings: string[];
  check: DraftCheckSummary | null;
};

export type DraftApiOptions = {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type DraftSheetsParams = DraftApiOptions & {
  q?: string;
  owner?: string;
  refresh?: boolean;
};

export type DraftSheetDetailParams = DraftApiOptions & {
  theme?: DraftTheme;
  check?: boolean;
};

export function toDraftRefnoPathSegment(refno: string): string {
  const key = toRefnoKey(refno);
  if (!key) {
    throw new Error('无效的图纸 refno');
  }
  return encodeURIComponent(key);
}

export function formatDraftApiError(err: unknown): string {
  if (err instanceof GenModelV1ApiError) {
    if (err.status === 404 && !err.hasEnvelope) {
      return '当前连接的 gen-model 服务尚未启用 /api/v1/draft 接口（HTTP 404）';
    }
    return err.message;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

async function fetchDraftJson<T>(
  path: string,
  options: DraftApiOptions & { query?: Record<string, string | boolean | undefined> },
): Promise<T> {
  const res = await genModelV1FetchRaw<T>(path, {
    method: 'GET',
    query: options.query,
    baseUrl: options.baseUrl,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
  });

  if (res.status >= 200 && res.status < 300) {
    if (res.json === undefined) {
      throw new GenModelV1ApiError({
        code: 'invalid_response',
        status: res.status,
        path,
        message: `服务端返回了非 JSON 响应 (${res.status})`,
        hasEnvelope: false,
      });
    }
    return res.json;
  }

  if (res.status === 404 && !res.hasEnvelope) {
    throw new GenModelV1ApiError({
      code: 'not_found',
      status: 404,
      path,
      message: '当前连接的 gen-model 服务暂不支持 /api/v1/draft 二维图纸接口',
      hasEnvelope: false,
    });
  }

  const envelopeMsg =
    res.json && typeof res.json === 'object' && 'message' in res.json
      ? String((res.json as { message?: unknown }).message ?? '')
      : '';
  throw new GenModelV1ApiError({
    code: res.code ?? 'internal',
    status: res.status,
    path,
    detail: res.json,
    message: envelopeMsg || res.text || `HTTP ${res.status} ${res.statusText}`.trim(),
    hasEnvelope: res.hasEnvelope,
  });
}

export async function fetchDraftSheets(params: DraftSheetsParams = {}): Promise<DraftSheetsResponse> {
  return await fetchDraftJson<DraftSheetsResponse>('/api/v1/draft/sheets', {
    query: {
      q: params.q?.trim() || undefined,
      owner: params.owner?.trim() || undefined,
      refresh: params.refresh ? true : undefined,
    },
    baseUrl: params.baseUrl,
    fetchImpl: params.fetchImpl,
    signal: params.signal,
    timeoutMs: params.timeoutMs,
  });
}

export async function fetchDraftSheetDetail(
  refno: string,
  params: DraftSheetDetailParams = {},
): Promise<DraftSheetDetail> {
  const segment = toDraftRefnoPathSegment(refno);
  return await fetchDraftJson<DraftSheetDetail>(`/api/v1/draft/sheets/${segment}`, {
    query: {
      theme: params.theme,
      check: params.check,
    },
    baseUrl: params.baseUrl,
    fetchImpl: params.fetchImpl,
    signal: params.signal,
    timeoutMs: params.timeoutMs ?? 60_000,
  });
}

function buildUrlWithOptionalBase(path: string, baseUrl?: string): string {
  if (baseUrl !== undefined) {
    const cleanBase = baseUrl.replace(/\/$/, '');
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${cleanBase}${normalizedPath}`;
  }
  return buildGenModelV1Url(path);
}

export function buildDraftSvgUrl(
  refno: string,
  params: { theme?: DraftTheme; download?: boolean } = {},
  baseUrl?: string,
): string {
  const segment = toDraftRefnoPathSegment(refno);
  const base = buildUrlWithOptionalBase(`/api/v1/draft/sheets/${segment}/svg`, baseUrl);
  const search = new URLSearchParams();
  if (params.theme) {
    search.set('theme', params.theme);
  }
  if (params.download) {
    search.set('download', 'true');
  }
  const qs = search.toString();
  return qs ? `${base}?${qs}` : base;
}

export function buildDraftThumbnailUrl(refno: string, baseUrl?: string): string {
  const segment = toDraftRefnoPathSegment(refno);
  return buildUrlWithOptionalBase(`/api/v1/draft/sheets/${segment}/thumbnail`, baseUrl);
}
