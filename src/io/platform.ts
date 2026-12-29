// File access for both the desktop app (Tauri dialogs + fs plugin) and a plain
// browser (File System Access API where available, else upload/download).

export const isTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface OpenedFile {
  name: string;
  /** Desktop path (null in the browser). */
  path: string | null;
  bytes: Uint8Array;
  /** Browser file handle, for saving back to the same file (opaque). */
  handle?: unknown;
}

/** The user dismissed a browser file picker. */
const isAbort = (err: unknown) => !!err && typeof err === "object" && (err as { name?: unknown }).name === "AbortError";

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

type Handle = { createWritable(): Promise<{ write(d: BlobPart): Promise<void>; close(): Promise<void> }>; getFile(): Promise<File>; name: string };
const fsa = () => window as unknown as {
  showOpenFilePicker?: (o: unknown) => Promise<Handle[]>;
  showSaveFilePicker?: (o: unknown) => Promise<Handle>;
};
/** Picker `types` option; "*" (match anything) isn't a valid extension, so it is left to the picker's accept-all. */
const pickerTypes = (filters: FileFilter[]) =>
  filters
    .map((f) => ({ name: f.name, exts: f.extensions.filter((e) => e !== "*") }))
    .filter((f) => f.exts.length)
    .map((f) => ({ description: f.name, accept: { "application/octet-stream": f.exts.map((e) => `.${e}`) } }));
const typesOption = (filters: FileFilter[]) => {
  const types = pickerTypes(filters);
  return types.length ? { types } : {};
};

/** What is in a chosen file. A browser can refuse, mostly for a file in the cloud that is not on this computer yet, and says so in words nobody understands. */
export async function readChosen(file: Blob, name = (file as File).name): Promise<Uint8Array> {
  try {
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new Error(`"${name}" could not be read. If it is in iCloud or another cloud folder, wait until it is on this computer, or copy it to another folder, and choose it again.`);
  }
}

/** Desktop: read a file the user opened from outside the app. */
export async function readPath(path: string): Promise<OpenedFile> {
  const { readFile } = await import("@tauri-apps/plugin-fs");
  return { name: baseName(path), path, bytes: await readFile(path) };
}

export async function openFile(filters: FileFilter[]): Promise<OpenedFile | null> {
  if (isTauri()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const { readFile } = await import("@tauri-apps/plugin-fs");
    const path = await open({ multiple: false, directory: false, filters });
    if (!path || Array.isArray(path)) return null;
    return { name: baseName(path), path, bytes: await readFile(path) };
  }
  const w = fsa();
  if (w.showOpenFilePicker) {
    try {
      const [h] = await w.showOpenFilePicker({ ...typesOption(filters), multiple: false });
      const file = await h.getFile();
      return { name: file.name, path: null, bytes: await readChosen(file), handle: h };
    } catch (err) {
      if (isAbort(err)) return null; // cancelled
      throw err;
    }
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    if (!filters.some((f) => f.extensions.includes("*"))) input.accept = filters.flatMap((f) => f.extensions.map((e) => `.${e}`)).join(",");
    input.onchange = async () => {
      try {
        const f = input.files?.[0];
        resolve(f ? { name: f.name, path: null, bytes: await readChosen(f) } : null);
      } catch (err) {
        reject(err);
      }
    };
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

/** Browser: every file of a folder by its path in there. Null when nothing was chosen. */
export function openFolder(most: number): Promise<{ name: string; files: Record<string, Uint8Array> } | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.webkitdirectory = true;
    input.onchange = async () => {
      try {
        const all = [...(input.files ?? [])];
        if (!all.length) return resolve(null);
        const pathOf = (f: File) => f.webkitRelativePath || f.name;
        const name = pathOf(all[0]).split("/")[0];
        if (all.length > most) throw new Error(`"${name}" has ${all.length} files, so it is not the folder of one job. Choose the folder that has job.json in it.`);
        const files: Record<string, Uint8Array> = {};
        for (const f of all) files[pathOf(f)] = await readChosen(f);
        resolve({ name, files });
      } catch (err) {
        reject(err);
      }
    };
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

/**
 * Desktop: a new empty file called `name`, or "name (2)" and so on when that is taken, beside the file `beside` or
 * else in Documents/TemariCAD (see src-tauri/src/saving.rs). Null when no file can be made there.
 */
async function newFile(name: string, beside: string | null): Promise<string | null> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<string | null>("new_file", { name, beside })) || null;
  } catch (e) {
    console.warn("no new file without asking", e);
    return null;
  }
}

async function refuse(keep: { is(file: Uint8Array): boolean; why: string }, read: () => Promise<Uint8Array>) {
  const there = await read().catch(() => null); // a new file
  if (there && keep.is(there)) throw new Error(keep.why);
}

/**
 * Save data. With `path` (desktop) or a remembered handle (browser) and `ask` false,
 * writes straight back. With `beside` it goes to a new file without asking (browser: a download).
 * Otherwise, or when that can't be done, asks where. Returns the chosen name/path, or null if cancelled.
 */
export async function saveFile(opts: {
  suggestedName: string;
  filters: FileFilter[];
  data: string | Uint8Array;
  path?: string | null;
  /** Browser handle of the document's own file (from open or an earlier save). */
  handle?: unknown;
  ask?: boolean;
  /** Don't ask: a new file beside this one, or in the app's own folder when null. */
  beside?: string | null;
  /** A file that must not be replaced, whatever is chosen, and what to say then. */
  keep?: { is(file: Uint8Array): boolean; why: string };
}): Promise<{ name: string; path: string | null; handle?: unknown; placed?: boolean } | null> {
  const { data } = opts;
  if (isTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const { writeFile, writeTextFile } = await import("@tauri-apps/plugin-fs");
    let path = opts.ask === false ? opts.path : null;
    const placed = !path && opts.beside !== undefined ? await newFile(opts.suggestedName, opts.beside) : null;
    path ||= placed;
    if (!path) path = await save({ defaultPath: opts.suggestedName, filters: opts.filters });
    if (!path) return null;
    if (opts.keep && !placed) await refuse(opts.keep, async () => (await import("@tauri-apps/plugin-fs")).readFile(path));
    // Write beside the target, then rename over it, so a failed write can't truncate the existing file.
    const { rename, remove } = await import("@tauri-apps/plugin-fs");
    const tmp = `${path}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    try {
      if (typeof data === "string") await writeTextFile(tmp, data);
      else await writeFile(tmp, data);
      await rename(tmp, path);
    } catch (err) {
      try {
        await remove(tmp);
      } catch {
        /* nothing to clean up */
      }
      // The fs scope may only cover the picked path itself, not its ".tmp" sibling.
      try {
        if (!/forbidden|scope|not allowed|permission/i.test(String((err as Error)?.message ?? err))) throw err;
        if (typeof data === "string") await writeTextFile(path, data);
        else await writeFile(path, data);
      } catch (e) {
        // Don't leave the empty file that only held the name.
        if (placed) await remove(placed).catch(() => undefined);
        throw e;
      }
    }
    return { name: baseName(path), path, ...(placed ? { placed: true } : {}) };
  }
  const w = fsa();
  const blob = new Blob([typeof data === "string" ? data : (data as BlobPart)]);
  let h = opts.ask === false ? (opts.handle as Handle | undefined) : undefined;
  if (!h && opts.beside === undefined && w.showSaveFilePicker) {
    try {
      h = await w.showSaveFilePicker({ suggestedName: opts.suggestedName, ...typesOption(opts.filters) });
    } catch (err) {
      if (isAbort(err)) return null; // cancelled
      // A browser only asks right after a click. When making the file took longer, it goes to the downloads.
      if ((err as { name?: unknown } | null)?.name !== "SecurityError") throw err;
    }
  }
  if (h) {
    const chosen = h;
    if (opts.keep) await refuse(opts.keep, async () => new Uint8Array(await (await chosen.getFile()).arrayBuffer()));
    const ws = await h.createWritable();
    try {
      await ws.write(blob);
      await ws.close();
    } catch (err) {
      try {
        await (ws as unknown as { abort?: () => Promise<void> }).abort?.();
      } catch {
        /* already closed */
      }
      throw err;
    }
    return { name: h.name, path: null, handle: h };
  }
  // Plain download.
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = opts.suggestedName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  return { name: opts.suggestedName, path: null };
}

/** Desktop window title (the browser tab title is set separately). */
export async function setWindowTitle(title: string) {
  document.title = title;
  if (!isTauri()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().setTitle(title);
}
