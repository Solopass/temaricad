// The last few drawings opened or saved in this browser. The list is names
// plus the file text, so a drawing can be reopened without the file picker.
const KEY = "temaricad.recent.v1";
const MAX = 5;
/** Skip a drawing that would crowd out the others. localStorage is about 5 MB. */
const MAX_TEXT = 400_000;

export interface RecentFile {
  name: string;
  savedAt: string;
  text: string;
  /** Desktop: where the file is. */
  path?: string | null;
}

export interface RecentStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Newest first, one entry per file name, dropping anything too large. */
export function rememberRecent(list: RecentFile[], entry: RecentFile): RecentFile[] {
  if (!entry.name) return list;
  const others = list.filter((e) => e.name !== entry.name);
  // Too large to keep: the older copy under this name is stale, so it goes anyway.
  if (entry.text.length > MAX_TEXT) return others.length === list.length ? list : others;
  return [entry, ...others].slice(0, MAX);
}

export function readRecent(storage: RecentStorage): RecentFile[] {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e): e is RecentFile => !!e && typeof e.name === "string" && typeof e.text === "string" && typeof e.savedAt === "string").slice(0, MAX);
  } catch {
    return [];
  }
}

/** False when the browser refuses to store the list. */
export function writeRecent(storage: RecentStorage, list: RecentFile[]): boolean {
  try {
    storage.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export function browserRecent(): RecentFile[] {
  if (typeof localStorage === "undefined") return [];
  return readRecent(localStorage);
}

/** Remember a drawing. Returns false when it was too big or storage refused. */
export function storeRecent(entry: RecentFile): boolean {
  if (typeof localStorage === "undefined") return false;
  const current = readRecent(localStorage);
  const next = rememberRecent(current, entry);
  if (next === current) return false;
  return writeRecent(localStorage, next);
}
