import { computeSha256Hex, resolveConfinedPath } from './fileTools';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  detectAudioMagicBytes,
  sanitizeFilename,
} from '../shared/rules';
import type { AudioCacheStats, CandidateAudio, GameCode } from '../shared/types';
import {
  analyzePcmSignal,
  decodeToFloat32Pcm,
  formatSourceAudioFormat,
  probeAudioFile,
} from './audioDsp';
import { politeHttpClient, type PoliteHttpClient } from './politenessClient';
import { verifyBinaryAudioBuffer } from './sourceAdapters';

export interface AudioCacheEntryRecord {
  key: string; // `${gameCode}:${candidateId}`
  gameCode: GameCode;
  candidateId: string;
  relativePath: string; // relative to cacheRoot, e.g. `cyberpunk/CP001_full.ogg`
  scope: 'partial' | 'full';
  bytes: number;
  sha256?: string;
  cachedAt: string;
  lastAccessedAt: string;
}

interface CacheIndexFile {
  version: 1;
  evictedCount: number;
  entries: Record<string, AudioCacheEntryRecord>;
}

const DEFAULT_MAX_CACHE_BYTES = 250 * 1024 * 1024; // 250 MB bounded LRU audio cache
const PARTIAL_RANGE_BYTES = 262_144; // 256 KB quick preview slice for long OST/FLAC files

export class AudioCacheManager {
  private readonly cacheRoot: string;
  private readonly indexFile: string;
  private readonly maxBytes: number;
  private readonly httpClient: PoliteHttpClient;
  private index: CacheIndexFile = { version: 1, evictedCount: 0, entries: {} };
  private loaded = false;
  private saveChain: Promise<void> = Promise.resolve();

  constructor(
    workspaceRoot: string,
    options?: { maxBytes?: number; httpClient?: PoliteHttpClient }
  ) {
    this.cacheRoot = path.join(path.resolve(workspaceRoot), '_audio_cache');
    this.indexFile = path.join(this.cacheRoot, 'index.json');
    this.maxBytes = Math.max(512 * 1024, options?.maxBytes ?? DEFAULT_MAX_CACHE_BYTES);
    this.httpClient = options?.httpClient ?? politeHttpClient;
  }

  private async ensureInit(): Promise<void> {
    if (this.loaded) return;
    await fs.mkdir(this.cacheRoot, { recursive: true });
    try {
      const raw = await fs.readFile(this.indexFile, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<CacheIndexFile>;
      if (parsed && typeof parsed.entries === 'object' && parsed.entries) {
        this.index = {
          version: 1,
          evictedCount: typeof parsed.evictedCount === 'number' ? parsed.evictedCount : 0,
          entries: parsed.entries,
        };
      }
    } catch {
      this.index = { version: 1, evictedCount: 0, entries: {} };
    }
    this.loaded = true;
  }

  private async safeUnlinkRelative(relativePath: string): Promise<void> {
    try {
      const resolved = this.getCacheFilePath(relativePath);
      await fs.unlink(resolved);
    } catch {
      // Ignore missing or invalid cached path during cleanup
    }
  }

  private saveIndex(): Promise<void> {
    const run = async () => {
      await fs.mkdir(this.cacheRoot, { recursive: true });
      const tmp = `${this.indexFile}.${process.pid}.${Date.now()}.${Math.random()
        .toString(36)
        .slice(2, 8)}.tmp`;
      const payload = JSON.stringify(this.index, null, 2);
      await fs.writeFile(tmp, payload, 'utf-8');
      try {
        await fs.rename(tmp, this.indexFile);
      } catch (err) {
        await fs.unlink(tmp).catch(() => {});
        throw err;
      }
    };
    const next = this.saveChain.then(run, run);
    this.saveChain = next.catch(() => {});
    return next;
  }

  getCacheFilePath(relativePath: string): string {
    return resolveConfinedPath(this.cacheRoot, relativePath);
  }

  async putEntry(params: {
    gameCode: GameCode;
    candidateId: string;
    ext: string;
    scope: 'partial' | 'full';
    buffer: Buffer;
    sha256?: string;
  }): Promise<AudioCacheEntryRecord> {
    await this.ensureInit();
    const key = `${params.gameCode}:${params.candidateId}`;
    const cleanExt = params.ext.startsWith('.') ? params.ext : `.${params.ext}`;
    const safeName = sanitizeFilename(`${params.candidateId}_${params.scope}${cleanExt}`);
    const relPath = path.posix.join(params.gameCode, safeName);
    const fullPath = this.getCacheFilePath(relPath);

    // Replace older cached scope file if key exists with different path
    const prev = this.index.entries[key];
    if (prev && prev.relativePath !== relPath) {
      await this.safeUnlinkRelative(prev.relativePath);
    }

    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, params.buffer);

    const nowIso = new Date().toISOString();
    const record: AudioCacheEntryRecord = {
      key,
      gameCode: params.gameCode,
      candidateId: params.candidateId,
      relativePath: relPath,
      scope: params.scope,
      bytes: params.buffer.byteLength,
      sha256: params.sha256 ?? computeSha256Hex(params.buffer),
      cachedAt: nowIso,
      lastAccessedAt: nowIso,
    };
    this.index.entries[key] = record;
    await this.enforceLimit(key);
    await this.saveIndex();
    return record;
  }

  async touchEntry(gameCode: GameCode, candidateId: string): Promise<AudioCacheEntryRecord | null> {
    await this.ensureInit();
    const key = `${gameCode}:${candidateId}`;
    const rec = this.index.entries[key];
    if (!rec) return null;
    const fullPath = this.getCacheFilePath(rec.relativePath);
    const exists = await fs
      .access(fullPath)
      .then(() => true)
      .catch(() => false);
    if (!exists) {
      delete this.index.entries[key];
      await this.saveIndex();
      return null;
    }
    rec.lastAccessedAt = new Date().toISOString();
    await this.saveIndex();
    return rec;
  }

  async enforceLimit(protectKey?: string): Promise<{ evictedCount: number; freedBytes: number }> {
    await this.ensureInit();
    const all = Object.values(this.index.entries);
    let totalBytes = all.reduce((sum, e) => sum + e.bytes, 0);
    if (totalBytes <= this.maxBytes) {
      return { evictedCount: 0, freedBytes: 0 };
    }

    // Oldest-accessed LRU entries evicted first; never evict `protectKey`
    const sorted = all
      .filter((e) => e.key !== protectKey)
      .sort((a, b) => Date.parse(a.lastAccessedAt) - Date.parse(b.lastAccessedAt));

    let evictedCount = 0;
    let freedBytes = 0;
    for (const item of sorted) {
      if (totalBytes <= this.maxBytes) break;
      await this.safeUnlinkRelative(item.relativePath);
      delete this.index.entries[item.key];
      totalBytes -= item.bytes;
      freedBytes += item.bytes;
      evictedCount++;
      this.index.evictedCount++;
    }
    if (evictedCount > 0) {
      await this.saveIndex();
    }
    return { evictedCount, freedBytes };
  }

  async clearCache(): Promise<number> {
    await this.ensureInit();
    const entries = Object.values(this.index.entries);
    let removed = 0;
    for (const entry of entries) {
      await this.safeUnlinkRelative(entry.relativePath);
      delete this.index.entries[entry.key];
      removed++;
    }
    this.index.evictedCount += removed;
    await this.saveIndex();
    return removed;
  }

  async getStats(pinnedUploadBytes = 0, masteredBytes = 0): Promise<AudioCacheStats> {
    await this.ensureInit();
    const entries = Object.values(this.index.entries);
    const usedBytes = entries.reduce((sum, e) => sum + e.bytes, 0);
    return {
      maxBytes: this.maxBytes,
      usedBytes,
      cachedFileCount: entries.length,
      evictedCount: this.index.evictedCount,
      pinnedUploadBytes,
      masteredBytes,
    };
  }

  /**
   * Resolves a playable audio file path on demand:
   * - If `candidate` already has a local file in `candidatesDir` (user upload or previously downloaded), returns it.
   * - If `mode === 'preview'` and track is large (> 1 MB or soundtrack), fetches partial HTTP Range (`bytes=0-262143`) into `_audio_cache`.
   * - If `mode === 'full'` (selecting, slicing, or smaller files), downloads the FULL file, verifies magic bytes + SHA-256 + `ffprobe` + non-silence PCM, caches in `_audio_cache`, and updates candidate metadata in place!
   */
  async resolveCandidateAudioOnDemand(params: {
    candidate: CandidateAudio;
    candidatesDir: string;
    mode: 'preview' | 'full';
    signal?: AbortSignal;
    allowHostsBypassCheck?: boolean;
  }): Promise<{
    filePath: string;
    contentType: string;
    scope: 'local_upload' | 'cached_partial' | 'cached_full';
  }> {
    await this.ensureInit();
    const { candidate } = params;

    // 1. Check permanent/local candidate directory first
    if (candidate.storedFilename) {
      const localPath = resolveConfinedPath(params.candidatesDir, candidate.storedFilename);
      const exists = await fs
        .access(localPath)
        .then(() => true)
        .catch(() => false);
      if (exists) {
        candidate.lastAccessedAt = new Date().toISOString();
        return {
          filePath: localPath,
          contentType: candidate.mimeType || 'audio/mpeg',
          scope: candidate.isUserUploaded ? 'local_upload' : 'cached_full',
        };
      }
    }

    // 2. Check LRU cache
    const cached = await this.touchEntry(candidate.gameCode, candidate.id);
    if (cached && (params.mode === 'preview' || cached.scope === 'full')) {
      const cachedPath = this.getCacheFilePath(cached.relativePath);
      candidate.lastAccessedAt = cached.lastAccessedAt;
      candidate.cacheStatus = cached.scope === 'full' ? 'cached_full' : 'cached_partial';
      return {
        filePath: cachedPath,
        contentType: candidate.mimeType || 'audio/mpeg',
        scope: cached.scope === 'full' ? 'cached_full' : 'cached_partial',
      };
    }

    if(candidate.originType==='original_soundtrack'||candidate.sourceClass==='C')
      throw new Error('Müzik için yerel ses dosyanızı yükleyin.');
    if (!candidate.audioDownloadUrl) {
      throw new Error(`Aday ses için indirilebilir URL veya yerel dosya yok (${candidate.id}).`);
    }

    const wantPartial =
      params.mode === 'preview' &&
      ((candidate.fileSizeBytes || 0) > 1024 * 1024);

    const res = await this.httpClient.request(candidate.audioDownloadUrl, {
      timeoutMs: wantPartial ? 10_000 : 25_000,
      maxBytes: wantPartial ? PARTIAL_RANGE_BYTES + 16_384 : 40 * 1024 * 1024,
      headers: wantPartial ? { Range: `bytes=0-${PARTIAL_RANGE_BYTES - 1}` } : undefined,
      signal: params.signal,
      allowHostsBypassCheck: params.allowHostsBypassCheck,
      requestMode: 'user_click',
    });

    if (!res.ok) {
      throw new Error(res.error || `Ses dosyası indirilemedi (HTTP ${res.status}).`);
    }

    if (wantPartial && res.status === 206) {
      const magic = detectAudioMagicBytes(res.buffer);
      if (!magic.valid) {
        throw new Error(magic.reason || 'Kısmi ses akışı geçerli başlığa sahip değil.');
      }
      const ext = `.${magic.detectedFormat}`;
      const rec = await this.putEntry({
        gameCode: candidate.gameCode,
        candidateId: candidate.id,
        ext,
        scope: 'partial',
        buffer: res.buffer,
      });
      candidate.cacheStatus = 'cached_partial';
      candidate.cachedAt = rec.cachedAt;
      candidate.lastAccessedAt = rec.lastAccessedAt;
      candidate.magicFormat = magic.detectedFormat;
      return {
        filePath: this.getCacheFilePath(rec.relativePath),
        contentType: res.contentType || candidate.mimeType || 'audio/mpeg',
        scope: 'cached_partial',
      };
    }

    // Full download path: strict Magic Bytes + SHA-256 + ffprobe + non-silence PCM gate!
    const binCheck = verifyBinaryAudioBuffer(res.buffer, res.contentType);
    if (!binCheck.valid) {
      throw new Error(binCheck.reason || 'İndirilen tam dosya geçerli ses değil.');
    }

    const ext = `.${binCheck.detectedFormat}`;
    const rec = await this.putEntry({
      gameCode: candidate.gameCode,
      candidateId: candidate.id,
      ext,
      scope: 'full',
      buffer: res.buffer,
      sha256: binCheck.sha256,
    });
    const fullPath = this.getCacheFilePath(rec.relativePath);

    try {
      const probe = await probeAudioFile(fullPath);
      const pcm = await decodeToFloat32Pcm(fullPath, probe.sampleRateHz, probe.channels, params.signal);
      const dsp = analyzePcmSignal(pcm, probe.sampleRateHz, Math.min(2, probe.channels));
      if (dsp.isSilent || dsp.hasNaN) {
        throw new Error('İndirilen ses tamamen sessiz veya bozuk PCM içeriyor.');
      }
      candidate.dsp = dsp;
      candidate.estimatedDurationSec = dsp.durationSec;
      candidate.probeVerified = true;
      candidate.sourceFormat = formatSourceAudioFormat(probe, candidate.isPreview);
      if (probe.bitRate && probe.bitRate > 0) {
        candidate.estimatedBitrateKbps = Math.round(probe.bitRate / 1000);
      }
      candidate.sha256 = binCheck.sha256;
      candidate.magicFormat = binCheck.detectedFormat;
      candidate.fileSizeBytes = res.buffer.byteLength;
      candidate.isMetadataOnly = false;
      candidate.cacheStatus = 'cached_full';
      candidate.cachedAt = rec.cachedAt;
      candidate.lastAccessedAt = rec.lastAccessedAt;
    } catch (err) {
      await fs.unlink(fullPath).catch(() => {});
      delete this.index.entries[rec.key];
      await this.saveIndex();
      throw err;
    }

    return {
      filePath: fullPath,
      contentType: res.contentType || candidate.mimeType || 'audio/mpeg',
      scope: 'cached_full',
    };
  }
}
