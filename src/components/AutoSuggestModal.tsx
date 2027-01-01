import { useEffect, useState } from 'react';
import { Check, Loader2, Scissors, Sparkles, X } from 'lucide-react';
import { GAME_THEME_MAP } from '../shared/themes';
import type { CandidateAudio, CurationScope, GameCode, SoundEventId } from '../shared/types';

interface AutoSuggestPick {
  eventId: SoundEventId;
  variantIndex: 1 | 2 | 3;
  candidateId: string;
  candidateTitle: string;
  score: number;
  badges: string[];
  isSoundtrackSlice: boolean;
}

interface AutoSuggestNeedsSliceItem {
  eventId: SoundEventId;
  candidateId: string;
  candidateTitle: string;
  durationSec: number;
  score: number;
  status: 'parça seçimi gerekli';
  badges: string[];
}

interface AutoSuggestPlanResponse {
  picks: AutoSuggestPick[];
  needsSliceSuggestions: AutoSuggestNeedsSliceItem[];
  skippedAlreadyFilled: number;
  emptyNoGameOwnEvents: SoundEventId[];
}

interface AutoSuggestModalProps {
  open: boolean;
  gameCode: GameCode;
  scope: CurationScope;
  candidates: CandidateAudio[];
  onClose: () => void;
  onApplied: (summaryText: string) => void;
  onOpenSliceForCandidate: (candidate: CandidateAudio, eventId: SoundEventId) => void;
}

export function AutoSuggestModal({
  open,
  gameCode,
  scope,
  candidates,
  onClose,
  onApplied,
  onOpenSliceForCandidate,
}: AutoSuggestModalProps) {
  const [includeOptional, setIncludeOptional] = useState(false);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [plan, setPlan] = useState<AutoSuggestPlanResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setErrorMsg(null);
    fetch(`/api/catalog/${encodeURIComponent(gameCode)}/auto-suggest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apply: false, scope, includeOptional }),
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Öneri planı hesaplanamadı.'))))
      .then((data) => {
        if (active) setPlan(data as AutoSuggestPlanResponse);
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(err instanceof Error ? err.message : 'Öneri planı alınamadı.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, gameCode, scope, includeOptional]);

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

  const handleConfirmApply = async () => {
    setApplying(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/catalog/${encodeURIComponent(gameCode)}/auto-suggest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apply: true, scope, includeOptional }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Öneriler uygulanamadı.');
      const appliedCount = Number(data.appliedCount ?? 0);
      const skippedCount = Array.isArray(data.skippedReasons) ? data.skippedReasons.length : 0;
      onApplied(
        `${theme.name}: ${appliedCount} boş olay slotuna Oyunun Kendi Sesleri önerisi uygulandı${
          skippedCount > 0 ? ` (${skippedCount} atlandı)` : ''
        }.`
      );
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Uygulama hatası.');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auto-suggest-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-[#2A3142] bg-[#12151C] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#D99B38]">
              <Sparkles className="h-3.5 w-3.5" />
              <span>Önerilenleri Uygula (Sadece Boş Slotlar)</span>
            </div>
            <h2 id="auto-suggest-title" className="mt-1 text-lg font-semibold text-[#F1F5F9]">
              {theme.name} — {gameCode === 'paper' ? 'Organik Stok Planı' : 'Oyunun Kendi Sesleri Planı'} ({scope})
            </h2>
            <p className="mt-0.5 text-xs text-[#8D97AB]">
              {gameCode === 'paper'
                ? 'Paper bir oyun olmadığından doğrulanmış CC0/açık organik stok adayları ana kaynak olarak önerilir. Elektronik/synth/beep negatifleri ve vokalli parçalar (start/end) otomatik seçilmez; aynı ses birden çok olaya atanmaz.'
                : 'Yalnızca Oyunun Kendi Sesleri (Sınıf A/B/C · ≤15 sn) benzersiz olarak boş slotlara önerilir. Mevcut dolu slotlar ezilmez; stok, soundboard, aynı serinin diğer oyunları ve vokalli start/end adayları otomatik seçilmez.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Öneri penceresini kapat"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#8D97AB] hover:bg-[#1C212E] hover:text-[#F1F5F9]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <label className="mt-4 inline-flex cursor-pointer items-center gap-2 text-xs text-[#CBD5E1]">
          <input
            type="checkbox"
            checked={includeOptional}
            onChange={(e) => setIncludeOptional(e.target.checked)}
            className="h-4 w-4 accent-[#D99B38]"
          />
          Grup D opsiyonel olayları (9 olay) da dahil et
        </label>

        {errorMsg && (
          <div className="mt-4 rounded border border-[#5F2227] bg-[#1C1013] p-3 text-xs text-[#FCA5A5]">
            {errorMsg}
          </div>
        )}

        {loading || !plan ? (
          <div className="flex h-40 items-center justify-center gap-2 text-xs text-[#9AA4B8]">
            <Loader2 className="h-4 w-4 animate-spin text-[#D99B38]" />
            Aday puanları ve süre uyumu hesaplanıyor...
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-3 gap-2 rounded border border-[#212633] bg-[#0E1117] p-3 text-xs">
              <div>
                <div className="text-[11px] text-[#8D97AB]">Doğrudan Atanacak</div>
                <div className="font-mono-tabular mt-0.5 text-base font-semibold text-[#4ADE80]">
                  {plan.picks.length} slot
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#8D97AB]">Parça Seçimi Gerekli</div>
                <div className="font-mono-tabular mt-0.5 text-base font-semibold text-[#D99B38]">
                  {plan.needsSliceSuggestions.length} olay
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#8D97AB]">Korunan Dolu · Boş</div>
                <div className="font-mono-tabular mt-0.5 text-base font-semibold text-[#CBD5E1]">
                  {plan.skippedAlreadyFilled} · {plan.emptyNoGameOwnEvents.length}
                </div>
              </div>
            </div>

            {plan.picks.length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[#E8ECF2]">
                  Otomatik Atanmaya Hazır Seçimler ({plan.picks.length})
                </h3>
                <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                  {plan.picks.map((pick) => (
                    <div
                      key={`${pick.eventId}-${pick.variantIndex}`}
                      className="flex items-center justify-between gap-2 rounded border border-[#1E3A2F] bg-[#0F1714] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-tabular font-semibold text-[#4ADE80]">
                            {pick.eventId} 0{pick.variantIndex}
                          </span>
                          <span className="font-mono-tabular text-[#D99B38]">
                            {pick.candidateId}
                          </span>
                          <span className="truncate text-[#F1F5F9]">{pick.candidateTitle}</span>
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-[#8D97AB]">
                          {pick.badges.join(' · ')}
                        </div>
                      </div>
                      <span className="font-mono-tabular shrink-0 text-xs font-semibold text-[#F1F5F9]">
                        {pick.score}/100
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {plan.needsSliceSuggestions.length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[#E0B36B]">
                  Uzun OST — Parça Seçimi Gerekli ({plan.needsSliceSuggestions.length})
                </h3>
                <p className="text-[11px] text-[#8D97AB]">
                  15 sn üzeri OST dosyaları otomatik atanmaz; Soundtrack Parça Seçici ile kesit
                  çıkarabilirsiniz.
                </p>
                <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                  {plan.needsSliceSuggestions.map((item) => {
                    const cand = candidates.find((c) => c.id === item.candidateId);
                    return (
                      <div
                        key={`${item.eventId}-${item.candidateId}`}
                        className="flex items-center justify-between gap-2 rounded border border-[#4D3B1A] bg-[#17130D] px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono-tabular font-semibold text-[#D99B38]">
                              {item.eventId}
                            </span>
                            <span className="font-mono-tabular text-[#CBD5E1]">
                              {item.candidateId}
                            </span>
                            <span className="truncate text-[#F1F5F9]">{item.candidateTitle}</span>
                          </div>
                          <div className="font-mono-tabular mt-0.5 text-[11px] text-[#9AA4B8]">
                            {item.durationSec.toFixed(0)} s · {item.status}
                          </div>
                        </div>
                        {cand && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenSliceForCandidate(cand, item.eventId);
                            }}
                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded border border-[#5B4523] bg-[#1F1A12] px-2.5 text-[11px] font-medium text-[#F1C97A] hover:bg-[#2A2216]"
                          >
                            <Scissors className="h-3 w-3" />
                            Parça Seç
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {plan.emptyNoGameOwnEvents.length > 0 && (
              <div className="rounded border border-[#212633] bg-[#0E1117] p-3 text-xs">
                <div className="font-medium text-[#9AA4B8]">
                  Oyun Kaynaklı Kısa Aday Bulunmayan Olaylar ({plan.emptyNoGameOwnEvents.length})
                </div>
                <p className="mt-1 font-mono-tabular text-[11px] text-[#7B869B]">
                  {plan.emptyNoGameOwnEvents.join(', ')}
                </p>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 border-t border-[#1D2230] pt-4">
              <button
                type="button"
                onClick={onClose}
                disabled={applying}
                className="h-9 rounded-md border border-[#2B3140] bg-[#161A23] px-4 text-xs font-medium text-[#CBD5E1] hover:bg-[#1D222E]"
              >
                Kapat
              </button>
              <button
                type="button"
                disabled={applying || plan.picks.length === 0}
                onClick={() => void handleConfirmApply()}
                className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#D99B38] px-4 text-xs font-semibold text-[#0B0D11] hover:bg-[#E5AE4F] disabled:opacity-50"
              >
                {applying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                {applying ? 'Uygulanıyor...' : `Onayla ve ${plan.picks.length} Slot Uygula`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
