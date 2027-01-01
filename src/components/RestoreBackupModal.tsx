import { useRef, useState } from 'react';
import { Archive, FileJson, History, X } from 'lucide-react';
import type { PortableChoicesExport } from '../shared/types';

export interface RestoreBackupModalProps {
  open: boolean;
  idbChoicesCount: number;
  hasIdbSnapshot: boolean;
  busy: boolean;
  onClose: () => void;
  onRestoreFromIdb: () => Promise<void>;
  onRestoreFromChoicesJson: (parsed: PortableChoicesExport) => Promise<void>;
  onRestoreFromZip: (file: File) => Promise<void>;
}

export function RestoreBackupModal({
  open,
  idbChoicesCount,
  hasIdbSnapshot,
  busy,
  onClose,
  onRestoreFromIdb,
  onRestoreFromChoicesJson,
  onRestoreFromZip,
}: RestoreBackupModalProps) {
  const jsonInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open) return null;

  const handleJsonChange = async (file?: File | null) => {
    if (!file) return;
    setErrorMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as PortableChoicesExport;
      if (!parsed || typeof parsed !== 'object' || !parsed.themes) {
        setErrorMsg('Geçersiz seçim JSON dosyası (themes alanı eksik).');
        return;
      }
      await onRestoreFromChoicesJson(parsed);
    } catch {
      setErrorMsg('Seçim JSON dosyası okunamadı veya bozuk.');
    }
  };

  const handleZipChange = async (file?: File | null) => {
    if (!file) return;
    setErrorMsg(null);
    try {
      await onRestoreFromZip(file);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'ZIP yedek geri yüklenemedi.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="restore-backup-title"
    >
      <div className="w-full max-w-lg rounded-lg border border-[#343C4F] bg-[#12151C] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#242B3A] px-5 py-4">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-[#D99B38]" />
            <h2 id="restore-backup-title" className="text-sm font-semibold text-[#F1F5F9]">
              Önceki çalışmayı geri yükle?
            </h2>
          </div>
          <button
            type="button"
            aria-label="Kapat"
            onClick={onClose}
            className="rounded p-1 text-[#9AA4B8] hover:bg-[#1E2433] hover:text-[#F1F5F9]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4 text-xs text-[#CBD5E1]">
          <p className="leading-relaxed text-[#9AA4B8]">
            Sunucu çalışma alanı şu an boş görünüyor, ancak tarayıcıda veya yerel yedeğinizde
            önceki oturum kayıtları bulunabilir. Konteyner sıfırlamasından sonra kaldığınız yerden
            devam etmek için bir geri yükleme kaynağı seçin:
          </p>

          <div className="space-y-2.5">
            {(idbChoicesCount > 0 || hasIdbSnapshot) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onRestoreFromIdb()}
                className="flex w-full items-center justify-between rounded-md border border-[#5B4523] bg-[#1A160E] px-4 py-3 text-left transition-colors hover:border-[#D99B38] disabled:opacity-50"
              >
                <div className="flex items-center gap-3">
                  <History className="h-4 w-4 shrink-0 text-[#D99B38]" />
                  <div>
                    <div className="font-semibold text-[#F1C97A]">
                      Tarayıcı IndexedDB (v2) kaydından geri yükle
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#B8A582]">
                      {idbChoicesCount} kayıtlı seçim/tercih
                      {hasIdbSnapshot ? ' + çalışma alanı anlık görüntüsü' : ''}
                    </div>
                  </div>
                </div>
                <span className="font-semibold text-[#D99B38]">
                  {busy ? 'Yükleniyor...' : 'Geri Yükle'}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => jsonInputRef.current?.click()}
              className="flex w-full items-center justify-between rounded-md border border-[#2B3140] bg-[#161A23] px-4 py-3 text-left transition-colors hover:border-[#D99B38] disabled:opacity-50"
            >
              <div className="flex items-center gap-3">
                <FileJson className="h-4 w-4 shrink-0 text-[#60A5FA]" />
                <div>
                  <div className="font-medium text-[#E8ECF2]">
                    Seçim JSON dosyasından geri yükle
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#7B869B]">
                    flow_selections_autobackup.json veya dışa aktarılan seçim JSON&apos;u
                  </div>
                </div>
              </div>
              <span className="text-[#9AA4B8]">Dosya Seç</span>
            </button>
            <input
              ref={jsonInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                void handleJsonChange(e.target.files?.[0]);
                e.currentTarget.value = '';
              }}
            />

            <button
              type="button"
              disabled={busy}
              onClick={() => zipInputRef.current?.click()}
              className="flex w-full items-center justify-between rounded-md border border-[#2B3140] bg-[#161A23] px-4 py-3 text-left transition-colors hover:border-[#D99B38] disabled:opacity-50"
            >
              <div className="flex items-center gap-3">
                <Archive className="h-4 w-4 shrink-0 text-[#86EFAC]" />
                <div>
                  <div className="font-medium text-[#E8ECF2]">
                    Tam yedek ZIP dosyasından geri yükle
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#7B869B]">
                    Seçilen/kırpılan sesler + kullanıcı yüklemeleri + state
                  </div>
                </div>
              </div>
              <span className="text-[#9AA4B8]">ZIP Seç</span>
            </button>
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => {
                void handleZipChange(e.target.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
          </div>

          {errorMsg && (
            <div className="rounded border border-[#5F2227] bg-[#1C1013] px-3 py-2 text-[11px] text-[#FCA5A5]">
              {errorMsg}
            </div>
          )}
        </div>

        <div className="flex justify-end border-t border-[#242B3A] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-[#2B3140] bg-[#161A23] px-3 py-1.5 text-xs text-[#CBD5E1] hover:border-[#9AA4B8]"
          >
            Şimdilik geç
          </button>
        </div>
      </div>
    </div>
  );
}
