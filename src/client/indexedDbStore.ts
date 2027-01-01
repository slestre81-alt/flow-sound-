import type {
  AppServerState,
  GameCode,
  PortableChoicesExport,
  PortableThemeChoices,
  ThemeWorkspaceState,
} from '../shared/types';
import { GAME_THEMES } from '../shared/themes';

const DB_NAME = 'FlowSoundCuratorDB';
const DB_VERSION = 2;
const STORE_META = 'meta';
const STORE_BLOBS = 'audioBlobs';
const STORE_CHOICES = 'choices';

interface StoredAudioBlob {
  key: string; // `${scope}:${gameCode}:${filename}`
  scope: 'candidate' | 'mastered';
  gameCode: GameCode;
  filename: string;
  mimeType: string;
  sha256?: string;
  blob: Blob;
  savedAt: string;
}

interface StoredThemeChoicesRecord {
  gameCode: GameCode;
  choices: PortableThemeChoices;
  savedAt: string;
}

export function normalizeChoiceUrl(url: string): string {
  return url.trim().toLowerCase().replace(/\/+$/, '');
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META);
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_CHOICES)) {
          db.createObjectStore(STORE_CHOICES, { keyPath: 'gameCode' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function extractPortableChoicesFromState(state: AppServerState): PortableChoicesExport {
  const themes: Partial<Record<GameCode, PortableThemeChoices>> = {};
  for (const theme of GAME_THEMES) {
    const ws = state.themes[theme.code];
    if (!ws) continue;
    const candMap = new Map(ws.candidates.map((c) => [c.id, c]));
    const favoriteUrls = ws.candidates
      .filter((c) => c.isFavorite && c.sourceUrl)
      .map((c) => c.sourceUrl);
    const rejectedUrls = ws.candidates
      .filter((c) => c.isRejected && c.sourceUrl)
      .map((c) => c.sourceUrl);
    const slotSelections = ws.finals.map((f) => {
      const cand = candMap.get(f.candidateId);
      return {
        eventId: f.eventId ?? f.category,
        slotIndex: f.slotIndex,
        sourceUrl: cand?.sourceUrl || f.sourceUrl,
        candidateId: f.candidateId,
        candidateTitle: f.sourceTitle,
        sourceName: f.sourceName,
        trimStartSec: f.trimStartSec,
        trimEndSec: f.trimEndSec,
        appliedFadeInMs: f.appliedFadeInMs,
        appliedFadeOutMs: f.appliedFadeOutMs,
        preserveNaturalDecay: true,
      };
    });

    themes[theme.code] = {
      selectedScope: ws.selectedScope,
      classGainOffsetsDb: ws.classGainOffsetsDb,
      favoriteUrls,
      rejectedUrls,
      slotSelections,
    };
  }

  return {
    schemaVersion: '1.0.0',
    exportedAt: new Date().toISOString(),
    themes,
  };
}

function themeChoicesHasAnyData(choices?: PortableThemeChoices | null): boolean {
  if (!choices) return false;
  const hasOffsets =
    choices.classGainOffsetsDb !== undefined &&
    Object.values(choices.classGainOffsetsDb).some((v) => typeof v === 'number' && v !== 0);
  return (
    choices.slotSelections.length > 0 ||
    choices.favoriteUrls.length > 0 ||
    choices.rejectedUrls.length > 0 ||
    hasOffsets
  );
}

export async function savePortableChoicesToIdb(
  exportObj: PortableChoicesExport,
  options: { preserveWhenEmpty?: boolean } = {}
): Promise<void> {
  const preserveWhenEmpty = options.preserveWhenEmpty ?? true;
  const db = await openDb();
  if (!db) return;

  const existingByTheme = new Map<GameCode, StoredThemeChoicesRecord>();
  if (preserveWhenEmpty) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_CHOICES, 'readonly');
        const req = tx.objectStore(STORE_CHOICES).getAll();
        req.onsuccess = () => {
          const rows = (req.result as StoredThemeChoicesRecord[] | undefined) ?? [];
          for (const row of rows) {
            existingByTheme.set(row.gameCode, row);
          }
          resolve();
        };
        req.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_CHOICES, 'readwrite');
      const store = tx.objectStore(STORE_CHOICES);
      const now = new Date().toISOString();
      for (const theme of GAME_THEMES) {
        const next = exportObj.themes[theme.code];
        if (!next) continue;
        if (preserveWhenEmpty && !themeChoicesHasAnyData(next) && existingByTheme.has(theme.code)) {
          // Container reset sonrası boş state geldiğinde mevcut seçimleri koru
          continue;
        }
        store.put({
          gameCode: theme.code,
          choices: next,
          savedAt: now,
        } satisfies StoredThemeChoicesRecord);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });

  db.close();
}

export async function loadPortableChoicesFromIdb(): Promise<PortableChoicesExport> {
  const empty: PortableChoicesExport = {
    schemaVersion: '1.0.0',
    exportedAt: new Date().toISOString(),
    themes: {},
  };
  const db = await openDb();
  if (!db) return empty;

  const records = await new Promise<StoredThemeChoicesRecord[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_CHOICES, 'readonly');
      const req = tx.objectStore(STORE_CHOICES).getAll();
      req.onsuccess = () => resolve((req.result as StoredThemeChoicesRecord[] | undefined) ?? []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
  db.close();

  const themes: Partial<Record<GameCode, PortableThemeChoices>> = {};
  for (const rec of records) {
    themes[rec.gameCode] = rec.choices;
  }
  return {
    schemaVersion: '1.0.0',
    exportedAt: new Date().toISOString(),
    themes,
  };
}

export function countRecoverableChoicesForWorkspace(
  workspace: ThemeWorkspaceState,
  saved?: PortableThemeChoices | null
): number {
  if (!saved || workspace.candidates.length === 0) return 0;
  const candidateUrls = new Set(workspace.candidates.map((c) => normalizeChoiceUrl(c.sourceUrl)));
  const titleKeys = new Set(
    workspace.candidates.map((c) => `${c.sourceTitle.trim().toLowerCase()}|${c.sourceName.trim().toLowerCase()}`)
  );

  let matched = 0;
  for (const s of saved.slotSelections) {
    const u = normalizeChoiceUrl(s.sourceUrl);
    const tKey = `${s.candidateTitle.trim().toLowerCase()}|${s.sourceName.trim().toLowerCase()}`;
    if (candidateUrls.has(u) || titleKeys.has(tKey)) {
      matched++;
    }
  }
  for (const u of [...saved.favoriteUrls, ...saved.rejectedUrls]) {
    if (candidateUrls.has(normalizeChoiceUrl(u))) matched++;
  }
  return matched;
}

export async function saveWorkspaceSnapshotToIdb(state: AppServerState): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put(
        { state, savedAt: new Date().toISOString() },
        'latestState'
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

export async function loadWorkspaceSnapshotFromIdb(): Promise<AppServerState | null> {
  const db = await openDb();
  if (!db) return null;
  const result = await new Promise<AppServerState | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get('latestState');
      req.onsuccess = () => {
        const record = req.result as { state?: AppServerState } | undefined;
        resolve(record?.state ?? null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  db.close();
  return result;
}

async function getAudioBlobMetaInIdb(
  db: IDBDatabase,
  key: string
): Promise<{ exists: boolean; sha256?: string }> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_BLOBS, 'readonly');
      const req = tx.objectStore(STORE_BLOBS).get(key);
      req.onsuccess = () => {
        const rec = req.result as StoredAudioBlob | undefined;
        resolve({ exists: Boolean(rec), sha256: rec?.sha256 });
      };
      req.onerror = () => resolve({ exists: false });
    } catch {
      resolve({ exists: false });
    }
  });
}

async function putAudioBlobInIdb(db: IDBDatabase, record: StoredAudioBlob): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_BLOBS, 'readwrite');
      tx.objectStore(STORE_BLOBS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function isValidAudioBlob(blob: Blob): Promise<boolean> {
  if (!blob || blob.size < 12) return false;
  try {
    const headBuf = await blob.slice(0, 16).arrayBuffer();
    const bytes = new Uint8Array(headBuf);
    const ascii = String.fromCharCode(...bytes);
    const lower = ascii.trimStart().toLowerCase();
    if (lower.startsWith('<!doc') || lower.startsWith('<html') || lower.startsWith('{') || lower.startsWith('[')) {
      return false;
    }
    if (ascii.slice(0, 4) === 'RIFF' && ascii.slice(8, 12) === 'WAVE') return true;
    if (ascii.slice(0, 4) === 'OggS' || ascii.slice(0, 4) === 'fLaC') return true;
    if (ascii.slice(0, 4) === 'FORM' && (ascii.slice(8, 12) === 'AIFF' || ascii.slice(8, 12) === 'AIFC')) return true;
    if (ascii.slice(0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return true;
    if (ascii.slice(4, 8) === 'ftyp') return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Mirrors untouched original candidate audio and mastered WAV blobs for the active theme
 * into browser IndexedDB so page reloads or Playground tab switches never lose audio assets.
 */
export async function syncThemeAudioBlobsToIdb(theme: ThemeWorkspaceState): Promise<number> {
  const db = await openDb();
  if (!db) return 0;

  let cachedCount = 0;
  try {
    const items: Array<{
      scope: 'candidate' | 'mastered';
      filename: string;
      url: string;
      mimeType: string;
      sha256?: string;
    }> = [];

    for (const c of theme.candidates) {
      if (c.isMetadataOnly || !c.storedFilename) continue;
      items.push({
        scope: 'candidate',
        filename: c.storedFilename,
        url: `/api/audio/candidate/${theme.gameCode}/${encodeURIComponent(c.storedFilename)}`,
        mimeType: c.mimeType || 'audio/mpeg',
        sha256: c.sha256,
      });
    }
    for (const f of theme.finals) {
      items.push({
        scope: 'mastered',
        filename: f.outputFilename,
        url: `/api/audio/mastered/${theme.gameCode}/${encodeURIComponent(f.outputFilename)}`,
        mimeType: 'audio/wav',
        sha256: f.sha256,
      });
    }

    for (const item of items) {
      const key = `${item.scope}:${theme.gameCode}:${item.filename}`;
      const meta = await getAudioBlobMetaInIdb(db, key);
      const isFresh =
        meta.exists &&
        (item.scope === 'candidate' || !item.sha256 || meta.sha256 === item.sha256);
      if (isFresh) {
        cachedCount++;
        continue;
      }
      const res = await fetch(item.url).catch(() => null);
      if (!res || !res.ok) continue;
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html') || contentType.includes('application/json')) continue;
      const blob = await res.blob();
      if (!(await isValidAudioBlob(blob))) continue;
      await putAudioBlobInIdb(db, {
        key,
        scope: item.scope,
        gameCode: theme.gameCode,
        filename: item.filename,
        mimeType: item.mimeType,
        sha256: item.sha256,
        blob,
        savedAt: new Date().toISOString(),
      });
      cachedCount++;
    }
  } finally {
    db.close();
  }

  return cachedCount;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export interface AllowedRehydrationFilenames {
  candidates?: Iterable<string>;
  mastered?: Iterable<string>;
}

export function filterRegisteredRehydrationBlobs<
  T extends { scope: 'candidate' | 'mastered'; filename: string }
>(records: T[], allowed?: AllowedRehydrationFilenames): T[] {
  if (!allowed) return records;
  const allowedCand = new Set(allowed.candidates ?? []);
  const allowedMastered = new Set(allowed.mastered ?? []);
  return records.filter((rec) =>
    rec.scope === 'candidate'
      ? allowedCand.has(rec.filename)
      : allowedMastered.has(rec.filename)
  );
}

/**
 * Collects stored IndexedDB audio blobs for a theme to rehydrate the server workspace
 * if the server restarted with empty disk storage.
 * When `allowed` filenames from the saved theme state are supplied, ONLY registered
 * candidate/mastered files are returned so orphaned IndexedDB entries never pollute active state.
 */
export async function readThemeBlobsForRehydration(
  gameCode: GameCode,
  allowed?: AllowedRehydrationFilenames
): Promise<Array<{ scope: 'candidate' | 'mastered'; filename: string; base64: string }>> {
  const db = await openDb();
  if (!db) return [];

  const records = await new Promise<StoredAudioBlob[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_BLOBS, 'readonly');
      const req = tx.objectStore(STORE_BLOBS).getAll();
      req.onsuccess = () => {
        const all = (req.result as StoredAudioBlob[] | undefined) ?? [];
        resolve(all.filter((r) => r.gameCode === gameCode));
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
  db.close();

  const filtered = filterRegisteredRehydrationBlobs(records, allowed);
  const out: Array<{ scope: 'candidate' | 'mastered'; filename: string; base64: string }> = [];
  for (const rec of filtered) {
    if (!(await isValidAudioBlob(rec.blob))) continue;
    const base64 = await blobToBase64(rec.blob);
    out.push({
      scope: rec.scope,
      filename: rec.filename,
      base64,
    });
  }
  return out;
}

export async function clearThemeFromIdb(gameCode: GameCode): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const stores = db.objectStoreNames.contains(STORE_CHOICES)
        ? [STORE_BLOBS, STORE_CHOICES]
        : [STORE_BLOBS];
      const tx = db.transaction(stores, 'readwrite');
      const blobStore = tx.objectStore(STORE_BLOBS);
      const req = blobStore.getAllKeys();
      req.onsuccess = () => {
        const keys = (req.result as string[] | undefined) ?? [];
        for (const k of keys) {
          if (k.startsWith(`candidate:${gameCode}:`) || k.startsWith(`mastered:${gameCode}:`)) {
            blobStore.delete(k);
          }
        }
      };
      if (db.objectStoreNames.contains(STORE_CHOICES)) {
        tx.objectStore(STORE_CHOICES).delete(gameCode);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}
