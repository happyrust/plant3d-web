/** `tubeKey` 反解回四元组；不是这个形状回 null（refno 是 `a_b`，不含 `#` / `-`）。 */
export function parseTubeKey(key: string): { unitRefno: string; from: string; to: string; ordinal: number } | null {
  const match = /^([^#-]+)#([^#-]+)-([^#-]+)#(\d+)$/.exec(String(key ?? '').trim());
  return match ? { unitRefno: match[1]!, from: match[2]!, to: match[3]!, ordinal: Number(match[4]) } : null;
}
