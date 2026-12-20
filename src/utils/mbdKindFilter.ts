import type { MbdPrimitive } from '@/dimension';

export const MBD_KIND_LABELS: Readonly<Record<MbdPrimitive['kind'], string>> = {
  linear_dim: '长度尺寸',
  angle_dim: '安装角',
  slope_mark: '坡度',
  weld_mark: '焊缝',
  label: '位号标签',
  leader_line: '引线',
  aid_line: '辅助线',
  aid_arc: '辅助弧',
  aid_circle: '辅助圆',
  aid_point: '辅助点',
  aid_text: '辅助文字',
};
export const MBD_KINDS = Object.keys(MBD_KIND_LABELS) as readonly MbdPrimitive['kind'][];

export function readMbdKinds(search: string): ReadonlySet<string> | null {
  const value = new URLSearchParams(search).get('mbd_kinds') ?? '';
  const list = value.split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
  return list.length ? new Set(list) : null;
}

export function writeMbdKinds(kinds: readonly string[] | null): void {
  const url = new URL(window.location.href);
  if (kinds === null) url.searchParams.delete('mbd_kinds');
  else url.searchParams.set('mbd_kinds', kinds.join(','));
  window.history.pushState(window.history.state, '', url);
  window.dispatchEvent(new Event('popstate'));
}
