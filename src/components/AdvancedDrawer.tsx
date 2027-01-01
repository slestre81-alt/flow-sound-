import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileJson,
  HardDrive,
  Loader2,
  Package,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { AI_STUDIO_PLAYGROUND_URL, GAME_THEME_MAP } from '../shared/themes';
import type { BackupReminderStatus } from '../shared/rules';
import type {
  AudioCacheStats,
  BackupSizeEstimate,
  CurationScope,
  DiscoveredGameEvent,
  GameCode,
  SourcePreference,
  SourceRegistryEntry,
  ThemeWorkspaceState,
  ValidationIssue,
} from '../shared/types';
import { AdvancedInspector } from './AdvancedInspector';
import { findDuplicateFinalAssignments } from '../shared/rules';
import { FinalSoundCard } from './FinalSoundCard';
import { InteractionSimulator } from './InteractionSimulator';
import { SourceRegistryPanel } from './SourceRegistryPanel';

export type AdvancedDrawerTab = 'playground' | 'registry' | 'simulator' | 'inspector';

interface AdvancedDrawerProps {
  open: boolean;
  initialTab?: AdvancedDrawerTab;
  gameCode: GameCode;
  workspace: ThemeWorkspaceState;
  scope: CurationScope;
  registry: SourceRegistryEntry[];
  discoveredEvents: DiscoveredGameEvent[];
  backupStatus?: BackupReminderStatus;
  backupEstimate: BackupSizeEstimate | null;
  activeAudioId: string | null;
  progressRatio: number;
  onClose: () => void;
  onRefreshState: () => Promise<void>;
  onNotify: (notice: { tone: 'info' | 'error' | 'success'; text: string; detail?: string }) => void;
  onTogglePlay: (id: string, audioUrl: string) => void;
  onSeek: (id: string, audioUrl: string, ratio: number) => void;
  onVerifyRegistry: () => Promise<void>;
  isVerifyingRegistry: boolean;
  onToggleReference: (candidateId: string, nextValue: boolean) => void;
  onPromoteCandidate: (candidateId: string, promoted: boolean) => void;
  onClearTheme: () => Promise<void>;
  autoPlayFamilyPreview?: boolean;
  onFamilyPreviewConsumed?: () => void;
}

export function AdvancedDrawer({
  open,
  initialTab = 'playground',
  gameCode,
  workspace,
  scope,
  registry,
  discoveredEvents,
  backupStatus,
  backupEstimate,
  activeAudioId,
  progressRatio,
  onClose,
  onRefreshState,
  onNotify,
  onTogglePlay,
  onSeek,
  onVerifyRegistry,
  isVerifyingRegistry,
  onToggleReference,
  onPromoteCandidate,
  onClearTheme,
  autoPlayFamilyPreview,
  onFamilyPreviewConsumed,
}: AdvancedDrawerProps) {
  const [tab, setTab] = useState<AdvancedDrawerTab>(initialTab);
  const [manifestJson, setManifestJson] = useState<string>('{}');
  const [cacheStats, setCacheStats] = useState<AudioCacheStats | null>(null);
  const [pruningCache, setPruningCache] = useState(false);

  // Playground Pass 1 / Pass 2 local UI state
  const [sourcePreference, setSourcePreference] = useState<SourcePreference>('both');
  const [isResearching, setIsResearching] = useState(false);
  const [isRebuildingReel, setIsRebuildingReel] = useState(false);
  const [isBuildingStressReel, setIsBuildingStressReel] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedPromptBatchId, setExpandedPromptBatchId] = useState<string | null>(null);

  const [pass1JsonInput, setPass1JsonInput] = useState('');
  const [isMasteringPass1, setIsMasteringPass1] = useState(false);
  const [pass1Issues, setPass1Issues] = useState<ValidationIssue[]>([]);
  const [pass1CorrectionPrompt, setPass1CorrectionPrompt] = useState<string | null>(null);
  const pass1JsonFileRef = useRef<HTMLInputElement | null>(null);

  const [pass2JsonInput, setPass2JsonInput] = useState('');
  const [isApplyingPass2, setIsApplyingPass2] = useState(false);
  const [pass2Issues, setPass2Issues] = useState<ValidationIssue[]>([]);
  const [pass2CorrectionPrompt, setPass2CorrectionPrompt] = useState<string | null>(null);
  const [pass2Summary, setPass2Summary] = useState<string[]>([]);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
    }
  }, [open, initialTab]);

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

  useEffect(() => {
    setPass1Issues([]);
    setPass1CorrectionPrompt(null);
    setPass2Issues([]);
    setPass2CorrectionPrompt(null);
    setPass2Summary([]);
  }, [gameCode]);

  const fetchCacheStats = useCallback(async () => {
    try {
      const res = await fetch('/api/catalog/cache/stats');
      if (res.ok) {
        setCacheStats((await res.json()) as AudioCacheStats);
      }
    } catch {
      // Ignore
    }
  }, []);

  const fetchManifest = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/manifest?gameCode=${encodeURIComponent(gameCode)}&scope=${encodeURIComponent(scope)}`
      );
      if (res.ok) {
        setManifestJson(JSON.stringify(await res.json(), null, 2));
      }
    } catch {
      // Ignore
    }
  }, [gameCode, scope]);

  useEffect(() => {
    if (!open) return;
    if (tab === 'inspector') {
      void fetchManifest();
      void fetchCacheStats();
    }
  }, [open, tab, fetchManifest, fetchCacheStats]);

  if (!open) return null;

  const theme = GAME_THEME_MAP[gameCode];

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 2000);
    } catch {
      onNotify({
        tone: 'info',
        text: 'Pano erişimi engellendi; metni kutudan seçip kopyalayabilirsiniz.',
      });
    }
  };

  const handleResearch = async () => {
    setIsResearching(true);
    try {
      const res = await fetch('/api/research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameCode, sourcePreference, scope }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Otomatik araştırma başarısız oldu.');
      await onRefreshState();
      onNotify({
        tone: 'success',
        text: `${theme.name}: ${data.addedCandidates?.length ?? 0} yeni aday indirildi ve Pass-1 Reel güncellendi.`,
      });
    } catch (err) {
      onNotify({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Araştırma başarısız.',
      });
    } finally {
      setIsResearching(false);
    }
  };

  const handleRebuildPass1Reel = async (onlyUnreviewed: boolean) => {
    setIsRebuildingReel(true);
    try {
      const res = await fetch(`/api/reel/${encodeURIComponent(gameCode)}/build`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope, onlyUnreviewed }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Analiz paketi oluşturulamadı.');
      await onRefreshState();
      onNotify({
        tone: 'success',
        text: onlyUnreviewed
          ? 'Yalnızca yeni seslerden Pass-1 Audition Reel üretildi.'
          : 'Pass-1 Audition Reel yeniden oluşturuldu.',
      });
    } catch (err) {
      onNotify({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Paket üretilemedi.',
      });
    } finally {
      setIsRebuildingReel(false);
    }
  };

  const handleImportPass1Json = async () => {
    if (!pass1JsonInput.trim()) {
      setPass1Issues([{ field: 'json', message: 'Lütfen Gemini Neon JSON çıktısını yapıştırın.' }]);
      return;
    }
    setIsMasteringPass1(true);
    setPass1Issues([]);
    setPass1CorrectionPrompt(null);
    try {
      const res = await fetch('/api/analysis/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameCode, rawJson: pass1JsonInput }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.validation) {
          setPass1Issues(data.validation.issues || []);
          setPass1CorrectionPrompt(data.validation.correctionPrompt || null);
        } else {
          setPass1Issues([{ field: 'server', message: data.error || 'JSON doğrulaması başarısız.' }]);
        }
        return;
      }
      await onRefreshState();
      onNotify({
        tone: 'success',
        text: `${data.masteredCount} final WAV dosyası Neon Pass-1 kararlarından master edildi.`,
      });
    } catch (err) {
      setPass1Issues([
        { field: 'network', message: err instanceof Error ? err.message : 'Mastering başarısız.' },
      ]);
    } finally {
      setIsMasteringPass1(false);
    }
  };

  const handleImportPass2Json = async () => {
    if (!pass2JsonInput.trim()) {
      setPass2Issues([{ field: 'json', message: 'Lütfen 2. aşama inceleme JSON çıktısını yapıştırın.' }]);
      return;
    }
    setIsApplyingPass2(true);
    setPass2Issues([]);
    setPass2CorrectionPrompt(null);
    setPass2Summary([]);
    try {
      const res = await fetch('/api/analysis/import-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameCode, rawJson: pass2JsonInput }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.validation) {
          setPass2Issues(data.validation.issues || []);
          setPass2CorrectionPrompt(data.validation.correctionPrompt || null);
        } else {
          setPass2Issues([{ field: 'server', message: data.error || '2. aşama doğrulaması başarısız.' }]);
        }
        return;
      }
      await onRefreshState();
      setPass2Summary(Array.isArray(data.summary) ? data.summary : []);
      onNotify({
        tone: 'success',
        text: '2. aşama estetik inceleme kararları uygulandı.',
      });
    } catch (err) {
      setPass2Issues([
        { field: 'network', message: err instanceof Error ? err.message : '2. aşama isteği başarısız.' },
      ]);
    } finally {
      setIsApplyingPass2(false);
    }
  };

  const handleBuildStressReel = async () => {
    setIsBuildingStressReel(true);
    try {
      const res = await fetch(`/api/reel/${encodeURIComponent(gameCode)}/stress`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Stres testi reel oluşturulamadı.');
      await onRefreshState();
      onNotify({
        tone: 'success',
        text: 'Etkileşim stres testi MP3 paketi hazırlandı.',
      });
    } catch (err) {
      onNotify({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Stres testi hatası.',
      });
    } finally {
      setIsBuildingStressReel(false);
    }
  };

  const handlePruneCache = async (clearAll: boolean) => {
    setPruningCache(true);
    try {
      const res = await fetch('/api/catalog/cache/prune', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearAll }),
      });
      const data = await res.json();
      if (data.stats) setCacheStats(data.stats as AudioCacheStats);
      await onRefreshState();
      onNotify({
        tone: 'success',
        text: clearAll
          ? 'Aday ses önbelleği temizlendi (metadata ve kullanıcı yüklemeleri korundu).'
          : 'Aday ses önbelleği boyut sınırına göre budandı.',
      });
    } catch {
      onNotify({ tone: 'error', text: 'Önbellek temizlenemedi.' });
    } finally {
      setPruningCache(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="advanced-drawer-title"
      className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-xs"
    >
      <div className="flex h-full w-full max-w-5xl flex-col border-l border-[#242B3A] bg-[#0B0D11] shadow-2xl">
        {/* Drawer Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#212633] bg-[#12151C] px-5 py-4">
          <div>
            <h2 id="advanced-drawer-title" className="text-base font-semibold text-[#F1F5F9]">
              Gelişmiş Araçlar — {theme.name}
            </h2>
            <p className="mt-0.5 text-xs text-[#8D97AB]">
              Neon Playground Pass-1/2 JSON akışı, Kaynak Defteri, Oyun İçi Simülatör ve Önbellek / Yedek Yönetimi
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Gelişmiş çekmecesini kapat"
            className="flex h-8 w-8 items-center justify-center rounded border border-[#2B3140] bg-[#161A23] text-[#8D97AB] hover:text-[#F1F5F9]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Sub-navigation Tabs */}
        <div className="flex flex-wrap items-center gap-1 border-b border-[#212633] bg-[#0E1117] px-5 py-2">
          {(
            [
              ['playground', 'Neon Playground Akışı'],
              ['registry', 'Kaynak Defteri & Kimlik'],
              ['simulator', `Simülatör (${workspace.finals.length})`],
              ['inspector', 'Denetim, Yedek & Önbellek'],
            ] as Array<[AdvancedDrawerTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === id
                  ? 'bg-[#1D2330] text-[#F1F5F9]'
                  : 'text-[#8D97AB] hover:text-[#E8ECF2]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Drawer Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5 space-y-6">
          {tab === 'playground' && (
            <div className="space-y-6">
              {/* Step 1 & 2: Reel Build */}
              <div className="rounded-lg border border-[#212633] bg-[#12151C] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-[#F1F5F9]">
                      1. Pass-1 Audition Reel &amp; Harici Araştırma
                    </h3>
                    <p className="mt-1 text-xs text-[#8D97AB]">
                      İsterseniz aday havuzundan Pass-1 Audition Reel (.zip + prompt) üretip Gemini
                      Playground’a yükleyebilir, JSON çıktısını aşağıdan içe aktarabilirsiniz.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Araştırma kaynak tercihi"
                      value={sourcePreference}
                      onChange={(e) => setSourcePreference(e.target.value as SourcePreference)}
                      className="h-9 rounded border border-[#2B3140] bg-[#0E1117] px-2.5 text-xs text-[#E8ECF2]"
                    >
                      <option value="both">Orijinal + Lisanslı Alternatif</option>
                      <option value="original_first">Önce Orijinal</option>
                      <option value="licensed_fallback">Yalnızca Lisanslı</option>
                    </select>
                    <button
                      type="button"
                      disabled={isResearching}
                      onClick={() => void handleResearch()}
                      className="inline-flex h-9 items-center gap-1.5 rounded bg-[#1F2636] px-3 text-xs font-medium text-[#F1F5F9] hover:bg-[#2A3348] disabled:opacity-50"
                    >
                      {isResearching && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Tam İndirmeli Araştır
                    </button>
                    <button
                      type="button"
                      disabled={isRebuildingReel || workspace.candidates.length === 0}
                      onClick={() => void handleRebuildPass1Reel(false)}
                      className="inline-flex h-9 items-center gap-1.5 rounded border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38] disabled:opacity-50"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Pass-1 Reel Üret
                    </button>
                  </div>
                </div>

                {workspace.pass1Reels.length > 0 && (
                  <div className="space-y-2.5">
                    {workspace.pass1Reels.map((batch) => {
                      const promptExpanded = expandedPromptBatchId === batch.batchId;
                      return (
                        <div
                          key={batch.batchId}
                          className="rounded border border-[#242B3A] bg-[#0E1117] p-3.5 space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-mono-tabular text-xs text-[#CBD5E1]">
                              <span className="font-semibold text-[#D99B38]">{batch.batchId}</span>{' '}
                              · {batch.entries.length} aday · {batch.totalReelDurationSec.toFixed(1)}s
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <a
                                href={`/api/reel/${batch.gameCode}/${encodeURIComponent(
                                  batch.batchId
                                )}/bundle.zip`}
                                className="inline-flex h-8 items-center gap-1.5 rounded bg-[#D99B38] px-3 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F]"
                              >
                                <Package className="h-3.5 w-3.5" />
                                Paketi İndir (.zip)
                              </a>
                              <button
                                type="button"
                                onClick={() => void copyText(batch.batchId, batch.promptText)}
                                className="inline-flex h-8 items-center gap-1 rounded border border-[#2B3140] bg-[#161A23] px-2.5 text-xs text-[#E8ECF2]"
                              >
                                {copiedId === batch.batchId ? (
                                  <Check className="h-3.5 w-3.5 text-[#4ADE80]" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                                Prompt
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedPromptBatchId(promptExpanded ? null : batch.batchId)
                                }
                                className="inline-flex h-8 items-center rounded border border-[#2B3140] bg-[#161A23] px-2.5 text-xs text-[#9AA4B8]"
                              >
                                {promptExpanded ? 'Gizle' : 'Önizle'}
                              </button>
                              <a
                                href={AI_STUDIO_PLAYGROUND_URL}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex h-8 items-center gap-1 rounded border border-[#5B4523] bg-[#1F1A12] px-2.5 text-xs text-[#F1C97A]"
                              >
                                Playground
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            </div>
                          </div>
                          {promptExpanded && (
                            <pre className="font-mono-tabular max-h-40 overflow-auto whitespace-pre-wrap rounded border border-[#1B202C] bg-[#0B0D11] p-2.5 text-[11px] text-[#9AA4B8]">
                              {batch.promptText}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Pass 1 JSON Import */}
              <div className="rounded-lg border border-[#212633] bg-[#12151C] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[#F1F5F9]">
                      2. Pass-1 Neon JSON İçe Aktar &amp; Master Yap
                    </h3>
                    <p className="text-xs text-[#8D97AB]">
                      V3 44-olay veya V2 start/end JSON çıktısını doğrular ve orijinal seslerden WAV üretir.
                    </p>
                  </div>
                  <div>
                    <input
                      ref={pass1JsonFileRef}
                      type="file"
                      accept=".json,application/json,text/plain"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (f) setPass1JsonInput(await f.text());
                        if (pass1JsonFileRef.current) pass1JsonFileRef.current.value = '';
                      }}
                      className="sr-only"
                    />
                    <button
                      type="button"
                      onClick={() => pass1JsonFileRef.current?.click()}
                      className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2B3140] bg-[#161A23] px-3 text-xs text-[#E8ECF2]"
                    >
                      <FileJson className="h-3.5 w-3.5" />
                      JSON Dosyası Yükle
                    </button>
                  </div>
                </div>

                <textarea
                  rows={5}
                  aria-label="Pass-1 Neon JSON çıktısı"
                  value={pass1JsonInput}
                  onChange={(e) => {
                    setPass1JsonInput(e.target.value);
                    setPass1Issues([]);
                    setPass1CorrectionPrompt(null);
                  }}
                  placeholder={`{\n  "batchId": "${workspace.pass1Reels[0]?.batchId ?? `${theme.idPrefix}-B01`}",\n  "themeId": "${theme.code}",\n  "selections": [ ... ]\n}`}
                  className="font-mono-tabular w-full rounded border border-[#2B3140] bg-[#0E1117] p-3 text-xs text-[#E8ECF2] placeholder:text-[#5B6478] focus:border-[#D99B38] focus:outline-none"
                />

                {pass1Issues.length > 0 && (
                  <div className="rounded border border-[#5F2227] bg-[#1C1013] p-3 text-xs text-[#FECACA] space-y-1.5">
                    <div className="flex items-center gap-1.5 font-semibold text-[#FCA5A5]">
                      <AlertCircle className="h-3.5 w-3.5" />
                      JSON Doğrulama Hatası ({pass1Issues.length})
                    </div>
                    {pass1Issues.map((iss, i) => (
                      <div key={i}>
                        <span className="font-mono-tabular text-[#F87171]">[{iss.field}]</span>{' '}
                        {iss.message}
                      </div>
                    ))}
                    {pass1CorrectionPrompt && (
                      <button
                        type="button"
                        onClick={() => void copyText('corr_p1', pass1CorrectionPrompt)}
                        className="inline-flex h-7 items-center gap-1 rounded border border-[#5B4523] bg-[#251E14] px-2.5 text-[11px] text-[#F1C97A]"
                      >
                        <Copy className="h-3 w-3" />
                        {copiedId === 'corr_p1' ? 'Kopyalandı' : 'Düzeltme Promptunu Kopyala'}
                      </button>
                    )}
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={isMasteringPass1 || workspace.candidates.length === 0}
                    onClick={() => void handleImportPass1Json()}
                    className="inline-flex h-9 items-center gap-1.5 rounded bg-[#D99B38] px-4 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F] disabled:opacity-50"
                  >
                    {isMasteringPass1 ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Wand2 className="h-3.5 w-3.5" />
                    )}
                    JSON’u Doğrula ve Master Yap
                  </button>
                </div>
              </div>

              {/* Pass 2 Review + Stress Reel */}
              {workspace.finals.length > 0 && (
                <div className="rounded-lg border border-[#212633] bg-[#12151C] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-[#F1F5F9]">
                      3. Stres Testi &amp; 2. Aşama Estetik İnceleme
                    </h3>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isBuildingStressReel}
                        onClick={() => void handleBuildStressReel()}
                        className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2B3140] bg-[#161A23] px-3 text-xs text-[#E8ECF2]"
                      >
                        <Activity className="h-3.5 w-3.5 text-[#D99B38]" />
                        {isBuildingStressReel ? 'Hazırlanıyor...' : 'Stres Testi Reel Üret'}
                      </button>
                      {workspace.stressReel && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              onTogglePlay(
                                'stress_reel',
                                `/api/audio/reel/${gameCode}/${encodeURIComponent(
                                  workspace.stressReel!.reelFilename
                                )}`
                              )
                            }
                            className="inline-flex h-8 items-center gap-1 rounded border border-[#2B3140] bg-[#161A23] px-2.5 text-xs text-[#E8ECF2]"
                          >
                            {activeAudioId === 'stress_reel' ? (
                              <Square className="h-3 w-3 fill-current text-[#D99B38]" />
                            ) : (
                              <Play className="h-3 w-3 fill-current" />
                            )}
                            Stres Dinle
                          </button>
                          <a
                            href={`/api/reel/${gameCode}/${encodeURIComponent(
                              workspace.stressReel.batchId
                            )}/bundle.zip`}
                            className="inline-flex h-8 items-center gap-1 rounded border border-[#5B4523] bg-[#1F1A12] px-2.5 text-xs text-[#F1C97A]"
                          >
                            <Download className="h-3 w-3" />
                            Stres ZIP
                          </a>
                        </>
                      )}
                    </div>
                  </div>

                  {workspace.pass2Reel && (
                    <div className="space-y-3 border-t border-[#1D2230] pt-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={`/api/reel/${workspace.pass2Reel.gameCode}/${encodeURIComponent(
                            workspace.pass2Reel.batchId
                          )}/bundle.zip`}
                          className="inline-flex h-8 items-center gap-1.5 rounded bg-[#D99B38] px-3 text-xs font-semibold text-[#0B0D11]"
                        >
                          <Package className="h-3.5 w-3.5" />
                          Pass-2 Paketi (.zip)
                        </a>
                        <button
                          type="button"
                          onClick={() =>
                            void copyText('p2_prompt', workspace.pass2Reel?.promptText ?? '')
                          }
                          className="inline-flex h-8 items-center gap-1 rounded border border-[#2B3140] bg-[#161A23] px-2.5 text-xs text-[#E8ECF2]"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          {copiedId === 'p2_prompt' ? 'Kopyalandı' : 'Pass-2 Prompt'}
                        </button>
                      </div>

                      <textarea
                        rows={4}
                        aria-label="2. Aşama Estetik İnceleme JSON"
                        value={pass2JsonInput}
                        onChange={(e) => {
                          setPass2JsonInput(e.target.value);
                          setPass2Issues([]);
                        }}
                        placeholder="Pass-2 review JSON çıktısını yapıştırın..."
                        className="font-mono-tabular w-full rounded border border-[#2B3140] bg-[#0E1117] p-3 text-xs text-[#E8ECF2]"
                      />

                      {pass2Issues.length > 0 && (
                        <div className="rounded border border-[#5F2227] bg-[#1C1013] p-2.5 text-xs text-[#FECACA]">
                          {pass2Issues.map((iss, i) => (
                            <div key={i}>
                              [{iss.field}] {iss.message}
                            </div>
                          ))}
                        </div>
                      )}
                      {pass2Summary.length > 0 && (
                        <ul className="rounded border border-[#1E4631] bg-[#0F1A14] p-2.5 text-xs text-[#86EFAC] space-y-1">
                          {pass2Summary.map((line, i) => (
                            <li key={i}>{line}</li>
                          ))}
                        </ul>
                      )}

                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={isApplyingPass2}
                          onClick={() => void handleImportPass2Json()}
                          className="inline-flex h-8 items-center rounded bg-[#D99B38] px-3.5 text-xs font-semibold text-[#0B0D11]"
                        >
                          {isApplyingPass2 ? 'Uygulanıyor...' : '2. Aşama Kararlarını Uygula'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Quick Final WAV Cards Preview */}
                  <div className="space-y-3 border-t border-[#1D2230] pt-3">
                    <div className="text-xs font-semibold text-[#9AA4B8]">
                      Mastered Final WAV Dosyaları ({workspace.finals.length})
                    </div>
                    <div className="grid grid-cols-1 gap-3">
                      {(() => {
                        const dupMap = findDuplicateFinalAssignments(workspace.finals);
                        return workspace.finals.map((asset) => {
                          const slotKey = `${asset.gameCode}:${asset.eventId ?? asset.category}:${asset.slotIndex}`;
                          return (
                            <FinalSoundCard
                              key={asset.id}
                              asset={asset}
                              candidate={workspace.candidates.find((c) => c.id === asset.candidateId)}
                              duplicateWarning={dupMap.get(slotKey)?.messageTr}
                              activeAudioId={activeAudioId}
                              progressRatio={progressRatio}
                              onTogglePlay={onTogglePlay}
                              onSeek={onSeek}
                            />
                          );
                        });
                      })()}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'registry' && (
            <SourceRegistryPanel
              gameCode={gameCode}
              scope={scope}
              registry={registry}
              discoveredEvents={discoveredEvents}
              isVerifying={isVerifyingRegistry}
              onVerifyRegistry={() => void onVerifyRegistry()}
            />
          )}

          {tab === 'simulator' && (
            <InteractionSimulator
              gameCode={gameCode}
              gameName={theme.name}
              scope={scope}
              finals={workspace.finals}
              classGainOffsetsDb={workspace.classGainOffsetsDb}
              autoPlayFamilyPreview={autoPlayFamilyPreview}
              onFamilyPreviewConsumed={onFamilyPreviewConsumed}
              onRefreshState={onRefreshState}
              onNotify={onNotify}
            />
          )}

          {tab === 'inspector' && (
            <div className="space-y-5">
              {/* Audio Cache & Backup Telemetry Strip */}
              <div className="rounded-lg border border-[#212633] bg-[#12151C] p-4 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <HardDrive className="mt-0.5 h-4 w-4 text-[#D99B38]" />
                  <div className="text-xs">
                    <div className="font-semibold text-[#F1F5F9]">
                      On-Demand Ses Önbelleği ve Yedek Boyut İlkesi
                    </div>
                    <div className="font-mono-tabular mt-1 text-[#9AA4B8]">
                      {cacheStats
                        ? `Önbellek: ${(cacheStats.usedBytes / (1024 * 1024)).toFixed(1)} MB / ${(
                            cacheStats.maxBytes /
                            (1024 * 1024)
                          ).toFixed(0)} MB (${cacheStats.cachedFileCount} dosya) · Kullanıcı yüklemeleri: ${(
                            cacheStats.pinnedUploadBytes /
                            (1024 * 1024)
                          ).toFixed(1)} MB`
                        : 'Önbellek verisi yükleniyor...'}
                    </div>
                    {backupEstimate && (
                      <div className="font-mono-tabular mt-0.5 text-[11px] text-[#7B869B]">
                        Tahmini tam yedek: {(backupEstimate.totalEstimatedZipBytes / (1024 * 1024)).toFixed(2)} MB (
                        {backupEstimate.finalCount} final + {backupEstimate.userUploadCount} kullanıcı
                        yüklemesi · {(backupEstimate.excludedCandidateCacheBytes / (1024 * 1024)).toFixed(1)} MB
                        aday ses önbelleği hariç)
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={pruningCache}
                    onClick={() => void handlePruneCache(false)}
                    className="h-8 rounded border border-[#2B3140] bg-[#161A23] px-3 text-xs text-[#E8ECF2] hover:border-[#D99B38] disabled:opacity-50"
                  >
                    Önbelleği Buda (LRU)
                  </button>
                  <button
                    type="button"
                    disabled={pruningCache}
                    onClick={() => void handlePruneCache(true)}
                    className="inline-flex h-8 items-center gap-1 rounded border border-[#3A2327] bg-[#1A1114] px-3 text-xs text-[#FCA5A5] hover:bg-[#26161A] disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    Önbelleği Boşalt
                  </button>
                </div>
              </div>

              <AdvancedInspector
                workspace={workspace}
                manifestJson={manifestJson}
                backupStatus={backupStatus}
                activeAudioId={activeAudioId}
                progressRatio={progressRatio}
                onTogglePlay={onTogglePlay}
                onSeek={onSeek}
                onToggleReference={onToggleReference}
                onPromoteCandidate={onPromoteCandidate}
                onClearTheme={() => void onClearTheme()}
                onRestoredBackup={(summary) => {
                  void onRefreshState();
                  onNotify({ tone: 'success', text: summary });
                }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
