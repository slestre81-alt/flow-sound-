import { useRef, useState } from 'react';
import {
  ArchiveRestore,
  ArrowUpCircle,
  BookmarkCheck,
  Download,
  ExternalLink,
  FileJson,
  Lock,
  Trash2,
} from 'lucide-react';
import type { BackupReminderStatus } from '../shared/rules';
import type {
  CandidateAudio,
  PortableChoicesExport,
  PortableThemeChoices,
  ThemeWorkspaceState,
} from '../shared/types';
import { WaveformPlayer } from './WaveformPlayer';

interface AdvancedInspectorProps {
  workspace: ThemeWorkspaceState;
  manifestJson: string;
  backupStatus?: BackupReminderStatus;
  activeAudioId: string | null;
  progressRatio: number;
  onTogglePlay: (id: string, audioUrl: string) => void;
  onSeek: (id: string, audioUrl: string, ratio: number) => void;
  onToggleReference: (candidateId: string, nextValue: boolean) => void;
  onPromoteCandidate: (candidateId: string, promoted: boolean) => void;
  onClearTheme: () => void;
  onRestoredBackup: (summary: string) => void;
}

type InspectorTab = 'candidates' | 'reels' | 'unreachable' | 'manifest';

function statusText(status: CandidateAudio['status']): string {
  switch (status) {
    case 'collected':
      return 'Orijinal Toplandı';
    case 'in_reel':
      return 'Audition Reel’de';
    case 'selected_pass1':
      return '1. Aşama Seçildi';
    case 'rejected_pass1':
      return '1. Aşamada Elendi';
    case 'approved_pass2':
      return '2. Aşama Onaylı';
    case 'rejected_pass2':
      return '2. Aşamada Elendi';
    case 'error':
      return 'Hata';
  }
}

export function AdvancedInspector({
  workspace,
  manifestJson,
  backupStatus,
  activeAudioId,
  progressRatio,
  onTogglePlay,
  onSeek,
  onToggleReference,
  onPromoteCandidate,
  onClearTheme,
  onRestoredBackup,
}: AdvancedInspectorProps) {
  const [subTab, setSubTab] = useState<InspectorTab>('candidates');
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [importingChoices, setImportingChoices] = useState(false);
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const choicesInputRef = useRef<HTMLInputElement | null>(null);

  const referenceOnlyCandidates = workspace.candidates.filter(
    (c) =>
      c.sourceClass === 'C' ||
      c.originType === 'original_soundtrack' ||
      (c.isReference && !c.promotedForFinal)
  );
  const pass1PoolCandidates = workspace.candidates.filter(
    (c) => !referenceOnlyCandidates.includes(c)
  );

  const allReels = [
    ...(workspace.referenceReel ? [workspace.referenceReel] : []),
    ...workspace.pass1Reels,
    ...(workspace.pass2Reel ? [workspace.pass2Reel] : []),
    ...(workspace.stressReel ? [workspace.stressReel] : []),
  ];

  const handleRestoreFile = async (file: File | null) => {
    if (!file) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const formData = new FormData();
      formData.append('backup', file);
      const res = await fetch('/api/backup/restore', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Yedek geri yüklenemedi.');
      const quarantineNote =
        Array.isArray(data.quarantinedFiles) && data.quarantinedFiles.length > 0
          ? `, ${data.quarantinedFiles.length} sahipsiz dosya karantinaya taşındı`
          : '';
      const reelNote =
        typeof data.restoredReels === 'number' && data.restoredReels > 0
          ? `, ${data.restoredReels} reel dosyası yedekten okundu`
          : '';
      onRestoredBackup(
        `Çalışma alanı yedeği geri yüklendi (${data.restoredCandidates} orijinal aday, ${data.restoredFinals} final WAV${reelNote}${quarantineNote}).`
      );
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Geri yükleme hatası.');
    } finally {
      setRestoring(false);
      if (backupInputRef.current) backupInputRef.current.value = '';
    }
  };

  const handleImportChoicesFile = async (file: File | null) => {
    if (!file) return;
    setImportingChoices(true);
    setRestoreError(null);
    try {
      const parsed = JSON.parse(await file.text()) as
        | Partial<PortableChoicesExport>
        | Partial<PortableThemeChoices>;
      let targetChoices: PortableThemeChoices | undefined;
      if (parsed && typeof parsed === 'object' && 'themes' in parsed && parsed.themes) {
        targetChoices = parsed.themes[workspace.gameCode];
      } else if (parsed && typeof parsed === 'object' && 'slotSelections' in parsed) {
        targetChoices = parsed as PortableThemeChoices;
      }
      if (!targetChoices) {
        throw new Error(`${workspace.gameCode} temasına ait seçim kaydı bu JSON dosyasında bulunamadı.`);
      }

      const res = await fetch(`/api/choices/${encodeURIComponent(workspace.gameCode)}/reapply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ choices: targetChoices }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Seçimler içe aktarılamadı.');
      const skippedCount = Array.isArray(data.skippedSlots) ? data.skippedSlots.length : 0;
      onRestoredBackup(
        `Taşınabilir seçimler uygulandı (${data.appliedSlots ?? 0} slot, ${
          data.matchedFavorites ?? 0
        } favori, ${skippedCount} eşleşmeyen).`
      );
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Seçim JSON dosyası okunamadı.');
    } finally {
      setImportingChoices(false);
      if (choicesInputRef.current) choicesInputRef.current.value = '';
    }
  };

  return (
    <section aria-label="Gelişmiş Teknik Denetim Paneli" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#212633] pb-4">
        <div
          role="tablist"
          aria-label="Denetim sekmeleri"
          className="flex flex-wrap items-center gap-1 rounded-md border border-[#212633] bg-[#0F1218] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'candidates'}
            onClick={() => setSubTab('candidates')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'candidates'
                ? 'bg-[#1D2330] text-[#F1F5F9]'
                : 'text-[#8D97AB] hover:text-[#E8ECF2]'
            }`}
          >
            Orijinal Adaylar ({workspace.candidates.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'reels'}
            onClick={() => setSubTab('reels')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'reels'
                ? 'bg-[#1D2330] text-[#F1F5F9]'
                : 'text-[#8D97AB] hover:text-[#E8ECF2]'
            }`}
          >
            Reel & Referans Manifestleri ({allReels.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'unreachable'}
            onClick={() => setSubTab('unreachable')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'unreachable'
                ? 'bg-[#1D2330] text-[#F1F5F9]'
                : 'text-[#8D97AB] hover:text-[#E8ECF2]'
            }`}
          >
            Erişilemeyen / Hak Kaydı ({workspace.unreachableSources.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'manifest'}
            onClick={() => setSubTab('manifest')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'manifest'
                ? 'bg-[#1D2330] text-[#F1F5F9]'
                : 'text-[#8D97AB] hover:text-[#E8ECF2]'
            }`}
          >
            manifest.json (V3)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {backupStatus && (
            <span className="font-mono-tabular text-[11px] text-[#8D97AB]">
              {backupStatus.lastBackupLabel}
            </span>
          )}
          <a
            href="/api/backup/export"
            className={`inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-xs font-medium whitespace-nowrap ${
              backupStatus?.needsBackup
                ? 'border-[#7A5B26] bg-[#241E14] text-[#F1C97A] hover:bg-[#2F2618]'
                : 'border-[#2B3140] bg-[#161A23] text-[#E8ECF2] hover:bg-[#1D222E]'
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            Tam Yedek İndir (.zip)
          </a>

          <input
            ref={backupInputRef}
            type="file"
            accept=".zip,application/zip"
            onChange={(e) => void handleRestoreFile(e.target.files?.[0] ?? null)}
            className="sr-only"
          />
          <button
            type="button"
            disabled={restoring}
            onClick={() => backupInputRef.current?.click()}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:bg-[#1D222E] disabled:opacity-50 whitespace-nowrap"
          >
            <ArchiveRestore className="h-3.5 w-3.5" />
            {restoring ? 'Geri Yükleniyor...' : 'Yedek Geri Yükle'}
          </button>

          <a
            href={`/api/choices/export?gameCode=${encodeURIComponent(workspace.gameCode)}&download=1`}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38] whitespace-nowrap"
          >
            <FileJson className="h-3.5 w-3.5 text-[#D99B38]" />
            Seçimleri Dışa Aktar (.json)
          </a>

          <input
            ref={choicesInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleImportChoicesFile(e.target.files?.[0] ?? null)}
            className="sr-only"
          />
          <button
            type="button"
            disabled={importingChoices}
            onClick={() => choicesInputRef.current?.click()}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38] disabled:opacity-50 whitespace-nowrap"
          >
            <FileJson className="h-3.5 w-3.5" />
            {importingChoices ? 'Uygulanıyor...' : 'Seçimleri İçe Aktar (.json)'}
          </button>

          {(workspace.candidates.length > 0 || workspace.finals.length > 0) && (
            <button
              type="button"
              onClick={onClearTheme}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#3A2327] bg-[#1A1114] px-3 text-xs font-medium text-[#FCA5A5] transition-colors hover:bg-[#26161A] whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Temayı Temizle
            </button>
          )}
        </div>
      </div>

      {restoreError && (
        <div className="rounded-md border border-[#5F2227] bg-[#241114] p-3 text-xs text-[#FCA5A5]">
          {restoreError}
        </div>
      )}

      {subTab === 'candidates' && (
        <div className="space-y-5">
          {workspace.candidates.length === 0 ? (
            <p className="py-10 text-center text-sm text-[#8D97AB]">
              Henüz toplanmış orijinal ses adayı yok. Orijinal ses dosyaları mastering sonrasında da
              otomatik olarak silinmez.
            </p>
          ) : (
            <>
              {referenceOnlyCandidates.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between border-b border-[#212633] pb-1.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#86EFAC]">
                      Yalnızca Referans Havuzu — reference_reel ({referenceOnlyCandidates.length})
                    </h3>
                    <span className="text-[11px] text-[#7B869B]">
                      Pass-1 aday listesi ve Neon analizinden hariç tutulur
                    </span>
                  </div>
                  {referenceOnlyCandidates.map((cand) => {
                    const isLocalDirect =
                      cand.isUserUploaded === true ||
                      (!cand.isMetadataOnly &&
                        cand.cacheStatus !== 'cached_full' &&
                        cand.cacheStatus !== 'cached_partial' &&
                        !cand.audioDownloadUrl &&
                        Boolean(cand.storedFilename));
                    const audioUrl =
                      isLocalDirect && cand.storedFilename
                        ? `/api/audio/candidate/${cand.gameCode}/${encodeURIComponent(
                            cand.storedFilename
                          )}`
                        : `/api/catalog/candidate/${cand.gameCode}/${encodeURIComponent(
                            cand.id
                          )}/audio?mode=preview`;
                    const isClassC =
                      cand.sourceClass === 'C' || cand.originType === 'original_soundtrack';
                    const isPromotableAB =
                      !isClassC && (cand.sourceClass === 'A' || cand.sourceClass === 'B');
                    return (
                      <div
                        key={cand.id}
                        className="rounded-lg border border-[#1E3A2F] bg-[#101619] p-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#8D97AB]">
                              <span className="font-mono-tabular font-semibold text-[#D99B38]">
                                {cand.id}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular font-semibold text-[#4ADE80]">
                                {cand.referenceId || 'REF'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">
                                Sınıf {cand.sourceClass ?? 'F'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{cand.sourceName}</span>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#F59E0B]">{cand.licenseInfo}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">
                                {cand.dsp.durationSec.toFixed(2)}s
                              </span>
                            </div>
                            <h4 className="mt-1 text-sm font-semibold text-[#F1F5F9]">
                              {cand.sourceTitle}
                            </h4>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {isClassC ? (
                              <span
                                title="Sınıf C soundtrack tam parça olarak referans terfisine kapalıdır; ancak Katalog akışındaki Parça Seçici ile kesit çıkarıp olaya atayabilirsiniz."
                                className="inline-flex h-8 items-center gap-1.5 rounded border border-[#47252B] bg-[#1C1215] px-2.5 text-xs font-medium text-[#FCA5A5]"
                              >
                                <Lock className="h-3.5 w-3.5" />
                                Sınıf C (Katalog Parça Seçici)
                              </span>
                            ) : isPromotableAB ? (
                              <button
                                type="button"
                                onClick={() => onPromoteCandidate(cand.id, true)}
                                className="inline-flex h-8 items-center gap-1.5 rounded border border-[#5B451B] bg-[#1F1A10] px-2.5 text-xs font-medium text-[#FCD34D] transition-colors hover:bg-[#2B2314] whitespace-nowrap"
                              >
                                <ArrowUpCircle className="h-3.5 w-3.5" />
                                Finale Terfi Ettir (Kişisel)
                              </button>
                            ) : null}

                            <button
                              type="button"
                              onClick={() => onToggleReference(cand.id, !cand.isReference)}
                              className="inline-flex h-8 items-center gap-1.5 rounded border border-[#1E4631] bg-[#0F1A14] px-2.5 text-xs font-medium text-[#86EFAC] transition-colors hover:bg-[#15241C] whitespace-nowrap"
                            >
                              <BookmarkCheck className="h-3.5 w-3.5" />
                              Referans (REF)
                            </button>
                          </div>
                        </div>

                        <div className="mt-3">
                          <WaveformPlayer
                            id={`cand_${cand.id}`}
                            label={cand.sourceTitle}
                            audioUrl={audioUrl}
                            peaks={cand.dsp.waveformPeaks}
                            durationSec={cand.dsp.durationSec}
                            activeAudioId={activeAudioId}
                            progressRatio={progressRatio}
                            onTogglePlay={onTogglePlay}
                            onSeek={onSeek}
                            compact
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-[#212633] pb-1.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA4B8]">
                    Pass-1 Aday Havuzu ({pass1PoolCandidates.length})
                  </h3>
                </div>
                {pass1PoolCandidates.map((cand) => {
                  const isLocalDirect =
                    cand.isUserUploaded === true ||
                    (!cand.isMetadataOnly &&
                      cand.cacheStatus !== 'cached_full' &&
                      cand.cacheStatus !== 'cached_partial' &&
                      !cand.audioDownloadUrl &&
                      Boolean(cand.storedFilename));
                  const audioUrl =
                    isLocalDirect && cand.storedFilename
                      ? `/api/audio/candidate/${cand.gameCode}/${encodeURIComponent(
                          cand.storedFilename
                        )}`
                      : `/api/catalog/candidate/${cand.gameCode}/${encodeURIComponent(
                          cand.id
                        )}/audio?mode=preview`;
                  return (
                    <div
                      key={cand.id}
                      className="rounded-lg border border-[#212633] bg-[#12151C] p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#8D97AB]">
                            <span className="font-mono-tabular font-semibold text-[#D99B38]">
                              {cand.id}
                            </span>
                            {cand.isReference && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono-tabular font-semibold text-[#4ADE80]">
                                  {cand.referenceId || 'REF'}
                                </span>
                              </>
                            )}
                            {cand.promotedForFinal && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-[#FCD34D]">
                                  Terfi Edildi (personalUseOnly)
                                </span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">
                              Sınıf {cand.sourceClass ?? 'F'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {cand.targetEventHint && cand.targetEventHint !== 'auto'
                                ? cand.targetEventHint
                                : cand.targetCategoryHint === 'start'
                                ? 'Başlangıç İpucu'
                                : cand.targetCategoryHint === 'end'
                                ? 'Tamamlanma İpucu'
                                : 'Otomatik'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{cand.sourceName}</span>
                            <span aria-hidden="true">·</span>
                            <span className={cand.licenseVerified ? '' : 'text-[#F59E0B]'}>
                              {cand.licenseInfo}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">
                              {cand.dsp.durationSec.toFixed(2)}s /{' '}
                              {(cand.dsp.sampleRateHz / 1000).toFixed(1)} kHz /{' '}
                              {cand.dsp.channels === 2 ? 'Stereo' : 'Mono'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{statusText(cand.status)}</span>
                          </div>
                          <h4 className="mt-1 text-sm font-semibold text-[#F1F5F9]">
                            {cand.sourceTitle}
                          </h4>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <a
                            href={`${audioUrl}?download=1`}
                            download={cand.storedFilename}
                            className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2B3140] bg-[#161A23] px-2.5 text-xs font-medium text-[#E8ECF2] transition-colors hover:bg-[#1D222E] whitespace-nowrap"
                          >
                            <Download className="h-3.5 w-3.5" />
                            İndir
                          </a>

                          {cand.promotedForFinal && (
                            <button
                              type="button"
                              onClick={() => onPromoteCandidate(cand.id, false)}
                              className="inline-flex h-8 items-center gap-1.5 rounded border border-[#5B451B] bg-[#1F1A10] px-2.5 text-xs font-medium text-[#FCD34D] transition-colors hover:bg-[#2B2314] whitespace-nowrap"
                            >
                              Terfiyi Geri Al
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => onToggleReference(cand.id, !cand.isReference)}
                            className={`inline-flex h-8 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                              cand.isReference
                                ? 'border-[#1E4631] bg-[#0F1A14] text-[#86EFAC] hover:bg-[#15241C]'
                                : 'border-[#2B3140] bg-[#161A23] text-[#CBD5E1] hover:bg-[#1D222E]'
                            }`}
                          >
                            <BookmarkCheck className="h-3.5 w-3.5" />
                            {cand.isReference ? 'Referans (REF)' : 'Referans Yap'}
                          </button>

                          {cand.sourceUrl.startsWith('https://') && (
                            <a
                              href={cand.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs text-[#9AA4B8] hover:text-[#F1F5F9]"
                            >
                              Kaynak
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </div>

                      <div className="mt-3">
                        <WaveformPlayer
                          id={`cand_${cand.id}`}
                          label={cand.sourceTitle}
                          audioUrl={audioUrl}
                          peaks={cand.dsp.waveformPeaks}
                          durationSec={cand.dsp.durationSec}
                          activeAudioId={activeAudioId}
                          progressRatio={progressRatio}
                          onTogglePlay={onTogglePlay}
                          onSeek={onSeek}
                          compact
                        />
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#7B869B]">
                        <span className="font-mono-tabular">
                          Peak {cand.dsp.peakDbfs.toFixed(1)} dBFS
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">
                          RMS {cand.dsp.rmsDbfs.toFixed(1)} dBFS
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">
                          Aktif {cand.dsp.activeStartSec.toFixed(2)}–{cand.dsp.activeEndSec.toFixed(2)} s
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">{cand.segments.length} reel kesiti</span>
                        {cand.gameEventName && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular text-[#9AA4B8]">
                              Event: {cand.gameEventName}
                            </span>
                          </>
                        )}
                        {cand.magicFormat && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">{cand.magicFormat.toUpperCase()}</span>
                          </>
                        )}
                      </div>

                      {cand.rejectionReason && (
                        <p className="mt-2 text-xs text-[#FCA5A5]">
                          Elenme gerekçesi: {cand.rejectionReason}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {subTab === 'reels' && (
        <div className="space-y-4">
          {allReels.length === 0 ? (
            <p className="py-10 text-center text-sm text-[#8D97AB]">
              Henüz oluşturulmuş Audition Reel veya Referans Reel yok.
            </p>
          ) : (
            allReels.map((batch) => (
              <div
                key={batch.batchId}
                className="rounded-lg border border-[#212633] bg-[#12151C] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono-tabular text-xs font-semibold text-[#D99B38]">
                      {batch.batchId} (
                      {batch.pass === 1
                        ? '1. Aşama Aday Reel'
                        : batch.pass === 2
                        ? '2. Aşama Final Reel'
                        : batch.pass === 'reference'
                        ? 'Doğrulanmış Referans Reel'
                        : 'Etkileşim Stres Testi Reel'}
                      )
                    </span>
                    <div className="mt-0.5 font-mono-tabular text-xs text-[#8D97AB]">
                      {batch.entries.length} kayıt · {batch.totalReelDurationSec.toFixed(1)} sn ·{' '}
                      {(batch.fileSizeBytes / 1024).toFixed(0)} KB MP3
                    </div>
                  </div>
                  <a
                    href={`/api/reel/${batch.gameCode}/${encodeURIComponent(
                      batch.batchId
                    )}/bundle.zip`}
                    className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:bg-[#1D222E]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Paketi İndir (.zip)
                  </a>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#212633] text-[#8D97AB]">
                      <tr>
                        <th className="py-1.5 pr-3 font-medium">ID</th>
                        <th className="py-1.5 pr-3 font-medium">Reel Aralığı</th>
                        <th className="py-1.5 pr-3 font-medium">Orijinal Ofset</th>
                        <th className="py-1.5 pr-3 font-medium">Başlık</th>
                        <th className="py-1.5 font-medium">Lisans</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1A1F2B] text-[#CBD5E1]">
                      {batch.entries.map((e, i) => (
                        <tr key={`${batch.batchId}-${e.candidateId}-${i}`}>
                          <td className="font-mono-tabular py-1.5 pr-3 text-[#D99B38]">
                            {e.candidateId}
                          </td>
                          <td className="font-mono-tabular py-1.5 pr-3">
                            {e.reelStartSec.toFixed(2)}–{e.reelEndSec.toFixed(2)}s
                          </td>
                          <td className="font-mono-tabular py-1.5 pr-3">
                            {e.sourceOffsetSec.toFixed(2)}s (top.{' '}
                            {e.originalTotalDurationSec.toFixed(2)}s)
                          </td>
                          <td className="py-1.5 pr-3 truncate max-w-[240px]">{e.title}</td>
                          <td className="py-1.5 text-[#8D97AB]">{e.licenseInfo}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {subTab === 'unreachable' && (
        <div className="space-y-3">
          {workspace.unreachableSources.length === 0 ? (
            <p className="py-10 text-center text-sm text-[#8D97AB]">
              Erişilemeyen veya hak kısıtlı kaynak kaydı yok.
            </p>
          ) : (
            workspace.unreachableSources.map((rec) => (
              <div
                key={rec.id}
                className="rounded-lg border border-[#212633] bg-[#12151C] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold text-[#F1F5F9]">{rec.sourceName}</h4>
                  {rec.url.startsWith('https://') && (
                    <a
                      href={rec.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-[#D99B38] hover:underline"
                    >
                      {rec.url}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
                <p className="mt-2 text-xs leading-relaxed text-[#CBD5E1]">{rec.reason}</p>
                <p className="mt-1.5 text-xs leading-relaxed text-[#8D97AB]">{rec.rightsNote}</p>
              </div>
            ))
          )}
        </div>
      )}

      {subTab === 'manifest' && (
        <pre className="font-mono-tabular max-h-[520px] overflow-auto rounded-lg border border-[#212633] bg-[#0E1117] p-4 text-xs leading-relaxed text-[#CBD5E1]">
          {manifestJson}
        </pre>
      )}
    </section>
  );
}
