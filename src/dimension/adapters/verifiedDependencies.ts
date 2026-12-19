import type { MbdV2SourceDatabase, MbdV2SourceVersion } from './mbdV2Contract';

function sessionMap(databases?: readonly MbdV2SourceDatabase[]) {
  const map = new Map<number, MbdV2SourceDatabase>();
  if (!Array.isArray(databases)) return;
  for (const db of databases) {
    if (!db || !Number.isSafeInteger(db.dbnum) || db.dbnum <= 0 || !Number.isSafeInteger(db.sesno)
      || db.sesno < 0 || typeof db.db_type !== 'string' || !db.db_type.trim() || map.has(db.dbnum)) return;
    map.set(db.dbnum, db);
  }
  return map;
}

type DataVersion = Pick<MbdV2SourceVersion, 'dbnum' | 'sesno'> & { databases?: readonly MbdV2SourceDatabase[] };

export function verifiedDependencies(version: MbdV2SourceVersion, data?: DataVersion | null) {
  if (!data || data.dbnum !== version.dbnum || data.sesno !== version.sesno) return;
  const model = sessionMap(version.databases);
  const read = sessionMap(data.databases);
  const primary = read?.get(data.dbnum);
  if (!model || !read || primary?.db_type !== 'DESI' || primary.sesno !== data.sesno) return;
  for (const db of read.values()) {
    const expected = model.get(db.dbnum);
    if (!expected || expected.sesno !== db.sesno || expected.db_type !== db.db_type) return;
  }
  return read;
}

export function matchesModelSessions(version: MbdV2SourceVersion, sessions?: Readonly<Record<number, number>>) {
  return version.databases.every(db => sessions?.[db.dbnum] === undefined || sessions[db.dbnum] === db.sesno);
}
