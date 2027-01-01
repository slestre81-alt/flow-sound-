import { useState } from 'react';
import { Check, Copy, ExternalLink, Loader2, ShieldCheck } from 'lucide-react';
import { AI_STUDIO_PLAYGROUND_URL } from '../shared/themes';
import { GAME_AUDIO_IDENTITY_PROFILES } from '../shared/identityProfiles';
import { buildExternalResearchPrompt } from '../shared/neonProtocol';
import type {
  CurationScope,
  DiscoveredGameEvent,
  GameCode,
  SourceRegistryEntry,
} from '../shared/types';

interface SourceRegistryPanelProps {
  gameCode: GameCode;
  scope: CurationScope;
  registry: SourceRegistryEntry[];
  discoveredEvents: DiscoveredGameEvent[];
  isVerifying: boolean;
  onVerifyRegistry: () => void;
}

export function SourceRegistryPanel({
  gameCode,
  scope,
  registry,
  discoveredEvents,
  isVerifying,
  onVerifyRegistry,
}: SourceRegistryPanelProps) {
  const [copiedSearchPrompt, setCopiedSearchPrompt] = useState(false);
  const [eventSearch, setEventSearch] = useState('');

  const profile = GAME_AUDIO_IDENTITY_PROFILES[gameCode];
  const themeEntries = registry
    .filter((r) => r.themeId === gameCode || r.themeId === 'format_tools')
    .sort((a, b) => a.priority - b.priority);

  const normalizedQuery = eventSearch.trim().toLowerCase();
  const filteredEvents = normalizedQuery
    ? discoveredEvents.filter((ev) =>
        `${ev.eventName} ${ev.soundsetOrBank ?? ''} ${ev.mappedEventHint ?? ''} ${ev.tags.join(' ')}`
          .toLowerCase()
          .includes(normalizedQuery)
      )
    : discoveredEvents;

  const searchPrompt = buildExternalResearchPrompt(gameCode, scope);

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(searchPrompt);
      setCopiedSearchPrompt(true);
      setTimeout(() => setCopiedSearchPrompt(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <section aria-label="Oyun Ses Kimliği ve Öncelikli Kaynak Defteri" className="space-y-6">
      {/* Forensic Game Audio Identity Profile */}
      <div className="rounded-lg border border-[#212633] bg-[#12151C] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#1D2230] pb-4">
          <div>
            <p className="font-mono-tabular text-xs font-medium text-[#D99B38]">
              ADLİ İŞİTSEL KİMLİK PROFİLİ
            </p>
            <h2 className="mt-1 text-lg font-semibold text-[#F1F5F9]">{profile.gameName}</h2>
            <p className="mt-1 text-xs leading-relaxed text-[#B6C0D2]">
              {profile.signatureSummary}
            </p>
          </div>

          <button
            type="button"
            onClick={onVerifyRegistry}
            disabled={isVerifying}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-[#D99B38] px-4 text-xs font-semibold text-[#0B0D11] transition-colors hover:bg-[#E5AE4F] disabled:opacity-50 whitespace-nowrap"
          >
            {isVerifying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
            {isVerifying ? 'Canlı Kaynaklar Sorgulanıyor...' : 'Kaynak Defterini Doğrula ve Olayları Çek'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 text-xs leading-relaxed md:grid-cols-2">
          <div className="space-y-2.5">
            <div>
              <span className="font-semibold text-[#E8ECF2]">UI Karakteri: </span>
              <span className="text-[#A7B2C6]">{profile.uiSoundCharacter}</span>
            </div>
            <div>
              <span className="font-semibold text-[#E8ECF2]">Transient Profili: </span>
              <span className="text-[#A7B2C6]">{profile.transientProfile}</span>
            </div>
            <div>
              <span className="font-semibold text-[#E8ECF2]">Frekans & Armonik Yapı: </span>
              <span className="text-[#A7B2C6]">
                {profile.frequencyBalance} · {profile.harmonicStructure}
              </span>
            </div>
            <div>
              <span className="font-semibold text-[#E8ECF2]">Sönümleme & Menü Dili: </span>
              <span className="text-[#A7B2C6]">
                {profile.decayAndReverb} · {profile.menuInteractionLanguage}
              </span>
            </div>
          </div>

          <div className="space-y-2.5">
            <div>
              <span className="font-semibold text-[#E8ECF2]">Enstrüman & Malzeme: </span>
              <span className="text-[#A7B2C6]">{profile.instrumentsAndMaterials.join(' · ')}</span>
            </div>
            <div>
              <span className="font-semibold text-[#E0B36B]">Asla Karıştırılmamalı: </span>
              <span className="text-[#CBD5E1]">{profile.mustNotConfuseWith.join(' · ')}</span>
            </div>
            <div>
              <span className="font-semibold text-[#FCA5A5]">Yasaklı Jenerikler: </span>
              <span className="text-[#D4A5A5]">{profile.bannedGenericSounds.join(' · ')}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Prioritized Mandatory Source Registry Table */}
      <div className="rounded-lg border border-[#212633] bg-[#12151C] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#F1F5F9]">
              Zorunlu Öncelikli Kaynak Defteri ({themeEntries.length} Kayıt)
            </h3>
            <p className="mt-0.5 text-xs text-[#8D97AB]">
              Özgünlük sınıfı ile ticari lisans hakları kesin olarak ayrı tutulur; erişim/hesap
              duvarları asla aşılmaz ve sahte başarı raporlanmaz.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          {themeEntries.map((entry) => (
            <div
              key={entry.sourceId}
              className="rounded-md border border-[#212633] bg-[#0E1117] p-4 space-y-2"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#8D97AB]">
                    <span className="font-mono-tabular font-semibold text-[#D99B38]">
                      Öncelik {entry.priority}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular text-[#CBD5E1]">{entry.accessType}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        entry.acquisitionStatus === 'verified_live'
                          ? 'text-[#4ADE80]'
                          : entry.acquisitionStatus === 'error' ||
                            entry.acquisitionStatus === 'unavailable'
                          ? 'text-[#FCA5A5]'
                          : 'text-[#F59E0B]'
                      }
                    >
                      {entry.acquisitionStatus}
                    </span>
                    {entry.gameVersion && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">v{entry.gameVersion}</span>
                      </>
                    )}
                    {entry.verifiedAudioCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular text-[#4ADE80]">
                          {entry.verifiedAudioCount} doğrulanmış ses
                        </span>
                      </>
                    )}
                  </div>
                  <h4 className="mt-1 text-sm font-semibold text-[#F1F5F9]">{entry.name}</h4>
                </div>

                <a
                  href={entry.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-[#D99B38] hover:underline whitespace-nowrap"
                >
                  Kaynağı Aç
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#8D97AB]">
                <span>Lisans: {entry.licenseStatus}</span>
                <span aria-hidden="true">·</span>
                <span>İndirme: {entry.downloadable ? 'Açık' : 'Doğrudan İndirilemez'}</span>
                <span aria-hidden="true">·</span>
                <span>Hesap: {entry.requiresAccount ? 'Gerekli' : 'Yok'}</span>
                <span aria-hidden="true">·</span>
                <span>Tür: {entry.referenceOnly ? 'Referans / Meta-Veri' : 'Ses Varlığı'}</span>
              </div>

              {(entry.failureReason || entry.notes) && (
                <p className="text-xs leading-relaxed text-[#A7B2C6]">
                  {entry.failureReason || entry.notes}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Live Discovered Real Game Events */}
      <div className="rounded-lg border border-[#212633] bg-[#12151C] p-5 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F1F5F9]">
              Keşfedilen Gerçek Oyun Olayları ({discoveredEvents.length})
            </h3>
            <span className="text-xs text-[#8D97AB]">
              Orijinal oyun event isimleri, soundset/bank ve Flow olay eşleşmeleri
            </span>
          </div>

          {discoveredEvents.length > 0 && (
            <div className="flex items-center gap-2">
              <label htmlFor="event-filter-input" className="sr-only">
                Oyun olaylarında ara
              </label>
              <input
                id="event-filter-input"
                type="search"
                value={eventSearch}
                onChange={(e) => setEventSearch(e.target.value)}
                placeholder="Olay, soundset veya etiket ara..."
                className="h-8 w-56 rounded border border-[#2B3140] bg-[#0E1117] px-2.5 text-xs text-[#E8ECF2] placeholder-[#6B768B] focus:border-[#D99B38] focus:outline-none sm:w-64"
              />
              {normalizedQuery && (
                <span className="font-mono-tabular text-xs text-[#9AA4B8]">
                  {filteredEvents.length}/{discoveredEvents.length}
                </span>
              )}
            </div>
          )}
        </div>

        {discoveredEvents.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#8D97AB]">
            Yukarıdaki “Kaynak Defterini Doğrula ve Olayları Çek” butonuna tıklayarak SoundDB /
            explorer / soundset kayıtlarını canlı sorgulayabilirsiniz.
          </p>
        ) : (
          <div className="max-h-80 overflow-auto rounded border border-[#212633] bg-[#0E1117]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-[#212633] bg-[#12151C] text-[#8D97AB]">
                <tr>
                  <th className="px-3 py-2 font-medium">Oyun Olayı</th>
                  <th className="px-3 py-2 font-medium">Bank / Soundset</th>
                  <th className="px-3 py-2 font-medium">Hash / ID</th>
                  <th className="px-3 py-2 font-medium">Flow Eşleşmesi</th>
                  <th className="px-3 py-2 font-medium">Önizleme</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A1F2B] text-[#CBD5E1]">
                {filteredEvents.map((ev) => {
                  const groupTag = ev.tags.find((t) => t.startsWith('group:'))?.slice(6);
                  const labelTag = ev.tags.find((t) => t.startsWith('community_label:'))?.slice(16);
                  return (
                    <tr key={ev.eventKey}>
                      <td className="px-3 py-1.5">
                        <div className="font-mono-tabular text-[#F1F5F9]">{ev.eventName}</div>
                        {(groupTag || labelTag) && (
                          <div className="text-[11px] text-[#7B869B]">
                            {[groupTag, labelTag].filter(Boolean).join(' · ')}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-[#9AA4B8]">{ev.soundsetOrBank || '—'}</td>
                      <td className="font-mono-tabular px-3 py-1.5 text-[#8D97AB]">
                        {ev.soundHashId || '—'}
                      </td>
                      <td className="font-mono-tabular px-3 py-1.5 text-[#D99B38]">
                        {ev.mappedEventHint || '—'}
                      </td>
                      <td className="px-3 py-1.5">
                        {ev.previewVerified ? (
                          <span className="text-[#4ADE80]">
                            {ev.gameCode === 'paper' ? 'CC0 Doğrulandı' : 'Ses Doğrulandı (REF)'}
                          </span>
                        ) : ev.previewAudioUrl ? (
                          <span className="text-[#9AA4B8]">Önizleme Bağlantısı</span>
                        ) : ev.originNote === 'documentation_clue' ? (
                          <span className="text-[#9AA4B8]">Dokümantasyon İpucu</span>
                        ) : (
                          <span className="text-[#CBD5E1]">Orijinal Oyun Olayı</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* External Playground Source Discovery Prompt (Google Search Grounding ON) */}
      <div className="rounded-lg border border-[#212633] bg-[#12151C] p-5 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F1F5F9]">
              Harici Kaynak Keşif Promptu (Search Grounding AÇIK)
            </h3>
            <p className="mt-0.5 text-xs text-[#8D97AB]">
              Bu adım yalnızca web kaynak keşfi içindir (Playground’da Google Search Grounding
              yalnızca bu keşif promptunda AÇIK). MP3 ses analizi sırasında Code Execution KAPALI ve
              Google Search Grounding KAPALI olmalı (yalnızca eklenen sesleri dinle, web&apos;den
              veri getirme).
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyPrompt()}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2B3140] bg-[#161A23] px-3 text-xs font-medium text-[#E8ECF2] hover:bg-[#1D222E]"
            >
              {copiedSearchPrompt ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[#4ADE80]" />
                  Kopyalandı
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Keşif Promptunu Kopyala
                </>
              )}
            </button>
            <a
              href={AI_STUDIO_PLAYGROUND_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#5B4523] bg-[#1F1A12] px-3 text-xs font-medium text-[#F1C97A] hover:bg-[#292217]"
            >
              Playground’u Aç
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>

        <pre className="font-mono-tabular max-h-48 overflow-auto whitespace-pre-wrap rounded border border-[#212633] bg-[#0E1117] p-3 text-[11px] leading-relaxed text-[#9AA4B8]">
          {searchPrompt}
        </pre>
      </div>
    </section>
  );
}
