import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  FolderUp,
  HelpCircle,
  Link2,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AI_STUDIO_PLAYGROUND_URL, GAME_THEME_MAP } from '../shared/themes';
import { SOUND_EVENTS } from '../shared/taxonomy';
import { guessEventFromFilename } from '../shared/soundDictionary';
import { buildExternalResearchPrompt } from '../shared/neonProtocol';
import type {
  CurationScope,
  GameCode,
  SoundEventId,
  SourceOriginType,
} from '../shared/types';

interface BulkUploadModalProps {
  open: boolean;
  gameCode: GameCode;
  scope?: CurationScope;
  defaultEventId?: SoundEventId;
  onClose: () => void;
  onCompleted: (summaryText: string, detailText?: string) => void;
}

type ImportMode = 'files' | 'urls' | 'research_prompt';

interface QueuedUploadItem {
  key: string;
  file: File;
  displayPath: string;
  guessedEvent: SoundEventId | 'auto';
  selectedEvent: SoundEventId | 'auto';
}

const RAW_GAME_ARCHIVE_EXT_RE = /\.(wem|awc|bnk|fsb|xwb|pck)$/i;

const VGMSTREAM_POWERSHELL_CMD =
  'Get-ChildItem -Recurse -Include *.wem,*.awc | ForEach-Object { vgmstream-cli -o "$($_.DirectoryName)\\$($_.BaseName).wav" $_.FullName }';

const VGMSTREAM_BASH_CMD =
  "find . -type f \\( -iname '*.wem' -o -iname '*.awc' \\) -exec sh -c 'for f; do vgmstream-cli -o \"${f%.*}.wav\" \"$f\"; done' _ {} +";

const VGMSTREAM_SUBSONG_CMD = 'vgmstream-cli -S 0 -o "?n_?s.wav" banka_dosyasi.bnk';

async function collectFilesFromDataTransfer(dt: DataTransfer): Promise<File[]> {
  const items = dt.items ? Array.from(dt.items) : [];
  const entries = items
    .map((item) => {
      const withEntry = item as DataTransferItem & {
        webkitGetAsEntry?: () => FileSystemEntry | null;
      };
      return typeof withEntry.webkitGetAsEntry === 'function' ? withEntry.webkitGetAsEntry() : null;
    })
    .filter((e): e is FileSystemEntry => e !== null);

  if (entries.length === 0) {
    return Array.from(dt.files ?? []);
  }

  const collected: File[] = [];
  const walkEntry = async (entry: FileSystemEntry, prefix = ''): Promise<void> => {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      await new Promise<void>((resolve) => {
        fileEntry.file(
          (file) => {
            if (prefix && !('webkitRelativePath' in file && file.webkitRelativePath)) {
              try {
                Object.defineProperty(file, 'webkitRelativePath', {
                  value: `${prefix}/${file.name}`,
                  configurable: true,
                });
              } catch {
                // Ignore read-only property on synthetic File
              }
            }
            collected.push(file);
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const readAll = async (): Promise<FileSystemEntry[]> => {
        const all: FileSystemEntry[] = [];
        while (true) {
          const batch = await new Promise<FileSystemEntry[]>((resolve) =>
            reader.readEntries(
              (res) => resolve(res),
              () => resolve([])
            )
          );
          if (batch.length === 0) break;
          all.push(...batch);
        }
        return all;
      };
      const children = await readAll();
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      for (const child of children) {
        await walkEntry(child, nextPrefix);
      }
    }
  };

  for (const entry of entries) {
    await walkEntry(entry);
  }
  return collected.length > 0 ? collected : Array.from(dt.files ?? []);
}

export function BulkUploadModal({
  open,
  gameCode,
  scope = 'PREMIUM',
  defaultEventId,
  onClose,
  onCompleted,
}: BulkUploadModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<ImportMode>('files');
  const [queuedItems, setQueuedItems] = useState<QueuedUploadItem[]>([]);
  const [rawArchiveWarnings, setRawArchiveWarnings] = useState<string[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const [originType, setOriginType] = useState<SourceOriginType>('original_game');
  const [batchEventHint, setBatchEventHint] = useState<SoundEventId | 'auto'>(
    defaultEventId ?? 'auto'
  );
  const [isReference, setIsReference] = useState(false);
  const [licenseInfo, setLicenseInfo] = useState('Yerel oyun kurulumu / kişisel kullanım');

  const [batchPatternFilter, setBatchPatternFilter] = useState('');
  const [batchPatternEvent, setBatchPatternEvent] = useState<SoundEventId | 'auto'>('ui_click');
  const [showVgmstreamHelp, setShowVgmstreamHelp] = useState(false);
  const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null);

  const [urlsText, setUrlsText] = useState('');
  const [sourceJsonText, setSourceJsonText] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [rejectedSummary, setRejectedSummary] = useState<
    Array<{ filename: string; reason: string }>
  >([]);

  useEffect(() => {
    if (!open) return;
    setBatchEventHint(defaultEventId ?? 'auto');
    setBatchPatternEvent(defaultEventId ?? 'ui_click');
    setErrorMsg(null);
    setRejectedSummary([]);
  }, [open, gameCode, defaultEventId]);

  const queueSizeTotalKb = useMemo(
    () => Math.round(queuedItems.reduce((sum, q) => sum + q.file.size, 0) / 1024),
    [queuedItems]
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  const theme = GAME_THEME_MAP[gameCode];
  const researchPrompt = buildExternalResearchPrompt(gameCode, scope);

  const ingestRawSelection = (filesList: File[]) => {
    if (filesList.length === 0) return;
    const rawArchiveNames: string[] = [];
    const nextItems: QueuedUploadItem[] = [];

    for (const file of filesList) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      if (RAW_GAME_ARCHIVE_EXT_RE.test(file.name)) {
        rawArchiveNames.push(rel);
        continue;
      }
      const guessed = guessEventFromFilename(rel, gameCode);
      const initialEvent: SoundEventId | 'auto' =
        guessed !== 'auto' ? guessed : batchEventHint;
      nextItems.push({
        key: `${rel}-${file.size}-${file.lastModified}`,
        file,
        displayPath: rel,
        guessedEvent: guessed,
        selectedEvent: initialEvent,
      });
    }

    setRawArchiveWarnings((prev) => Array.from(new Set([...prev, ...rawArchiveNames])));
    if (nextItems.length > 0) {
      setQueuedItems((prev) => {
        const existingKeys = new Set(prev.map((p) => p.key));
        const merged = [...prev];
        for (const item of nextItems) {
          if (!existingKeys.has(item.key)) {
            merged.push(item);
          }
        }
        return merged;
      });
    }
    setErrorMsg(null);
    setRejectedSummary([]);
  };

  const handleFileChange = (files: FileList | null) => {
    if (!files) return;
    ingestRawSelection(Array.from(files));
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const dropped = await collectFilesFromDataTransfer(e.dataTransfer);
    ingestRawSelection(dropped);
  };

  const handleBatchHintChange = (nextHint: SoundEventId | 'auto') => {
    setBatchEventHint(nextHint);
    if (nextHint !== 'auto') {
      setQueuedItems((prev) => prev.map((item) => ({ ...item, selectedEvent: nextHint })));
    }
  };

  const handlePerFileHintChange = (key: string, nextHint: SoundEventId | 'auto') => {
    setQueuedItems((prev) =>
      prev.map((item) => (item.key === key ? { ...item, selectedEvent: nextHint } : item))
    );
  };

  const handleCopyCommand = async (id: string, cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmdId(id);
      setTimeout(() => setCopiedCmdId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const handleApplyBatchPattern = () => {
    const q = batchPatternFilter.trim().toLowerCase();
    setQueuedItems((prev) =>
      prev.map((item) => {
        if (q) {
          return item.displayPath.toLowerCase().includes(q)
            ? { ...item, selectedEvent: batchPatternEvent }
            : item;
        }
        return item.selectedEvent === 'auto'
          ? { ...item, selectedEvent: batchPatternEvent }
          : item;
      })
    );
  };

  const handleResetToGuesses = () => {
    setQueuedItems((prev) => prev.map((item) => ({ ...item, selectedEvent: item.guessedEvent })));
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(researchPrompt);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const handleFilesSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (queuedItems.length === 0) {
      setErrorMsg('Lütfen en az bir geçerli ses dosyası, klasör veya ZIP arşivi ekleyin.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    setRejectedSummary([]);

    try {
      const formData = new FormData();
      formData.append('gameCode', gameCode);
      formData.append('originType', originType);
      formData.append('eventHint', batchEventHint);
      formData.append(
        'categoryHint',
        batchEventHint === 'end' ? 'end' : batchEventHint === 'start' ? 'start' : 'auto'
      );
      formData.append('isReference', String(isReference));
      formData.append('licenseInfo', licenseInfo);

      const eventHintsByFile: Record<string, SoundEventId | 'auto'> = {};
      const relativePathsByFile: Record<string, string> = {};
      for (const item of queuedItems) {
        formData.append('files', item.file);
        relativePathsByFile[item.file.name] = item.displayPath;
        if (item.selectedEvent !== 'auto') {
          eventHintsByFile[item.displayPath] = item.selectedEvent;
          eventHintsByFile[item.file.name] = item.selectedEvent;
        }
      }
      if (Object.keys(eventHintsByFile).length > 0) {
        formData.append('eventHintsJson', JSON.stringify(eventHintsByFile));
      }
      if (Object.keys(relativePathsByFile).length > 0) {
        formData.append('relativePathsJson', JSON.stringify(relativePathsByFile));
      }

      const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Dosya yükleme başarısız oldu.');
      }

      const ingestedCount = Array.isArray(data.ingested) ? data.ingested.length : 0;
      const rejectedFiles = Array.isArray(data.rejectedFiles) ? data.rejectedFiles : [];

      if (ingestedCount === 0 && rejectedFiles.length > 0) {
        setRejectedSummary(rejectedFiles);
        setErrorMsg('Yüklenen dosyaların hiçbiri geçerli ses formatı olarak doğrulanamadı.');
        return;
      }

      const rejNote =
        rejectedFiles.length > 0 ? ` (${rejectedFiles.length} geçersiz dosya atlandı)` : '';
      const refNote = isReference ? ' Referans havuzu (REF) güncellendi.' : '';
      onCompleted(
        `${ingestedCount} yerel ses dosyası doğrulandı ve kataloğa eklendi${rejNote}.${refNote}`,
        'Kullanıcı yüklemeleri tam yedek paketine otomatik olarak dahil edilir.'
      );
      setQueuedItems([]);
      setRawArchiveWarnings([]);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Yükleme sırasında hata oluştu.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExternalImportSubmit = async (rawText: string) => {
    if (!rawText.trim()) {
      setErrorMsg('Lütfen en az bir URL veya JSON kaynak listesi yapıştırın.');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);

    try {
      const res = await fetch('/api/research/import-sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameCode, rawText }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Harici kaynaklar içe aktarılamadı.');
      }

      const count = Array.isArray(data.ingested) ? data.ingested.length : 0;
      const unreach = Number(data.unreachableCount) || 0;
      if (count === 0) {
        setErrorMsg(
          `Hiçbir URL indirilemedi (${unreach} erişilemeyen/engellenen kaynak). Ayrıntılar Gelişmiş → Denetim sekmesinde.`
        );
        return;
      }

      onCompleted(
        `${count} harici ses indirildi ve kataloğa eklendi.`,
        unreach > 0
          ? `${unreach} kaynak erişilemez veya hak kısıtlı olduğu için atlandı.`
          : undefined
      );
      setUrlsText('');
      setSourceJsonText('');
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'İçe aktarma başarısız.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-upload-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-lg border border-[#2A3142] bg-[#12151C] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-[#D99B38]">
              Toplu Ses, Klasör, ZIP &amp; Kaynak Girişi
            </p>
            <h2 id="bulk-upload-title" className="mt-1 text-lg font-semibold text-[#F1F5F9]">
              {theme.name} — Dosya, Klasör, ZIP veya Harici Bağlantı Ekle
            </h2>
            <p className="mt-0.5 text-xs text-[#8D97AB]">
              YouTube veya harici oynatıcılardan kendi indirdiğiniz sesleri sürükleyip bırakabilirsiniz;
              yüklediğiniz dosyalar tam yedeğe dahil edilir.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowVgmstreamHelp((v) => !v)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors ${
                showVgmstreamHelp
                  ? 'border-[#D99B38] bg-[#221B11] text-[#F1C97A]'
                  : 'border-[#2B3140] bg-[#161A23] text-[#CBD5E1] hover:border-[#D99B38]'
              }`}
            >
              <HelpCircle className="h-3.5 w-3.5 text-[#D99B38]" />
              Dönüştürme Kılavuzu (vgmstream-cli)
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Pencereyi kapat"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#8D97AB] hover:bg-[#1C212E] hover:text-[#F1F5F9]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {showVgmstreamHelp && (
          <section
            aria-label="Çevrimdışı Oyun Sesi Dönüştürme Kılavuzu"
            className="mt-4 rounded-lg border border-[#3E321D] bg-[#0E1117] p-4 space-y-3 text-xs"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 font-semibold text-[#F1C97A]">
                <Terminal className="h-4 w-4 text-[#D99B38]" />
                <span>Çevrimdışı Dönüştürme Kılavuzu: .wem / .awc / .bnk / .fsb → WAV (vgmstream-cli)</span>
              </div>
              <button
                type="button"
                onClick={() => setShowVgmstreamHelp(false)}
                aria-label="Kılavuzu kapat"
                className="text-[#8D97AB] hover:text-[#F1F5F9]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="leading-relaxed text-[#B6C0D2]">
              Wwise (<span className="font-mono-tabular">.wem/.bnk</span>), RAGE (
              <span className="font-mono-tabular">.awc</span>) ve FMOD (
              <span className="font-mono-tabular">.fsb</span>) konteynerleri bu uygulamada doğrudan
              çözülmez (uydurma decode yapılmaz). Kendi bilgisayarınızda ücretsiz ve açık kaynak{' '}
              <span className="font-semibold text-[#F1F5F9]">vgmstream-cli</span> aracını
              kurup aşağıdaki tek satırlık komutla klasörü toplu WAV biçimine çevirdikten sonra
              buraya sürükleyebilirsiniz:
            </p>

            <div className="space-y-2">
              <div className="rounded border border-[#242B3A] bg-[#0B0D11] p-2.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#8D97AB]">
                  <span>Windows PowerShell (Toplu .wem / .awc → .wav)</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyCommand('ps', VGMSTREAM_POWERSHELL_CMD)}
                    className="inline-flex items-center gap-1 text-[#D99B38] hover:underline"
                  >
                    {copiedCmdId === 'ps' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedCmdId === 'ps' ? 'Kopyalandı' : 'Kopyala'}
                  </button>
                </div>
                <pre className="font-mono-tabular mt-1 overflow-x-auto text-[11px] text-[#E8ECF2]">
                  {VGMSTREAM_POWERSHELL_CMD}
                </pre>
              </div>

              <div className="rounded border border-[#242B3A] bg-[#0B0D11] p-2.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#8D97AB]">
                  <span>macOS / Linux Bash (Toplu .wem / .awc → .wav)</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyCommand('bash', VGMSTREAM_BASH_CMD)}
                    className="inline-flex items-center gap-1 text-[#D99B38] hover:underline"
                  >
                    {copiedCmdId === 'bash' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedCmdId === 'bash' ? 'Kopyalandı' : 'Kopyala'}
                  </button>
                </div>
                <pre className="font-mono-tabular mt-1 overflow-x-auto text-[11px] text-[#E8ECF2]">
                  {VGMSTREAM_BASH_CMD}
                </pre>
              </div>

              <div className="rounded border border-[#242B3A] bg-[#0B0D11] p-2.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#8D97AB]">
                  <span>Çoklu Banka (.bnk / .fsb alt seslerini dışa aktar; veya OpenIV / Ravioli)</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyCommand('sub', VGMSTREAM_SUBSONG_CMD)}
                    className="inline-flex items-center gap-1 text-[#D99B38] hover:underline"
                  >
                    {copiedCmdId === 'sub' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedCmdId === 'sub' ? 'Kopyalandı' : 'Kopyala'}
                  </button>
                </div>
                <pre className="font-mono-tabular mt-1 overflow-x-auto text-[11px] text-[#E8ECF2]">
                  {VGMSTREAM_SUBSONG_CMD}
                </pre>
              </div>
            </div>
          </section>
        )}

        {/* Mode Tabs */}
        <div
          role="tablist"
          className="mt-4 flex flex-wrap gap-1 rounded-md border border-[#212633] bg-[#0C0F14] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'files'}
            onClick={() => {
              setMode('files');
              setErrorMsg(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === 'files'
                ? 'bg-[#1D2330] text-[#F1F5F9]'
                : 'text-[#8D97AB] hover:text-[#E8ECF2]'
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            Sürükle-Bırak / Klasör / ZIP
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'urls'}
            onClick={() => {
              setMode('urls');
              setErrorMsg(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === 'urls'
                ? 'bg-[#1D2330] text-[#F1F5F9]'
                : 'text-[#8D97AB] hover:text-[#E8ECF2]'
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            Toplu URL
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'research_prompt'}
            onClick={() => {
              setMode('research_prompt');
              setErrorMsg(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === 'research_prompt'
                ? 'bg-[#1D2330] text-[#F1F5F9]'
                : 'text-[#8D97AB] hover:text-[#E8ECF2]'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Playground Kaynak Keşif JSON
          </button>
        </div>

        {/* TAB 1: Drag-Drop / Local Files / Folder / ZIP */}
        {mode === 'files' && (
          <form onSubmit={handleFilesSubmit} className="mt-4 space-y-4">
            {/* Drag & Drop Target */}
            <div
              onDragEnter={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                setIsDragging(false);
              }}
              onDrop={(e) => void handleDrop(e)}
              className={`rounded-lg border-2 border-dashed p-5 text-center transition-colors ${
                isDragging
                  ? 'border-[#D99B38] bg-[#1F1A12]'
                  : 'border-[#2D3548] bg-[#0E1117]'
              }`}
            >
              <Upload className="mx-auto h-6 w-6 text-[#D99B38]" />
              <p className="mt-2 text-xs font-medium text-[#F1F5F9]">
                Ses dosyalarını, klasörleri veya ZIP arşivini buraya sürükleyip bırakın
              </p>
              <p className="mt-1 text-[11px] text-[#7B869B]">
                Desteklenen formatlar: WAV, MP3, OGG, FLAC, M4A, OPUS, AIFF, ZIP · Dosya adından olay tahmini otomatik yapılır
              </p>

              <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                <input
                  ref={fileInputRef}
                  id="bulk-file-input"
                  type="file"
                  multiple
                  accept=".wav,.mp3,.ogg,.flac,.m4a,.aif,.aiff,.opus,.zip,.wem,.awc,.bnk,.fsb,audio/*,application/zip"
                  onChange={(e) => handleFileChange(e.target.files)}
                  className="sr-only"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3.5 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38]"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Dosya veya ZIP Seç
                </button>

                <input
                  ref={folderInputRef}
                  id="bulk-folder-input"
                  type="file"
                  multiple
                  webkitdirectory=""
                  onChange={(e) => handleFileChange(e.target.files)}
                  className="sr-only"
                />
                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3.5 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38]"
                >
                  <FolderUp className="h-3.5 w-3.5" />
                  Klasör Seç (Toplu)
                </button>
              </div>
            </div>

            {/* Raw Game Container (.wem/.awc/.bnk/.fsb) Warning */}
            {rawArchiveWarnings.length > 0 && (
              <div className="rounded-md border border-[#6E4D1B] bg-[#1C160D] p-3.5 text-xs">
                <div className="flex items-start justify-between gap-2.5 text-[#FCD34D]">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D99B38]" />
                    <div>
                      <p className="font-semibold">
                        Ham oyun arşivi uzantısı tespit edildi ({rawArchiveWarnings.length} dosya atlandı)
                      </p>
                      <p className="mt-1 leading-relaxed text-[#E5C996]">
                        <span className="font-mono-tabular">.wem / .awc / .bnk / .fsb</span> dosyaları
                        tarayıcıda ve doğrudan sunucu çözümlemede oynatılamaz (Wwise / RAGE / FMOD paketleri).
                        Lütfen kendi bilgisayarınızda ücretsiz açık kaynak{' '}
                        <span className="font-semibold">vgmstream-cli</span>,{' '}
                        <span className="font-semibold">Ravioli Game Tools</span> veya{' '}
                        <span className="font-semibold">OpenIV</span> ile <span className="font-mono-tabular">.wav</span>{' '}
                        veya <span className="font-mono-tabular">.ogg</span> biçimine çevirip tekrar bırakın.
                      </p>
                      <p className="font-mono-tabular mt-1.5 truncate text-[11px] text-[#B89A68]">
                        Algılananlar: {rawArchiveWarnings.slice(0, 4).join(', ')}
                        {rawArchiveWarnings.length > 4 ? ` (+${rawArchiveWarnings.length - 4})` : ''}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowVgmstreamHelp(true)}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-[#5B4523] bg-[#261E11] px-2.5 text-[11px] font-medium text-[#FCD34D] hover:bg-[#332716]"
                  >
                    <Terminal className="h-3 w-3" />
                    Kılavuzu Aç
                  </button>
                </div>
              </div>
            )}

            {/* Selected Files Queue with Per-File Auto Event Guess & Batch Pattern Correction */}
            {queuedItems.length > 0 && (
              <div className="rounded-md border border-[#212633] bg-[#0E1117] p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-mono-tabular text-xs font-medium text-[#D99B38]">
                    {queuedItems.length} dosya kuyrukta · {queueSizeTotalKb} KB
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handleResetToGuesses}
                      className="text-[11px] text-[#9AA4B8] hover:text-[#E8ECF2]"
                    >
                      Otomatik Tahminlere Sıfırla
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQueuedItems([]);
                        setRawArchiveWarnings([]);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] text-[#8D97AB] hover:text-[#FCA5A5]"
                    >
                      <Trash2 className="h-3 w-3" />
                      Listeyi Temizle
                    </button>
                  </div>
                </div>

                {/* Batch Pattern Reassignment Helper */}
                <div className="flex flex-wrap items-center gap-2 rounded border border-[#1B202C] bg-[#12151C] px-2.5 py-2 text-[11px]">
                  <input
                    type="text"
                    aria-label="Klasör veya dosya kalıbı filtresi"
                    value={batchPatternFilter}
                    onChange={(e) => setBatchPatternFilter(e.target.value)}
                    placeholder="Kalıp eşle (ör. menu/, nav_ veya boş bırak=otomatik)"
                    className="h-7 min-w-[200px] flex-1 rounded border border-[#2B3140] bg-[#0B0D11] px-2 text-[11px] text-[#E8ECF2] placeholder:text-[#6B768B] focus:border-[#D99B38] focus:outline-none"
                  />
                  <select
                    aria-label="Kalıp eşleşenlere atanacak olay"
                    value={batchPatternEvent}
                    onChange={(e) => setBatchPatternEvent(e.target.value as SoundEventId | 'auto')}
                    className="h-7 rounded border border-[#2B3140] bg-[#0B0D11] px-2 text-[11px] text-[#E8ECF2]"
                  >
                    <option value="auto">auto</option>
                    {SOUND_EVENTS.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        {ev.id}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleApplyBatchPattern}
                    className="h-7 rounded border border-[#5B4523] bg-[#1F1A12] px-2.5 text-[11px] font-medium text-[#F1C97A] hover:bg-[#2B2216]"
                  >
                    {batchPatternFilter.trim()
                      ? 'Eşleşenlere Uygula'
                      : 'Otomatik Kalanlara Uygula'}
                  </button>
                </div>

                <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                  {queuedItems.map((item) => (
                    <div
                      key={item.key}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#1B202C] bg-[#12151C] px-2.5 py-1.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-[#E8ECF2]" title={item.displayPath}>
                          {item.displayPath}
                        </div>
                        <div className="font-mono-tabular text-[10px] text-[#7B869B]">
                          {(item.file.size / 1024).toFixed(0)} KB · Tahmin:{' '}
                          {item.guessedEvent === 'auto' ? 'otomatik' : item.guessedEvent}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <select
                          aria-label={`${item.file.name} için hedef olay`}
                          value={item.selectedEvent}
                          onChange={(e) =>
                            handlePerFileHintChange(
                              item.key,
                              e.target.value as SoundEventId | 'auto'
                            )
                          }
                          className="h-7 rounded border border-[#2B3140] bg-[#0B0D11] px-2 text-[11px] text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
                        >
                          <option value="auto">Otomatik eşle</option>
                          {SOUND_EVENTS.map((ev) => (
                            <option key={ev.id} value={ev.id}>
                              {ev.id}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          aria-label={`${item.file.name} kuyruktan çıkar`}
                          onClick={() =>
                            setQueuedItems((prev) => prev.filter((q) => q.key !== item.key))
                          }
                          className="flex h-7 w-7 items-center justify-center rounded text-[#7B869B] hover:bg-[#1E2330] hover:text-[#FCA5A5]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="upload-origin" className="block text-xs font-medium text-[#9AA4B8]">
                  Kaynak Türü
                </label>
                <select
                  id="upload-origin"
                  value={originType}
                  onChange={(e) => setOriginType(e.target.value as SourceOriginType)}
                  className="mt-1.5 h-9 w-full rounded-md border border-[#2B3140] bg-[#0E1117] px-3 text-xs text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
                >
                  <option value="original_game">Orijinal Oyun Varlığı (Sınıf A)</option>
                  <option value="user_upload">Orijinal Oyun Kaydı / Yerel (Sınıf B)</option>
                  <option value="original_soundtrack">Orijinal Soundtrack (Sınıf C)</option>
                  <option value="licensed_alternative">Lisanslı Alternatif (Sınıf D)</option>
                  <option value="uncertain_rights">Hak Durumu Belirsiz (Sınıf F)</option>
                </select>
              </div>

              <div>
                <label htmlFor="upload-event" className="block text-xs font-medium text-[#9AA4B8]">
                  Toplu Varsayılan Olay (Tüm Dosyalara Uygula)
                </label>
                <select
                  id="upload-event"
                  value={batchEventHint}
                  onChange={(e) => handleBatchHintChange(e.target.value as SoundEventId | 'auto')}
                  className="mt-1.5 h-9 w-full rounded-md border border-[#2B3140] bg-[#0E1117] px-3 text-xs text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
                >
                  <option value="auto">Otomatik (Dosya adından tahmin et)</option>
                  {SOUND_EVENTS.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.id} — {ev.labelTr}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label className="flex items-start gap-2.5 rounded-md border border-[#212633] bg-[#0E1117] px-3.5 py-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={isReference}
                onChange={(e) => setIsReference(e.target.checked)}
                className="mt-0.5 accent-[#D99B38]"
              />
              <span>
                <span className="font-medium text-[#F1F5F9]">
                  Doğrulanmış Referans Sesi olarak işaretle (REF)
                </span>
                <span className="mt-0.5 block text-[11px] text-[#8D97AB]">
                  Gelişmiş moddaki referans karşılaştırma havuzuna da eklenir.
                </span>
              </span>
            </label>

            <div>
              <label htmlFor="upload-license" className="block text-xs font-medium text-[#9AA4B8]">
                Lisans / Kullanım Hakkı Notu
              </label>
              <input
                id="upload-license"
                type="text"
                value={licenseInfo}
                onChange={(e) => setLicenseInfo(e.target.value)}
                className="mt-1.5 h-9 w-full rounded-md border border-[#2B3140] bg-[#0E1117] px-3 text-xs text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
              />
            </div>

            {errorMsg && (
              <div className="rounded-md border border-[#5F2227] bg-[#241114] p-3 text-xs text-[#F87171]">
                {errorMsg}
              </div>
            )}

            {rejectedSummary.length > 0 && (
              <ul className="max-h-28 space-y-1 overflow-y-auto rounded-md border border-[#2B3140] bg-[#0E1117] p-3 text-xs text-[#FCA5A5]">
                {rejectedSummary.map((r, i) => (
                  <li key={`${r.filename}-${i}`}>
                    <span className="font-mono-tabular">{r.filename}</span>: {r.reason}
                  </li>
                ))}
              </ul>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="h-9 rounded-md border border-[#2B3140] bg-[#161A23] px-4 text-xs font-medium text-[#CBD5E1] hover:bg-[#1D222E]"
              >
                İptal
              </button>
              <button
                type="submit"
                disabled={submitting || queuedItems.length === 0}
                className="h-9 rounded-md bg-[#D99B38] px-4 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F] disabled:opacity-50"
              >
                {submitting
                  ? 'Doğrulanıyor ve Kataloğa Ekleniyor...'
                  : `${queuedItems.length} Dosyayı Doğrula ve Ekle`}
              </button>
            </div>
          </form>
        )}

        {/* TAB 2: Bulk Direct URLs */}
        {mode === 'urls' && (
          <div className="mt-5 space-y-4">
            <p className="text-xs leading-relaxed text-[#A7B2C6]">
              Her satıra bir doğrudan ses bağlantısı veya izinli kaynak URL’si yazın
              (archive.org, freesound.org, commons.wikimedia.org, opengameart.org, lasonotheque.org,
              myinstants.com, sounddb.redmodding.org). Magic-byte doğrulaması başarısız HTML/bozuk bağlantılar reddedilir.
            </p>
            <textarea
              rows={6}
              value={urlsText}
              onChange={(e) => setUrlsText(e.target.value)}
              placeholder={'https://archive.org/download/...\nhttps://upload.wikimedia.org/wikipedia/commons/...'}
              className="font-mono-tabular w-full rounded-md border border-[#2B3140] bg-[#0E1117] p-3 text-xs text-[#E8ECF2] placeholder:text-[#5B6478] focus:border-[#D99B38] focus:outline-none"
            />

            {errorMsg && (
              <div className="rounded-md border border-[#5F2227] bg-[#241114] p-3 text-xs text-[#F87171]">
                {errorMsg}
              </div>
            )}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="h-9 rounded-md border border-[#2B3140] bg-[#161A23] px-4 text-xs font-medium text-[#CBD5E1] hover:bg-[#1D222E]"
              >
                İptal
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleExternalImportSubmit(urlsText)}
                className="h-9 rounded-md bg-[#D99B38] px-4 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F] disabled:opacity-50"
              >
                {submitting ? 'İndiriliyor ve Doğrulanıyor...' : 'URL’leri İndir ve Kataloğa Ekle'}
              </button>
            </div>
          </div>
        )}

        {/* TAB 3: Playground External Source Research Prompt & JSON Importer */}
        {mode === 'research_prompt' && (
          <div className="mt-5 space-y-4">
            <div className="rounded-md border border-[#212633] bg-[#0E1117] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-medium text-[#E8ECF2]">
                    1. Kaynak Keşif Promptu ({theme.name})
                  </span>
                  <span className="block text-[11px] text-[#8D97AB]">
                    İsteğe bağlı: Harici web keşif listesi içe aktarma.
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyPrompt()}
                    className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2B3140] bg-[#161A23] px-2.5 text-xs font-medium text-[#E8ECF2] hover:bg-[#1D222E]"
                  >
                    {copiedPrompt ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#4ADE80]" />
                        Kopyalandı
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Promptu Kopyala
                      </>
                    )}
                  </button>
                  <a
                    href={AI_STUDIO_PLAYGROUND_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2B3140] bg-[#161A23] px-2.5 text-xs font-medium text-[#D99B38] hover:bg-[#1D222E]"
                  >
                    Playground’u Aç
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              </div>
              <pre className="font-mono-tabular mt-2.5 max-h-36 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-[#9AA4B8]">
                {researchPrompt}
              </pre>
            </div>

            <div>
              <label htmlFor="source-json-input" className="block text-xs font-medium text-[#E8ECF2]">
                2. Kaynak Listesi JSON’unu Yapıştırın
              </label>
              <textarea
                id="source-json-input"
                rows={5}
                value={sourceJsonText}
                onChange={(e) => setSourceJsonText(e.target.value)}
                placeholder={'{\n  "sources": [\n    { "title": "...", "url": "https://archive.org/..." }\n  ]\n}'}
                className="font-mono-tabular mt-1.5 w-full rounded-md border border-[#2B3140] bg-[#0E1117] p-3 text-xs text-[#E8ECF2] placeholder:text-[#5B6478] focus:border-[#D99B38] focus:outline-none"
              />
            </div>

            {errorMsg && (
              <div className="rounded-md border border-[#5F2227] bg-[#241114] p-3 text-xs text-[#F87171]">
                {errorMsg}
              </div>
            )}

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="h-9 rounded-md border border-[#2B3140] bg-[#161A23] px-4 text-xs font-medium text-[#CBD5E1] hover:bg-[#1D222E]"
              >
                İptal
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleExternalImportSubmit(sourceJsonText)}
                className="h-9 rounded-md bg-[#D99B38] px-4 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F] disabled:opacity-50"
              >
                {submitting ? 'Kaynaklar İndiriliyor...' : 'JSON Kaynaklarını İçe Aktar'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
