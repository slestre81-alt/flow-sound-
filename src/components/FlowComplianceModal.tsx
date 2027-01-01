import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCheck2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { GAME_THEMES } from '../shared/themes';
import type {
  AppServerState,
  CurationScope,
  FlowComplianceReport,
  GameCode,
} from '../shared/types';

interface FlowComplianceModalProps {
  open: boolean;
  activeGame: GameCode;
  activeScope: CurationScope;
  themesState?: AppServerState['themes'];
  onClose: () => void;
}

export function FlowComplianceModal({
  open,
  activeGame,
  activeScope,
  themesState,
  onClose,
}: FlowComplianceModalProps) {
  const [selectedThemes, setSelectedThemes] = useState<GameCode[]>([activeGame]);
  const [scope, setScope] = useState<CurationScope>(activeScope);
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<FlowComplianceReport | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setSelectedThemes([activeGame]);
    setScope(activeScope);
  }, [open, activeGame, activeScope]);

  const runCheck = useCallback(async (themesToCheck: GameCode[], scopeToCheck: CurationScope) => {
    const seq = ++reqSeqRef.current;
    if (themesToCheck.length === 0) {
      setReport(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const qs = new URLSearchParams({
        themes: themesToCheck.join(','),
        scope: scopeToCheck,
      });
      const res = await fetch(`/api/export/compliance?${qs.toString()}`);
      const data = await res.json();
      if (seq !== reqSeqRef.current) return;
      if (!res.ok) throw new Error(data.error || 'Flow uygunluk kontrolü başarısız.');
      setReport(data as FlowComplianceReport);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Uygunluk kontrolü yapılamadı.');
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void runCheck(selectedThemes, scope);
  }, [open, selectedThemes, scope, runCheck]);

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

  const readyThemes = GAME_THEMES.filter(
    (t) => (themesState?.[t.code]?.finals.length ?? 0) > 0
  ).map((t) => t.code);

  const toggleTheme = (gc: GameCode) => {
    setSelectedThemes((prev) =>
      prev.includes(gc) ? prev.filter((x) => x !== gc) : [...prev, gc]
    );
  };

  const downloadHref =
    selectedThemes.length > 0
      ? `/api/export/zip?themes=${encodeURIComponent(
          selectedThemes.join(',')
        )}&scope=${encodeURIComponent(scope)}`
      : '#';

  const canDownload = Boolean(report && report.canDownload && selectedThemes.length > 0);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="flow-compliance-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-4"
    >
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col rounded-lg border border-[#2A3142] bg-[#12151C] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#212633] px-5 py-4">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#D99B38]">
              <FileCheck2 className="h-4 w-4" />
              <span>Paket İndirme Öncesi Doğrulama (v3.1.0)</span>
            </div>
            <h2 id="flow-compliance-title" className="mt-0.5 text-lg font-semibold text-[#F1F5F9]">
              Flow Uygunluk Kontrolü
            </h2>
            <p className="mt-0.5 text-xs text-[#8D97AB]">
              Manifest JSON Schema (Ajv Draft 2020-12), 48 kHz 16-bit WAV, tepe tavanı (-3 dBFS),
              SHA-256, CREDITS.txt ve eksik olay listesi tek ekranda doğrulanır.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Flow uygunluk kontrolünü kapat"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#8D97AB] hover:bg-[#1C212E] hover:text-[#F1F5F9]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Theme Selection & Scope */}
          <div className="rounded-md border border-[#212633] bg-[#0E1117] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#F1F5F9]">
                Pakete Dahil Edilecek Temalar
              </span>
              <div className="flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSelectedThemes([activeGame])}
                  className="text-[#D99B38] hover:underline"
                >
                  Yalnızca Aktif Tema
                </button>
                {readyThemes.length > 1 && (
                  <>
                    <span className="text-[#4B5567]">·</span>
                    <button
                      type="button"
                      onClick={() => setSelectedThemes(readyThemes)}
                      className="text-[#93C5FD] hover:underline"
                    >
                      Hazır Tüm Temalar ({readyThemes.length})
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {GAME_THEMES.map((t) => {
                const count = themesState?.[t.code]?.finals.length ?? 0;
                const checked = selectedThemes.includes(t.code);
                return (
                  <label
                    key={t.code}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded border px-2.5 py-2 text-xs transition-colors ${
                      checked
                        ? 'border-[#D99B38] bg-[#1C1811] text-[#F1F5F9]'
                        : 'border-[#212633] bg-[#12151C] text-[#8D97AB]'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTheme(t.code)}
                        className="h-3.5 w-3.5 accent-[#D99B38]"
                      />
                      <span className="truncate">{t.name}</span>
                    </span>
                    <span className="font-mono-tabular shrink-0 text-[11px] text-[#9AA4B8]">
                      {count}
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1B202C] pt-2.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-[#8D97AB]">Hedef Kapsam:</span>
                {(['ESSENTIAL', 'PREMIUM', 'COMPLETE'] as CurationScope[]).map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => setScope(sc)}
                    className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                      scope === sc
                        ? 'border-[#D99B38] bg-[#221B11] text-[#F1C97A]'
                        : 'border-[#242B3A] bg-[#12151C] text-[#8D97AB]'
                    }`}
                  >
                    {sc}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={loading || selectedThemes.length === 0}
                onClick={() => void runCheck(selectedThemes, scope)}
                className="inline-flex items-center gap-1 text-[11px] text-[#9AA4B8] hover:text-[#F1F5F9] disabled:opacity-45"
              >
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                Kontrolü Yenile
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="rounded border border-[#5F2227] bg-[#1C1013] p-3 text-xs text-[#FCA5A5]">
              {errorMsg}
            </div>
          )}

          {selectedThemes.length === 0 ? (
            <div className="rounded border border-[#242B3A] bg-[#0E1117] p-6 text-center text-xs text-[#8D97AB]">
              Uygunluk kontrolü için en az bir tema seçin.
            </div>
          ) : loading && !report ? (
            <div className="flex h-36 items-center justify-center gap-2 text-xs text-[#9AA4B8]">
              <Loader2 className="h-4 w-4 animate-spin text-[#D99B38]" />
              Manifest şeması, WAV dosyaları ve SHA-256 doğrulaması çalıştırılıyor...
            </div>
          ) : report ? (
            <div className="space-y-3">
              {/* Audit Summary Grid */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded border border-[#212633] bg-[#0E1117] p-3 text-xs">
                  <div className="text-[11px] text-[#8D97AB]">Ajv Şema (3.1.0)</div>
                  <div
                    className={`mt-1 font-mono-tabular text-sm font-semibold ${
                      report.ajvValid ? 'text-[#4ADE80]' : 'text-[#FCA5A5]'
                    }`}
                  >
                    {report.ajvValid ? 'PASS' : `FAIL (${report.ajvErrors.length})`}
                  </div>
                </div>
                <div className="rounded border border-[#212633] bg-[#0E1117] p-3 text-xs">
                  <div className="text-[11px] text-[#8D97AB]">Seçili / Hedef</div>
                  <div className="font-mono-tabular mt-1 text-sm font-semibold text-[#F1F5F9]">
                    {report.totalFiles} / {report.targetTotalFiles} WAV
                  </div>
                </div>
                <div className="rounded border border-[#212633] bg-[#0E1117] p-3 text-xs">
                  <div className="text-[11px] text-[#8D97AB]">Kişisel Kullanım</div>
                  <div className="font-mono-tabular mt-1 text-sm font-semibold text-[#E0B36B]">
                    {report.personalUseOnlySummary.personalUseOnlyCount} kişisel ·{' '}
                    {report.personalUseOnlySummary.commercialSafeCount} açık
                  </div>
                </div>
                <div className="rounded border border-[#212633] bg-[#0E1117] p-3 text-xs">
                  <div className="text-[11px] text-[#8D97AB]">CREDITS + Spec</div>
                  <div
                    className={`mt-1 font-mono-tabular text-sm font-semibold ${
                      report.creditsSummary.ready && report.specPresent
                        ? 'text-[#4ADE80]'
                        : 'text-[#FCA5A5]'
                    }`}
                  >
                    {report.creditsSummary.ready && report.specPresent ? 'Hazır' : 'Eksik'}
                  </div>
                </div>
              </div>

              {/* Red Blocking Errors */}
              {report.blockingErrors.length > 0 ? (
                <div className="rounded-md border border-[#6E252C] bg-[#1C1013] p-3.5 space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#FCA5A5]">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    <span>
                      İndirmeyi Engelleyen Hatalar ({report.blockingErrors.length})
                    </span>
                  </div>
                  <ul className="max-h-40 space-y-1 overflow-y-auto text-xs text-[#FECACA]">
                    {report.blockingErrors.map((err, i) => (
                      <li key={`${err.code}-${i}`} className="font-mono-tabular">
                        • [{err.code}] {err.message}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="flex items-center gap-2 rounded-md border border-[#1E4730] bg-[#0F1B14] px-3.5 py-2.5 text-xs text-[#86EFAC]">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>
                    Engelleyici hata yok: Şema (Ajv), WAV başlıkları (48 kHz 16-bit), tepe sınırı
                    (≤ -3 dBFS), gömülü kazanç, SHA-256 ve CREDITS.txt kontrolleri geçti.
                  </span>
                </div>
              )}

              {/* Yellow Non-Blocking Warnings */}
              {report.warnings.length > 0 && (
                <div className="rounded-md border border-[#5B4523] bg-[#19140B] p-3.5 space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#FCD34D]">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-[#D99B38]" />
                    <span>
                      Uyarılar ({report.warnings.length} — İndirmeyi Engellemez)
                    </span>
                  </div>
                  <ul className="max-h-44 space-y-1 overflow-y-auto text-xs text-[#FDE68A]">
                    {report.warnings.map((w, i) => (
                      <li key={`${w.code}-${i}`}>• {w.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Per-theme Summary + Missing Events */}
              <div className="rounded-md border border-[#212633] bg-[#0E1117] p-3.5 space-y-2 text-xs">
                <div className="font-semibold text-[#E8ECF2]">
                  Tema Bazlı Özet & MISSING Listesi ({report.packId})
                </div>
                {report.perTheme.map((pt) => {
                  const missingList = report.missingEventIdsByTheme[pt.gameCode] ?? [];
                  return (
                    <div
                      key={pt.gameCode}
                      className="rounded border border-[#1B202C] bg-[#12151C] px-3 py-2 space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#F1F5F9]">{pt.themeName}</span>
                        <span className="font-mono-tabular text-[11px] text-[#9AA4B8]">
                          {pt.selectedCount} WAV · ideal {pt.idealCount} · hedef dışı{' '}
                          {pt.outOfWindowCount} · KAYNAK_KISA {pt.kaynakKisaCount} · eksik{' '}
                          {pt.missingCoreCount}
                        </span>
                      </div>
                      {missingList.length > 0 && (
                        <div className="font-mono-tabular text-[11px] text-[#8D97AB]">
                          MISSING: {missingList.join(', ')}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#212633] px-5 py-3.5">
          <div className="text-[11px] text-[#8D97AB]">
            {report
              ? `Paket: ${report.packId} · ${report.personalUseOnlySummary.soundtrackCount} soundtrack kesiti`
              : 'Temalar seçildikten sonra otomatik denetlenir.'}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="h-9 rounded-md border border-[#2B3140] bg-[#161A23] px-4 text-xs font-medium text-[#CBD5E1] hover:bg-[#1D222E]"
            >
              Kapat
            </button>
            {canDownload ? (
              <a
                href={downloadHref}
                onClick={() => {
                  window.setTimeout(onClose, 250);
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#D99B38] px-4 text-xs font-semibold text-[#0B0D11] transition-colors hover:bg-[#E5AE4F]"
              >
                <Download className="h-3.5 w-3.5" />
                Flow 3.1.0 ZIP İndir ({report?.totalFiles ?? 0})
              </a>
            ) : (
              <button
                type="button"
                disabled
                className="inline-flex h-9 cursor-not-allowed items-center gap-1.5 rounded-md border border-[#242A38] bg-[#131720] px-4 text-xs font-medium text-[#6B768B]"
              >
                <Download className="h-3.5 w-3.5" />
                Flow 3.1.0 ZIP İndir
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
