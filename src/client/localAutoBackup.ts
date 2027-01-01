import type { PortableChoicesExport } from '../shared/types';
import { GAME_THEMES } from '../shared/themes';

const DB_NAME = 'FlowSoundCuratorDB';
const DB_VERSION = 2;
const STORE_META = 'meta';
const DIR_HANDLE_KEY = 'autoBackupDirHandle';
const LAST_AUTO_BACKUP_KEY = 'flow_curator_last_auto_backup_at';

export interface LocalDirHandleLike {
  name: string;
  queryPermission?: (desc: { mode: 'readwrite' | 'read' }) => Promise<PermissionState>;
  requestPermission?: (desc: { mode: 'readwrite' | 'read' }) => Promise<PermissionState>;
  getFileHandle: (
    name: string,
    opts?: { create?: boolean }
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob | string) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
  getDirectoryHandle?: (
    name: string,
    opts?: { create?: boolean }
  ) => Promise<LocalDirHandleLike>;
}

export function isInsideIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function isFileSystemAccessSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    !isInsideIframe() &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
      'function'
  );
}

export function countTotalChoicesInExport(exportObj?: PortableChoicesExport | null): number {
  if (!exportObj?.themes) return 0;
  let total = 0;
  for (const theme of GAME_THEMES) {
    const t = exportObj.themes[theme.code];
    if (!t) continue;
    total += t.slotSelections.length + t.favoriteUrls.length + t.rejectedUrls.length;
    if (
      t.classGainOffsetsDb &&
      Object.values(t.classGainOffsetsDb).some((v) => typeof v === 'number' && v !== 0)
    ) {
      total += 1;
    }
  }
  return total;
}

export function formatAutoBackupLabel(iso?: string | null, folderName?: string | null): string {
  if (!iso) {
    return folderName ? `Son otomatik yedek: Bekliyor (${folderName})` : 'Son otomatik yedek: Yok';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return 'Son otomatik yedek: Yok';
  }
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return folderName
    ? `Son otomatik yedek: ${hh}:${mm} (${folderName})`
    : `Son otomatik yedek: ${hh}:${mm} (tarayıcı)`;
}

export function readLastAutoBackupTimestamp(): string | null {
  try {
    return typeof window !== 'undefined'
      ? window.localStorage.getItem(LAST_AUTO_BACKUP_KEY)
      : null;
  } catch {
    return null;
  }
}

export function saveLastAutoBackupTimestamp(iso: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LAST_AUTO_BACKUP_KEY, iso);
    }
  } catch {
    // ignore storage errors
  }
}

function openMetaDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META);
        }
        if (!db.objectStoreNames.contains('audioBlobs')) {
          db.createObjectStore('audioBlobs', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('choices')) {
          db.createObjectStore('choices', { keyPath: 'gameCode' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveBackupDirHandle(handle: LocalDirHandleLike): Promise<void> {
  const db = await openMetaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put(handle, DIR_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

export async function loadBackupDirHandle(): Promise<LocalDirHandleLike | null> {
  const db = await openMetaDb();
  if (!db) return null;
  const handle = await new Promise<LocalDirHandleLike | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get(DIR_HANDLE_KEY);
      req.onsuccess = () => resolve((req.result as LocalDirHandleLike | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  db.close();
  return handle;
}

export async function pickAutoBackupDirectory(): Promise<LocalDirHandleLike | null> {
  if (!isFileSystemAccessSupported()) return null;
  const picker = (
    window as unknown as {
      showDirectoryPicker: (opts?: { mode?: 'readwrite' }) => Promise<LocalDirHandleLike>;
    }
  ).showDirectoryPicker;
  const handle = await picker({ mode: 'readwrite' });
  await saveBackupDirHandle(handle);
  return handle;
}

export async function writeAutoBackupToDirectory(
  handle: LocalDirHandleLike,
  choicesExport: PortableChoicesExport,
  extraBlobs?: Array<{ subdir: string; filename: string; blob: Blob }>
): Promise<{ ok: boolean; savedAt?: string; reason?: string }> {
  try {
    if (handle.queryPermission) {
      let state = await handle.queryPermission({ mode: 'readwrite' });
      if (state !== 'granted' && handle.requestPermission) {
        state = await handle.requestPermission({ mode: 'readwrite' });
      }
      if (state !== 'granted') {
        return { ok: false, reason: 'Klasör yazma izni verilmedi' };
      }
    }

    const fileHandle = await handle.getFileHandle('flow_selections_autobackup.json', {
      create: true,
    });
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(choicesExport, null, 2));
    await writable.close();

    if (extraBlobs && extraBlobs.length > 0 && handle.getDirectoryHandle) {
      for (const item of extraBlobs) {
        const subHandle = await handle.getDirectoryHandle(item.subdir, { create: true });
        const blobHandle = await subHandle.getFileHandle(item.filename, { create: true });
        const blobWritable = await blobHandle.createWritable();
        await blobWritable.write(item.blob);
        await blobWritable.close();
      }
    }

    const savedAt = new Date().toISOString();
    saveLastAutoBackupTimestamp(savedAt);
    return { ok: true, savedAt };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Yerel klasöre yedek yazılamadı',
    };
  }
}

export function triggerSelectionsJsonDownload(choicesExport: PortableChoicesExport): void {
  const blob = new Blob([JSON.stringify(choicesExport, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `flow_selections_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
