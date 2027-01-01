import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RefreshCw, X } from 'lucide-react';
import { SOUND_EVENT_GROUPS } from '../shared/taxonomy';
import type {
  CoverageMatrixCell,
  CoverageMatrixResponse,
  CoverageMatrixStatus,
  GameCode,
  SoundEventGroup,
  SoundEventId,
} from '../shared/types';

interface CoverageMatrixDrawerProps {
  open: boolean;
  activeGame: GameCode;
  onClose: () => void;
  onJumpToCell: (gameCode: GameCode, eventId: SoundEventId) => void;
}

type MatrixStatusFilter =
  | 'all'
  | 'game_own'
  | 'stock_only'
  | 'insufficient'
  | 'alias'
  | 'not_found'
  | 'unassigned';

function getCellTone(status: CoverageMatrixStatus): string {
  switch (status) {
    case 'YETERLİ (oyun sesi)':
      return 'border-[#1E4730] bg-[#0F1B14] text-[#86EFAC] hover:border-[#2C6B47]';
    case 'YETERLİ (yalnızca stok/soundboard)':
      return 'border-[#54401B] bg-[#18140D] text-[#E9C478] hover:border-[#7B5D27]';
    case 'ALİAS İLE DOLU':
      return 'border-[#2B3D5E] bg-[#111723] text-[#93C5FD] hover:border-[#425E8F]';
    case 'YETERSİZ':
      return 'border-[#4D3422] bg-[#18120F] text-[#FDBA74] hover:border-[#754E33]';
    case 'BULUNAMADI':
      return 'border-[#232836] bg-[#0D1017] text-[#6B768B] hover:border-[#394257]';
  }
}

export function CoverageMatrixDrawer({
  open,
  activeGame,
  onClose,
  onJumpToCell,
}: CoverageMatrixDrawerProps) {
  const [matrix, setMatrix] = useState<CoverageMatrixResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [groupFilter, setGroupFilter] = useState<SoundEventGroup | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<MatrixStatusFilter>('all');
  const [searchText, setSearchText] = useState('');
  const reqSeqRef = useRef(0);

  const fetchMatrix = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/catalog/matrix');
      const data = await res.json();
      if (seq !== reqSeqRef.current) return;
      if (!res.ok) throw new Error(data.error || 'Matris verisi alınamadı.');
      setMatrix(data as CoverageMatrixResponse);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Matris yüklenemedi.');
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (open) {
      void fetchMatrix();
    }
  }, [open, fetchMatrix]);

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

  const filteredRows = useMemo(() => {
    if (!matrix) return [];
    const q = searchText.trim().toLowerCase();
    return matrix.rows.filter((row) => {
      if (groupFilter !== 'all' && row.group !== groupFilter) return false;
      if (q && !`${row.eventId} ${row.labelTr}`.toLowerCase().includes(q)) return false;
      if (statusFilter === 'all') return true;
      const activeCell = row.cells[activeGame];
      const cells = Object.values(row.cells);
      switch (statusFilter) {
        case 'game_own':
          return activeCell?.status === 'YETERLİ (oyun sesi)';
        case 'stock_only':
          return activeCell?.status === 'YETERLİ (yalnızca stok/soundboard)';
        case 'insufficient':
          return activeCell?.status === 'YETERSİZ';
        case 'alias':
          return cells.some((c) => c.status === 'ALİAS İLE DOLU');
        case 'not_found':
          return activeCell?.status === 'BULUNAMADI';
        case 'unassigned':
          return activeCell ? activeCell.selectedSlotCount < activeCell.requiredSlotCount : false;
        default:
          return true;
      }
    });
  }, [matrix, groupFilter, statusFilter, searchText, activeGame]);

  if (!open) return null;

  const renderCellMeta = (cell: CoverageMatrixCell) => {
    const adapterCaps =
      matrix?.summaries[cell.gameCode]?.sourceTotalsByAdapter
        ? Object.values(matrix.summaries[cell.gameCode]!.sourceTotalsByAdapter!)
        : [];
    const hasCapped = adapterCaps.some((a) => a?.isCapped);

    return (
      <button
        type="button"
        onClick={() => {
          onJumpToCell(cell.gameCode, cell.eventId);
          onClose();
        }}
        title={`${cell.gameCode} · ${cell.eventId} — ${cell.status}${
          cell.reasonTr ? `\n${cell.reasonTr}` : ''
        }${hasCapped ? '\nKaynak taraması adaptör tavanında' : ''}`}
        className={`flex w-full flex-col gap-1 rounded border px-2 py-1.5 text-left transition-colors ${getCellTone(
          cell.status
        )}`}
      >
        <div className="flex items-center justify-between gap-1 text-[11px]">
          <span className="font-mono-tabular font-semibold">
            {cell.isAliasCovered
              ? cell.aliasBadgeText ?? 'alias dolu'
              : `${cell.candidateCount} aday`}
          </span>
          <span className="font-mono-tabular text-[10px] opacity-85">
            {cell.selectedSlotCount}/{cell.requiredSlotCount}
          </span>
        </div>

        {cell.isAliasCovered && cell.aliasTargetEventId ? (
          <div className="font-mono-tabular truncate text-[10px] opacity-85">
            → {cell.aliasTargetEventId}
          </div>
        ) : (
          <div className="font-mono-tabular truncate text-[10px] opacity-80">
            O:{cell.sourceBreakdown.gameOwn} D:{cell.sourceBreakdown.otherGame} S:
            {cell.sourceBreakdown.soundboard} K:{cell.sourceBreakdown.stock}
          </div>
        )}

        <div className="flex items-center justify-between gap-1 text-[10px] opacity-75">
          <span className="truncate">
            {cell.status === 'YETERLİ (oyun sesi)'
              ? `Yeterli (oyun) · ideal ${cell.idealWindowCount ?? 0}`
              : cell.status === 'YETERLİ (yalnızca stok/soundboard)'
              ? `Yeterli (stok) · ideal ${cell.idealWindowCount ?? 0}`
              : cell.status === 'ALİAS İLE DOLU'
              ? 'Alias'
              : cell.status === 'YETERSİZ'
              ? `Yetersiz${(cell.idealWindowCount ?? 0) > 0 ? ` · ideal ${cell.idealWindowCount}` : ''}`
              : 'Yok'}
          </span>
          {cell.bestDurationSec !== undefined ? (
            <span className="font-mono-tabular shrink-0">{cell.bestDurationSec.toFixed(1)}s</span>
          ) : cell.needsSliceCount > 0 ? (
            <span className="font-mono-tabular shrink-0 text-[#D99B38]">
              {cell.needsSliceCount} OST
            </span>
          ) : null}
        </div>
      </button>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="matrix-drawer-title"
      className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-xs"
    >
      <div className="flex h-full w-full max-w-[96vw] flex-col border-l border-[#242B3A] bg-[#0B0D11] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#212633] bg-[#12151C] px-5 py-4">
          <div>
            <h2 id="matrix-drawer-title" className="text-base font-semibold text-[#F1F5F9]">
              44 × 7 Kapsam Matrisi ve Kaynak Tavanları
            </h2>
            <p className="mt-0.5 text-xs text-[#8D97AB]">
              Oyun içi (O), aynı serinin başka oyunu (D), soundboard (S) ve stok (K) dağılımı ·
              Hücreye tıklayarak ilgili oyunun olayına geçebilirsiniz.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchMatrix()}
              disabled={loading}
              className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:border-[#D99B38] disabled:opacity-50"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Yenile
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Kapsam matrisini kapat"
              className="flex h-8 w-8 items-center justify-center rounded border border-[#2B3140] bg-[#161A23] text-[#8D97AB] hover:text-[#F1F5F9]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary Strip & Adapter Cap Telemetry */}
        {matrix && (
          <div className="border-b border-[#212633] bg-[#0E1117] px-5 py-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
              {matrix.themes.map((gc) => {
                const s = matrix.summaries[gc];
                const adapters = s.sourceTotalsByAdapter
                  ? Object.values(s.sourceTotalsByAdapter).filter((a) => Boolean(a))
                  : [];
                const cappedAdapters = adapters.filter((a) => a && (a.isCapped || a.capLabel));
                const isCurrent = gc === activeGame;
                return (
                  <div
                    key={gc}
                    className={`rounded border p-2.5 text-xs ${
                      isCurrent
                        ? 'border-[#D99B38] bg-[#17140E]'
                        : 'border-[#212633] bg-[#12151C]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-[#F1F5F9] truncate">{s.themeName}</span>
                      <span className="font-mono-tabular text-[11px] text-[#D99B38]">
                        {s.selectedSlotTotal}/{s.requiredCoreSlots}
                      </span>
                    </div>
                    <div className="font-mono-tabular mt-1 text-[11px] text-[#9AA4B8]">
                      35 çekirdek: {s.coveredCoreCount}/35 · ideal pencerede{' '}
                      {s.idealWindowEventsCount ?? 0} · alias {s.aliasCoveredCount}
                    </div>
                    <div className="font-mono-tabular mt-0.5 text-[10px] text-[#7B869B]">
                      Oyn:{s.gameOwnTotal} · Diğer:{s.otherGameCount} · Snd:{s.soundboardCount} ·
                      Stok:{s.stockCount}
                    </div>
                    {cappedAdapters.length > 0 && (
                      <div className="font-mono-tabular mt-1 text-[10px] text-[#E0B36B]">
                        {cappedAdapters
                          .map(
                            (a) =>
                              `${a!.adapterId}: ${a!.capLabel ?? `tavan: ≥${a!.fetchedCount}`}${
                                a!.reportedTotalCount ? ` / ${a!.reportedTotalCount}` : ''
                              }`
                          )
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Filter Row */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="Olay grubu filtresi"
                  value={groupFilter}
                  onChange={(e) => setGroupFilter(e.target.value as SoundEventGroup | 'all')}
                  className="h-8 rounded border border-[#2B3140] bg-[#12151C] px-2.5 text-xs text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
                >
                  <option value="all">Tüm Gruplar (44)</option>
                  {SOUND_EVENT_GROUPS.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.labelTr}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Durum filtresi"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as MatrixStatusFilter)}
                  className="h-8 rounded border border-[#2B3140] bg-[#12151C] px-2.5 text-xs text-[#E8ECF2] focus:border-[#D99B38] focus:outline-none"
                >
                  <option value="all">Tüm Durumlar</option>
                  <option value="game_own">Aktif Tema: Yeterli (Oyun Sesi)</option>
                  <option value="stock_only">Aktif Tema: Yeterli (Stok/Soundboard)</option>
                  <option value="insufficient">Aktif Tema: Yetersiz</option>
                  <option value="alias">Herhangi Bir Tema: Alias İle Dolu</option>
                  <option value="not_found">Aktif Tema: Bulunamadı</option>
                  <option value="unassigned">Aktif Tema: Slotu Eksik</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="search"
                  aria-label="Matris olayı ara"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Olay adı veya ID ara..."
                  className="h-8 w-56 rounded border border-[#2B3140] bg-[#12151C] px-2.5 text-xs text-[#E8ECF2] placeholder:text-[#6B768B] focus:border-[#D99B38] focus:outline-none"
                />
                <span className="font-mono-tabular text-xs text-[#8D97AB]">
                  {filteredRows.length}/{matrix.rows.length} satır
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Matrix Grid */}
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {errorMsg && (
            <div className="rounded border border-[#5F2227] bg-[#1C1013] p-3 text-xs text-[#FCA5A5]">
              {errorMsg}
            </div>
          )}

          {loading && !matrix ? (
            <div className="flex h-48 items-center justify-center gap-2 text-xs text-[#9AA4B8]">
              <Loader2 className="h-4 w-4 animate-spin text-[#D99B38]" />
              44 × 7 Matris hesaplanıyor...
            </div>
          ) : matrix ? (
            <table className="w-full min-w-[1060px] border-separate border-spacing-1 text-xs">
              <thead className="sticky top-0 z-10 bg-[#0B0D11]">
                <tr>
                  <th className="w-56 border-b border-[#212633] px-2 py-2 text-left font-medium text-[#8D97AB]">
                    Olay (44)
                  </th>
                  {matrix.themes.map((gc) => (
                    <th
                      key={gc}
                      className={`border-b border-[#212633] px-2 py-2 text-left font-medium ${
                        gc === activeGame ? 'text-[#D99B38]' : 'text-[#9AA4B8]'
                      }`}
                    >
                      {matrix.summaries[gc].themeName}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => (
                  <tr key={row.eventId}>
                    <td className="align-top rounded border border-[#1B202C] bg-[#12151C] px-2.5 py-2">
                      <div className="font-mono-tabular font-semibold text-[#F1F5F9]">
                        {row.eventId}
                      </div>
                      <div className="truncate text-[11px] text-[#8D97AB]" title={row.labelTr}>
                        {row.labelTr}
                      </div>
                      <div className="font-mono-tabular mt-0.5 text-[10px] text-[#6B768B]">
                        {row.importance} · {row.optional ? 'opsiyonel' : 'çekirdek'} · eşik{' '}
                        {row.targetThreshold}
                      </div>
                    </td>
                    {matrix.themes.map((gc) => (
                      <td key={gc} className="align-top">
                        {renderCellMeta(row.cells[gc])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      </div>
    </div>
  );
}
