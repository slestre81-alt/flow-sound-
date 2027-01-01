import { GAME_THEMES, GAME_THEME_MAP } from './themes';
import { CURATION_SCOPES, SOUND_EVENT_MAP, getScopeEvents, isValidSoundEventId } from './taxonomy';
import { GAME_AUDIO_IDENTITY_PROFILES } from './identityProfiles';
import { INITIAL_SOURCE_REGISTRY, getRegistryForTheme } from './sourceRegistry';
import {
  computeV3WeightedScore,
  inferSourceAuthenticityClass,
  isSoundtrackSliceAllowed,
  isUnverifiedPersonalOriginalAllowed,
} from './rules';
import type {
  AuditionReelBatch,
  AuditionReelEntry,
  CurationScope,
  FinalSoundAsset,
  GameCode,
  NeonImportValidationResult,
  NeonPass1ImportPayload,
  NeonPass2ImportPayload,
  NeonPass2ReviewItem,
  NeonSelectionItem,
  SoundCategory,
  SoundEventId,
  SourceAuthenticityClass,
  SourceOriginType,
  ValidationIssue,
} from './types';

export interface Pass1CandidateSecurityMeta {
  originType?: SourceOriginType;
  sourceClass?: SourceAuthenticityClass;
  sourceName?: string;
  isReference?: boolean;
  promotedForFinal?: boolean;
  personalUseOnly?: boolean;
  licenseVerified?: boolean;
}

function formatTimestamp(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

export function extractJsonFromText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced && fenced[1]) {
    return fenced[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

/**
 * Generates an external source-discovery prompt designed specifically for Gemini Playground
 * WITH Google Search Grounding ENABLED (separate from MP3 audio analysis where Code Execution is OFF).
 */
export function buildExternalResearchPrompt(
  gameCode: GameCode,
  scope: CurationScope = 'PREMIUM'
): string {
  const theme = GAME_THEME_MAP[gameCode];
  const profile = GAME_AUDIO_IDENTITY_PROFILES[gameCode];
  const registry = getRegistryForTheme(INITIAL_SOURCE_REGISTRY, gameCode);
  const scopeEvents = getScopeEvents(scope);

  const registryLines = registry.map(
    (r) => `- [Öncelik ${r.priority} | ${r.accessType}] ${r.name}: ${r.url} (${r.licenseStatus})`
  );

  return [
    `# FLOW SOUND CURATOR — HARİCİ KAYNAK KEŞİF PROMPTU (PLAYGROUND SEARCH GROUNDING)`,
    `Hedef Oyun: ${theme.name} (${theme.code}) | Kapsam: ${scope} (${scopeEvents.length} olay)`,
    ``,
    `PLAYGROUND AYARI: Bu adım ses analizi DEĞİL, web kaynak keşfidir. Google Search Grounding AÇIK çalıştır.`,
    ``,
    `## ÖNCELİKLİ DOĞRULANMIŞ KAYNAK DEFTERİ`,
    ...registryLines,
    ``,
    `## HEDEF İŞİTSEL KİMLİK (${profile.gameName})`,
    `- İmza: ${profile.signatureSummary}`,
    `- UI Karakteri: ${profile.uiSoundCharacter}`,
    `- Enstrüman / Malzeme: ${profile.instrumentsAndMaterials.join('; ')}`,
    `- Karıştırılmamalı: ${profile.mustNotConfuseWith.join(' | ')}`,
    `- Yasaklı Jenerikler: ${profile.bannedGenericSounds.join(', ')}`,
    ``,
    `## HEDEF OLAYLAR (${scope})`,
    scopeEvents.map((e) => `${e.id} (${e.importance}, ${e.minPreferredSec}–${e.maxPreferredSec}s)`).join(', '),
    ``,
    `## KESİN DOĞRULUK KURALLARI`,
    `1. Uydurma veya tahmin edilmiş URL üretme. Yalnızca Google Search ile doğruladığın gerçek URL'leri yaz.`,
    `2. Kaynak sınıflandırması ("sourceClass"):`,
    `   - "A": Doğrulanmış orijinal oyun varlığı (yalnızca gerçekten o oyuna aitse)`,
    `   - "B": Doğrulanmış orijinal oyun içi kayıt`,
    `   - "C": Orijinal soundtrack kesiti`,
    `   - "D": Referansla eşleşen doğrulanmış CC0/CC-BY alternatif (örn. freesound.org, opengameart.org, lasonotheque.org, archive.org)`,
    `   - "F": Hak veya özgünlük durumu belirsiz`,
    `3. Eski oyunların (ör. GTA V / Vice City / DS1) veya modların seslerini asla hedef oyunun orijinali ("A") gibi gösterme.`,
    `4. Giriş gerektiren veya doğrudan indirilemeyen kaynakları dürüstçe raporla.`,
    ``,
    `## ÇIKTI FORMATI (YALNIZCA GEÇERLİ JSON)`,
    `{`,
    `  "sources": [`,
    `    {`,
    `      "title": "Gerçek ses başlığı",`,
    `      "url": "https://freesound.org/people/.../sounds/.../",`,
    `      "audioUrl": "https://cdn.freesound.org/previews/...-hq.mp3",`,
    `      "sourceName": "Freesound",`,
    `      "author": "Yazar",`,
    `      "licenseInfo": "Creative Commons 0",`,
    `      "originType": "licensed_alternative",`,
    `      "sourceClass": "D",`,
    `      "eventHint": "ui_select",`,
    `      "categoryHint": "start"`,
    `    }`,
    `  ]`,
    `}`,
  ].join('\n');
}

/**
 * Generates the V3 AAA Game Audio Identity & Reference-Based Pass 1 Gemini 4 Neon Playground prompt.
 */
export function buildPass1NeonPrompt(
  gameCode: GameCode,
  batchId: string,
  entries: AuditionReelEntry[],
  silenceGapSec: number,
  options: {
    scope?: CurationScope;
    referenceEntries?: AuditionReelEntry[];
  } = {}
): string {
  const theme = GAME_THEME_MAP[gameCode];
  const profile = GAME_AUDIO_IDENTITY_PROFILES[gameCode];
  const scope = options.scope ?? 'PREMIUM';
  const scopeEvents = getScopeEvents(scope);
  const referenceEntries = options.referenceEntries ?? [];
  const otherGames = GAME_THEMES.filter((t) => t.code !== gameCode)
    .map((t) => t.name)
    .join(', ');

  const referenceSection =
    referenceEntries.length > 0
      ? [
          `## DOĞRULANMIŞ REFERANS SES ÇİZELGESİ (reference_reel.mp3)`,
          `ÖNCE reference_reel.mp3 dosyasını dinle. Aşağıdaki ${referenceEntries.length} ses, ${theme.name} için DOĞRULANMIŞ İŞİTSEL REFERANS'tır:`,
          ...referenceEntries.map(
            (r) =>
              `- ${r.candidateId} | Reel: ${formatTimestamp(r.reelStartSec)}–${formatTimestamp(
                r.reelEndSec
              )} | Sınıf: ${r.sourceClass ?? 'A'} | Olay: ${r.gameEventName ?? r.eventHint ?? 'referans'} | Başlık: ${r.title}`
          ),
          `Her adayı bu referansların tınısı, transient karakteri, malzeme hissi ve frekans dengesiyle karşılaştır. "referenceIds" alanında eşleştirdiğin gerçek REF kimliklerini yaz.`,
        ]
      : [
          `## REFERANS DURUMU: UNVERIFIED_IDENTITY`,
          `Bu tema için henüz yüklenmiş veya doğrulanmış referans ses bulunmuyor. Adayları yalnızca aşağıdaki adli Oyun Ses Kimliği Profiline göre değerlendir ve "referenceIds": [] bırak (asla uydurma referans kimliği yazma).`,
        ];

  const candidateLines = entries.map((e) => {
    const hint = e.eventHint && e.eventHint !== 'auto' ? e.eventHint : e.categoryHint;
    const segInfo =
      e.sourceOffsetSec > 0
        ? ` | Orijinal kesit: ${e.sourceOffsetSec.toFixed(2)}s–${(
            e.sourceOffsetSec + e.sourceSegmentDurationSec
          ).toFixed(2)}s (toplam ${e.originalTotalDurationSec.toFixed(2)}s)`
        : ` | Orijinal süre: ${e.originalTotalDurationSec.toFixed(2)}s`;
    const classTag = e.sourceClass ? ` | Sınıf:${e.sourceClass}` : '';
    const evTag = e.gameEventName ? ` | GameEvent:${e.gameEventName}` : '';
    return `- ${e.candidateId} | Reel: ${formatTimestamp(e.reelStartSec)}–${formatTimestamp(
      e.reelEndSec
    )}${segInfo}${classTag}${evTag} | İpucu: ${hint} | Lisans: ${e.licenseInfo} | Başlık: ${e.title}`;
  });

  const targetEventLines = scopeEvents.map(
    (ev) =>
      `- ${ev.id} [${ev.importance} | ${ev.variantCount} dosya | ${ev.minPreferredSec}–${ev.maxPreferredSec}s]: ${ev.labelTr} — ${ev.descriptionTr}`
  );

  return [
    `# FLOW SOUND CURATOR V3 — AAA OYUN SES KİMLİĞİ & ÇOKLU ETKİLEŞİM ANALİZ GÖREVİ`,
    `Batch ID: ${batchId} | Oyun: ${theme.name} (themeId: "${theme.code}") | Kapsam: ${scope}`,
    ``,
    `## PLAYGROUND KULLANIM UYARISI (KRİTİK)`,
    `- Google AI Studio Playground'da MP3 ses analizini yaparken **Code Execution (Kod Çalıştırma) KAPALI** olmalıdır.`,
    `- **Google Search Grounding KAPALI olmalı (yalnızca eklenen sesleri dinle, web'den veri getirme)**.`,
    `- Bu adımda dış web araması gerekmez; yalnızca ekli ${
      referenceEntries.length > 0 ? 'reference_reel.mp3 + audition_reel.mp3' : 'audition_reel.mp3'
    } dosyalarındaki GERÇEK SESİ dinle.`,
    ``,
    `## ADLİ OYUN SES KİMLİĞİ PROFİLİ (${profile.gameName})`,
    `- İmza Özeti: ${profile.signatureSummary}`,
    `- UI Karakteri: ${profile.uiSoundCharacter}`,
    `- Enstrüman ve Malzeme: ${profile.instrumentsAndMaterials.join(' | ')}`,
    `- Transient Profili: ${profile.transientProfile}`,
    `- Tını & Doku: ${profile.timbreAndTexture}`,
    `- Frekans Dengesi: ${profile.frequencyBalance}`,
    `- Armonik Yapı: ${profile.harmonicStructure}`,
    `- Sönümleme & Yankı: ${profile.decayAndReverb}`,
    `- Menü Etkileşim Dili: ${profile.menuInteractionLanguage}`,
    `- Görev/Odak Karakteri: ${profile.missionAndFocusCharacter}`,
    `- ASLA KARIŞTIRILMAMALI: ${profile.mustNotConfuseWith.join(' // ')}`,
    `- KESİNLİKLE REDDEDİLECEK JENERİKLER: ${profile.bannedGenericSounds.join(', ')}`,
    ``,
    ...referenceSection,
    ``,
    `## HEDEF OLAY TAKSONOMİSİ (${scope} — ${scopeEvents.length} Olay)`,
    ...targetEventLines,
    ``,
    `## ADAY ZAMAN ÇİZELGESİ (audition_reel.mp3 — aralık: ${silenceGapSec.toFixed(2)}s)`,
    ...candidateLines,
    ``,
    `## SÜRE VE DOĞAL DECAY KURALLARI (KRİTİK)`,
    `- Yukarıdaki olay süre aralıkları **ÜST SINIR DEĞİL, TASARIM HEDEFİDİR**. Hedef süreye uysun diye sesi ASLA kesme!`,
    `- Sesin doğal decay kuyruğu -50 dBFS veya sessizliğe düşene kadar tamamen koru; en fazla 30–80 ms (mikro seslerde 20–60 ms) kısa fade-out öner.`,
    `- Alt sınırın altında kalan adayda kaynak daha uzun devam/decay içeriyorsa sourceEndSec değerini doğal kuyruğun sonuna kadar genişlet.`,
    `- Mikro dışındaki bir olayda kaynak gerçekten alt sınırdan kısaysa yapay uzatma/reverb/loop önerme; decision: "NEEDS_REVIEW" yap ve gerekçeye "KAYNAK_KISA" yaz. (Mikro seslerin kısa kalması normaldir.)`,
    `- start / end gibi imza olaylarında aday uzun bir soundtrack veya kayıt ise anlamlı bir müzikal cümleyi (doğal başlangıç + doğal bitiş/kadans) seç.`,
    `- Her aday için şu soruyu mutlaka yanıtla: "Sesin doğal kuyruğu kesilmiş mi, bitiş yapay mı hissediliyor?" ve bunu JSON'da "tailCutDetected" (boolean) alanına yaz.`,
    ``,
    `## ÇAPRAZ OYUN AYRIMI VE 5 EKSENLİ PUANLAMA`,
    `1. Çapraz Oyun Testi: Bir ses ${otherGames} oyunlarından birine daha çok yakışıyorsa veya "jenerik ses paketi" gibi duyuluyorsa REDDET (decision: "REJECT", sourceClass: "E").`,
    `2. Puanlama Ağırlıkları (0–100):`,
    `   - identityScore (%35): Gerçek ${theme.name} kimliğine sadakat`,
    `   - familyCoherenceScore (%20): Aynı oyunun tek bir tutarlı arayüz ailesi gibi tınlama`,
    `   - functionalScore (%20): Hedef olay işlevine ve doğal süresine uygunluk`,
    `   - fatigueScore (%15): Günde 100+ tekrarda kulak yormama (100 = hiç yormaz)`,
    `   - technicalScore (%10): Temiz kayıt, kesilmesiz başlangıç/bitiş (tailCutDetected: false), gürültüsüzlük`,
    `   - overallScore = ağırlıklı toplam (0–100).`,
    `3. start ve end olayları için birbirinden FARKLI en fazla 3 varyant (variantIndex: 1, 2, 3), diğer tüm olaylar için en fazla 1 varyant (variantIndex: 1) seç.`,
    `4. Kaliteli eşleşme yoksa kötü/jenerik aday zorlama! Eksik olayları boş bırak, uygulama eksikleri dürüstçe MISSING raporlar.`,
    `5. Eşleşmesiz sourceClass "E" (jenerik atmosferik) olan hiçbir sesi ACCEPT etme. Sınıf E stok adaylar yalnızca reference_reel.mp3 içindeki geçerli bir referansla eşleştiğinde ("referenceMatchStatus": "VERIFIED_REFERENCE_MATCHED" ve geçerli "referenceIds") Sınıf D'ye terfi edilerek ACCEPT edilebilir.`,
    `6. sourceStartSec / sourceEndSec değerlerini ADAYIN ORİJİNAL DOSYASI içindeki saniye olarak ver. Yalnızca yukarıdaki gerçek candidateId ve REF kimliklerini kullan.`,
    ``,
    `## ÇIKTI FORMATI (YALNIZCA GEÇERLİ JSON, EK AÇIKLAMA YAZMA)`,
    `{`,
    `  "batchId": "${batchId}",`,
    `  "themeId": "${theme.code}",`,
    `  "scope": "${scope}",`,
    `  "selections": [`,
    `    {`,
    `      "batchId": "${batchId}",`,
    `      "candidateId": "${entries[0]?.candidateId ?? `${theme.idPrefix}001`}",`,
    `      "themeId": "${theme.code}",`,
    `      "eventId": "start",`,
    `      "category": "start",`,
    `      "variantIndex": 1,`,
    `      "sourceClass": "${entries[0]?.sourceClass ?? 'D'}",`,
    `      "referenceIds": [${referenceEntries[0] ? `"${referenceEntries[0].candidateId}"` : ''}],`,
    `      "referenceMatchStatus": "${referenceEntries[0] ? 'VERIFIED_REFERENCE_MATCHED' : 'UNVERIFIED_IDENTITY'}",`,
    `      "identityScore": 88,`,
    `      "familyCoherenceScore": 86,`,
    `      "functionalScore": 90,`,
    `      "fatigueScore": 92,`,
    `      "technicalScore": 89,`,
    `      "overallScore": 88.8,`,
    `      "score": 88.8,`,
    `      "confidence": 0.9,`,
    `      "sourceStartSec": 0.02,`,
    `      "sourceEndSec": 2.45,`,
    `      "suggestedFadeInMs": 6,`,
    `      "suggestedFadeOutMs": 60,`,
    `      "tailCutDetected": false,`,
    `      "decision": "ACCEPT",`,
    `      "aestheticReason": "Gerçek seste duyulan malzeme, transient, doğal decay kuyruğu ve ${theme.name} kimliğine uygunluk gerekçesi.",`,
    `      "alternativeCandidates": ["${entries[1]?.candidateId ?? `${theme.idPrefix}002`}"]`,
    `    }`,
    `  ],`,
    `  "rejectedCandidates": [`,
    `    {`,
    `      "candidateId": "${entries[entries.length - 1]?.candidateId ?? `${theme.idPrefix}003`}",`,
    `      "reason": "Elenme nedeni (ör. jenerik sci-fi bip, ${theme.name} kimliğine uymuyor)."`,
    `    }`,
    `  ]`,
    `}`,
  ].join('\n');
}

/**
 * Generates the Pass 2 Aesthetic Review prompt for reviewing ONLY the trimmed, mastered final WAVs.
 */
export function buildPass2ReviewPrompt(
  gameCode: GameCode,
  batchId: string,
  finals: FinalSoundAsset[],
  entries: AuditionReelEntry[],
  silenceGapSec: number
): string {
  const theme = GAME_THEME_MAP[gameCode];
  const lines = entries.map((e) => {
    const matchingFinal = finals.find((f) => f.id === e.candidateId);
    const fname = matchingFinal?.outputFilename ?? e.title;
    const evId = matchingFinal?.eventId ?? matchingFinal?.category ?? e.categoryHint;
    const gainDb = matchingFinal?.relativeGainDb ?? 0;
    const alts = matchingFinal?.neonAnalysis.alternativeCandidates.join(', ') || 'yok';
    return `- ${e.candidateId} (${fname}) | Olay: ${evId} (${gainDb} dB) | Reel: ${formatTimestamp(
      e.reelStartSec
    )}–${formatTimestamp(e.reelEndSec)} | Süre: ${e.originalTotalDurationSec.toFixed(
      2
    )}s | Yedekler: ${alts}`;
  });

  return [
    `# FLOW SOUND CURATOR V3 — 2. AŞAMA NİHAİ ESTETİK & SES AİLESİ KONTROLÜ`,
    `Batch ID: ${batchId} | Oyun: ${theme.name} (themeId: "${theme.code}")`,
    `PLAYGROUND AYARI: Code Execution KAPALI olmalıdır. Google Search Grounding KAPALI olmalı (yalnızca eklenen sesleri dinle, web'den veri getirme).`,
    ``,
    `EKLENEN DOSYA: pass2_audition_reel.mp3`,
    `Bu dosya kırpılmış ve 48 kHz 16-bit (olay sınıfına göre göreli seviye + max −3 dBFS tavan) master yapılmış FİNAL sesleri aralarında ${silenceGapSec.toFixed(
      2
    )} sn sessizlikle içerir.`,
    ``,
    `## FİNAL SES ZAMAN ÇİZELGESİ`,
    ...lines,
    ``,
    `## HER FİNAL SES İÇİN ŞU 7 SORUYU YANITLA:`,
    `1. Ses doğal başlıyor mu? (naturalStart)`,
    `2. Ses doğal bitiyor mu? (naturalEnd)`,
    `3. Müzikal olarak yarıda kesilmiş hissi var mı? (abruptCutFeel — false olmalı)`,
    `4. Sesin doğal kuyruğu kesilmiş mi, bitiş yapay mı hissediliyor? (tailCutDetected — false olmalı)`,
    `5. Gerçek ${theme.name} arayüz kimliğini ve aile bütünlüğünü taşıyor mu? (fitsGameAtmosphere)`,
    `6. Tekrar tekrar duyulduğunda kulak yorgunluğu oluşturur mu? (fatiguingOnRepeat — false olmalı)`,
    `7. Hedef etkileşim/odak işlevine ve görece ses seviyesine uygun mu? (fitsTargetFunction)`,
    ``,
    `KARAR SEÇENEKLERİ ("decision"): "approve" | "revise_trim" | "replace_with_alternative" | "reject"`,
    ``,
    `## ÇIKTI FORMATI (YALNIZCA GEÇERLİ JSON)`,
    `{`,
    `  "batchId": "${batchId}",`,
    `  "themeId": "${theme.code}",`,
    `  "reviews": [`,
    `    {`,
    `      "finalId": "${entries[0]?.candidateId ?? `${theme.idPrefix}_F01`}",`,
    `      "naturalStart": true,`,
    `      "naturalEnd": true,`,
    `      "abruptCutFeel": false,`,
    `      "tailCutDetected": false,`,
    `      "fitsGameAtmosphere": true,`,
    `      "fatiguingOnRepeat": false,`,
    `      "fitsTargetFunction": true,`,
    `      "decision": "approve",`,
    `      "reviewReason": "Kısa Türkçe değerlendirme."`,
    `    }`,
    `  ]`,
    `}`,
  ].join('\n');
}

/**
 * Generates the Interaction Stress Reel evaluation prompt (simulating 10x select, 5x tab, toggles, slider, etc.).
 */
export function buildStressReelReviewPrompt(
  gameCode: GameCode,
  batchId: string,
  timelineSummary: string[]
): string {
  const theme = GAME_THEME_MAP[gameCode];
  return [
    `# FLOW SOUND CURATOR V3 — ETKİLEŞİM STRES & KULAK YORGUNLUĞU TESTİ`,
    `Batch ID: ${batchId} | Oyun: ${theme.name} (themeId: "${theme.code}")`,
    `PLAYGROUND AYARI: Code Execution KAPALI olmalıdır. Google Search Grounding KAPALI olmalı (yalnızca eklenen sesleri dinle, web'den veri getirme).`,
    ``,
    `EKLENEN DOSYA: interaction_stress_reel.mp3`,
    `Bu dosya gerçek Flow uygulama kullanımını simüle eden ardışık etkileşim sekansını içerir:`,
    ...timelineSummary.map((line) => `- ${line}`),
    ``,
    `## DEĞERLENDİRME KRİTERLERİ`,
    `1. Ardışık tıklama/seçim/sekme geçişlerinde kulak yorgunluğu veya yüksek frekans birikimi var mı?`,
    `2. Mikro UI sesleri, Focus Start/End imza seslerine göre yeterince sessiz ve zarif mi?`,
    `3. Tüm sesler tek bir AAA oyun arayüz ailesi (${theme.name}) gibi bütünlüklü tınlıyor mu?`,
    `4. Hızlı tekrar sırasında boğulma, tıklama patlaması (pop) veya maskeleme oluşuyor mu?`,
    ``,
    `Kısa bir teknik geri bildirim ve gerekiyorsa problemli olay kimliklerini ("eventId") JSON olarak döndür:`,
    `{`,
    `  "batchId": "${batchId}",`,
    `  "themeId": "${theme.code}",`,
    `  "familyCoherencePassed": true,`,
    `  "fatiguePassed": true,`,
    `  "loudnessHierarchyPassed": true,`,
    `  "flaggedEvents": [],`,
    `  "summary": "Kısa Türkçe değerlendirme."`,
    `}`,
  ].join('\n');
}

export function buildNeonCorrectionPrompt(
  batch: AuditionReelBatch,
  issues: ValidationIssue[]
): string {
  const validIdsList = batch.entries
    .map(
      (e) =>
        `- ${e.candidateId} (geçerli orijinal zaman aralığı: 0.00–${e.originalTotalDurationSec.toFixed(
          2
        )}s)`
    )
    .join('\n');

  const issueLines = issues
    .map((iss, idx) => `${idx + 1}. [${iss.field}] ${iss.message}`)
    .join('\n');

  return [
    `Az önce ürettiğin JSON yanıtında aşağıdaki doğrulama hataları bulundu. Lütfen yalnızca bu hataları düzelterek GEÇERLİ JSON çıktısını tekrar ver:`,
    ``,
    `TESPİT EDİLEN HATALAR:`,
    issueLines,
    ``,
    `GEÇERLİ BATCH BİLGİSİ:`,
    `- batchId: "${batch.batchId}"`,
    `- themeId: "${batch.gameCode}"`,
    ``,
    `YALNIZCA AŞAĞIDAKİ GERÇEK ADAY KİMLİKLERİNİ VE ZAMAN SINIRLARINI KULLAN:`,
    validIdsList,
    ``,
    `Kurallar:`,
    `- eventId 35 geçerli olaydan biri olmalı (örn. start, end, ui_click, ui_select, ui_open, ui_close, ui_tab, ui_toggle_on, ui_toggle_off, ui_slider, ui_save, pause, resume, break_start, break_end, theme_switch, deepfocus_enter, error, notification).`,
    `- sourceClass "E" (jenerik) olan adaylar ACCEPT edilemez.`,
    `- sourceStartSec >= 0, sourceEndSec > sourceStartSec ve sourceEndSec <= orijinal toplam süre olmalı.`,
    `- Uydurma candidateId, referenceIds veya listede olmayan alternativeCandidates kullanma.`,
    `- Yalnızca saf, geçerli JSON döndür.`,
  ].join('\n');
}

const VALID_SOURCE_CLASSES = new Set<SourceAuthenticityClass>(['A', 'B', 'C', 'D', 'E', 'F']);
const VALID_REFERENCE_SOURCE_CLASSES = new Set<SourceAuthenticityClass>(['A', 'B', 'C']);

export interface Pass1ReferenceMeta {
  referenceId: string;
  sourceClass?: SourceAuthenticityClass;
  targetEventHint?: SoundEventId | 'auto';
  inReferenceReel: boolean;
}

/**
 * Strictly validates an imported Pass 1 Neon JSON (BOTH V3 multi-event schema and backward-compatible V2 start/end schema).
 * Rejects nonexistent candidate/reference IDs, invalid eventIds, sourceClass 'E' auto-acceptance, negative durations,
 * out-of-bounds timestamps, and wrong batch/theme IDs.
 */
export function validatePass1NeonJson(
  rawJsonText: string,
  expectedGameCode: GameCode,
  batches: AuditionReelBatch[],
  candidateDurationsById: Map<string, number>,
  validReferenceIds?: Set<string>,
  candidateMetaById?: Map<string, Pass1CandidateSecurityMeta>,
  referenceMetaById?: Map<string, Pass1ReferenceMeta>
): NeonImportValidationResult<NeonPass1ImportPayload> {
  const issues: ValidationIssue[] = [];
  const defaultBatch = batches[0];

  let parsedRaw: unknown;
  try {
    const extracted = extractJsonFromText(rawJsonText);
    parsedRaw = JSON.parse(extracted);
  } catch (err) {
    issues.push({
      field: 'json',
      message: `JSON ayrıştırma hatası: ${err instanceof Error ? err.message : 'Geçersiz JSON sözdizimi.'}`,
    });
    return {
      valid: false,
      issues,
      correctionPrompt: defaultBatch ? buildNeonCorrectionPrompt(defaultBatch, issues) : undefined,
    };
  }

  if (!parsedRaw || typeof parsedRaw !== 'object') {
    issues.push({ field: 'root', message: 'Kök JSON bir nesne ({ ... }) olmalıdır.' });
    return {
      valid: false,
      issues,
      correctionPrompt: defaultBatch ? buildNeonCorrectionPrompt(defaultBatch, issues) : undefined,
    };
  }

  const obj = parsedRaw as Record<string, unknown>;
  const batchId = typeof obj.batchId === 'string' ? obj.batchId.trim() : '';
  const themeId = typeof obj.themeId === 'string' ? obj.themeId.trim() : '';
  const scopeRaw = typeof obj.scope === 'string' ? obj.scope.trim().toUpperCase() : undefined;
  const scope: CurationScope | undefined =
    scopeRaw === 'ESSENTIAL' || scopeRaw === 'PREMIUM' || scopeRaw === 'COMPLETE'
      ? scopeRaw
      : undefined;

  const baseBatchId = (id: string) => id.replace(/-\d{2}$/, '');
  const matchedBatch =
    batches.find((b) => b.batchId === batchId) ??
    batches.find((b) => baseBatchId(b.batchId) === baseBatchId(batchId)) ??
    defaultBatch;
  const themePrefix = GAME_THEME_MAP[expectedGameCode].idPrefix;
  const isValidRollingNewBatchId = new RegExp(`^${themePrefix}-NEW(?:-\\d+)?$`).test(batchId);
  const hasBatchMatch =
    batches.some((b) => b.batchId === batchId) ||
    (batchId.length > 0 && batches.some((b) => baseBatchId(b.batchId) === baseBatchId(batchId))) ||
    isValidRollingNewBatchId;

  if (!batchId) {
    issues.push({ field: 'batchId', message: 'batchId alanı zorunludur.' });
  } else if (batches.length > 0 && !hasBatchMatch) {
    issues.push({
      field: 'batchId',
      message: `Bilinmeyen batchId "${batchId}". Geçerli paketler: ${batches
        .map((b) => b.batchId)
        .join(', ')}`,
    });
  }

  if (themeId !== expectedGameCode) {
    issues.push({
      field: 'themeId',
      message: `themeId "${expectedGameCode}" olmalı (gelen: "${themeId || 'boş'}").`,
    });
  }

  // Map valid manifest entry IDs -> base candidate ID + max duration + reel entry metadata
  const validEntryMap = new Map<
    string,
    { baseCandidateId: string; maxDurationSec: number; reelEntry?: AuditionReelEntry }
  >();
  for (const batch of batches) {
    for (const entry of batch.entries) {
      validEntryMap.set(entry.candidateId, {
        baseCandidateId: entry.baseCandidateId,
        maxDurationSec: entry.originalTotalDurationSec,
        reelEntry: entry,
      });
      if (!validEntryMap.has(entry.baseCandidateId)) {
        validEntryMap.set(entry.baseCandidateId, {
          baseCandidateId: entry.baseCandidateId,
          maxDurationSec: entry.originalTotalDurationSec,
          reelEntry: entry,
        });
      }
    }
  }
  for (const [cid, dur] of candidateDurationsById.entries()) {
    if (!validEntryMap.has(cid)) {
      validEntryMap.set(cid, { baseCandidateId: cid, maxDurationSec: dur });
    }
  }

  const rawSelections = Array.isArray(obj.selections) ? obj.selections : null;
  if (!rawSelections) {
    issues.push({
      field: 'selections',
      message: 'selections alanı bir dizi olmalıdır (tüm adaylar reddedildiyse [] olabilir).',
    });
    return {
      valid: false,
      issues,
      correctionPrompt: matchedBatch ? buildNeonCorrectionPrompt(matchedBatch, issues) : undefined,
    };
  }

  const normalizedSelections: NeonSelectionItem[] = [];
  const rejectedCandidates: Array<{ candidateId: string; reason: string }> = [];
  const needsReviewCandidates: Array<{
    candidateId: string;
    eventId?: SoundEventId;
    reason: string;
  }> = [];
  const seenEventPairs = new Set<string>();

  for (let i = 0; i < rawSelections.length; i++) {
    const item = rawSelections[i] as Record<string, unknown>;
    const prefix = `selections[${i}]`;

    const candidateId = typeof item?.candidateId === 'string' ? item.candidateId.trim() : '';
    const itemThemeId =
      typeof item?.themeId === 'string' && item.themeId.trim()
        ? item.themeId.trim()
        : themeId;

    // Resolve V3 eventId or backward-compatible V2 category
    const rawEventId = typeof item?.eventId === 'string' ? item.eventId.trim() : '';
    const rawCategory = typeof item?.category === 'string' ? item.category.trim() : '';
    let resolvedEventId: SoundEventId | null = null;

    if (rawEventId) {
      if (!isValidSoundEventId(rawEventId)) {
        issues.push({
          field: `${prefix}.eventId`,
          candidateId,
          message: `Geçersiz eventId: "${rawEventId}". Yalnızca tanımlı 35 olay kimliğinden biri kullanılabilir.`,
        });
        continue;
      }
      resolvedEventId = rawEventId;
    } else if (rawCategory === 'start' || rawCategory === 'end') {
      resolvedEventId = rawCategory;
    } else {
      issues.push({
        field: `${prefix}.eventId`,
        candidateId,
        message: `eventId (35 olaydan biri) veya category ("start"/"end") zorunludur (gelen: "${rawCategory || 'boş'}").`,
      });
      continue;
    }

    const legacyCategory: SoundCategory = resolvedEventId === 'end' ? 'end' : 'start';
    const eventSpec = SOUND_EVENT_MAP[resolvedEventId];

    if (!candidateId || !validEntryMap.has(candidateId)) {
      issues.push({
        field: `${prefix}.candidateId`,
        candidateId,
        message: `Var olmayan veya uydurma candidateId: "${candidateId || 'boş'}".`,
      });
      continue;
    }

    const entryInfo = validEntryMap.get(candidateId)!;
    if (itemThemeId !== expectedGameCode) {
      issues.push({
        field: `${prefix}.themeId`,
        candidateId,
        message: `Seçim themeId "${expectedGameCode}" olmalı (gelen: "${itemThemeId}").`,
      });
    }

    // Decision handling (ACCEPT / REJECT / NEEDS_REVIEW)
    const rawDecision =
      typeof item?.decision === 'string' ? item.decision.trim().toUpperCase() : 'ACCEPT';
    if (rawDecision !== 'ACCEPT' && rawDecision !== 'REJECT' && rawDecision !== 'NEEDS_REVIEW') {
      issues.push({
        field: `${prefix}.decision`,
        candidateId,
        message: `decision "ACCEPT", "REJECT" veya "NEEDS_REVIEW" olmalıdır (gelen: "${rawDecision}").`,
      });
      continue;
    }

    // Source class validation
    const rawSourceClass =
      typeof item?.sourceClass === 'string' ? item.sourceClass.trim().toUpperCase() : undefined;
    let sourceClass: SourceAuthenticityClass | undefined;
    if (rawSourceClass) {
      if (!VALID_SOURCE_CLASSES.has(rawSourceClass as SourceAuthenticityClass)) {
        issues.push({
          field: `${prefix}.sourceClass`,
          candidateId,
          message: `Geçersiz sourceClass: "${rawSourceClass}". A, B, C, D, E veya F olmalıdır.`,
        });
        continue;
      }
      sourceClass = rawSourceClass as SourceAuthenticityClass;
    }

    const aestheticReason =
      typeof item?.aestheticReason === 'string' && item.aestheticReason.trim()
        ? item.aestheticReason.trim()
        : typeof item?.reason === 'string'
        ? item.reason.trim()
        : '';

    if (rawDecision === 'REJECT') {
      rejectedCandidates.push({
        candidateId: entryInfo.baseCandidateId,
        reason: aestheticReason || 'V3 Neon analizinde REJECT kararı verildi.',
      });
      continue;
    }

    if (rawDecision === 'NEEDS_REVIEW') {
      needsReviewCandidates.push({
        candidateId: entryInfo.baseCandidateId,
        eventId: resolvedEventId,
        reason: aestheticReason || 'Ek doğrulama gerekli (NEEDS_REVIEW).',
      });
      continue;
    }

    // Parse optional referenceMatchStatus
    const rawRefMatchStatus =
      typeof item?.referenceMatchStatus === 'string'
        ? item.referenceMatchStatus.trim().toUpperCase()
        : undefined;
    let referenceMatchStatus: 'VERIFIED_REFERENCE_MATCHED' | 'UNVERIFIED_IDENTITY' | undefined;
    if (rawRefMatchStatus) {
      if (
        rawRefMatchStatus !== 'VERIFIED_REFERENCE_MATCHED' &&
        rawRefMatchStatus !== 'UNVERIFIED_IDENTITY'
      ) {
        issues.push({
          field: `${prefix}.referenceMatchStatus`,
          candidateId,
          message: `Geçersiz referenceMatchStatus: "${rawRefMatchStatus}". "VERIFIED_REFERENCE_MATCHED" veya "UNVERIFIED_IDENTITY" olmalıdır.`,
        });
        continue;
      }
      referenceMatchStatus = rawRefMatchStatus as
        | 'VERIFIED_REFERENCE_MATCHED'
        | 'UNVERIFIED_IDENTITY';
    }

    // Resolve candidate security metadata (candidate store metadata overrides/augments reel entry & JSON)
    const candMeta =
      candidateMetaById?.get(entryInfo.baseCandidateId) ??
      candidateMetaById?.get(candidateId);
    const reelEntry = entryInfo.reelEntry;
    const effectiveOriginType = candMeta?.originType ?? reelEntry?.originType;
    const effectiveSourceClass = effectiveOriginType
      ? inferSourceAuthenticityClass(
          effectiveOriginType,
          candMeta?.sourceClass ?? reelEntry?.sourceClass ?? sourceClass,
          candMeta?.sourceName
        )
      : candMeta?.sourceClass ?? reelEntry?.sourceClass ?? sourceClass;
    const effectiveIsReference = Boolean(candMeta?.isReference ?? reelEntry?.isReference);
    const effectivePromoted = Boolean(candMeta?.promotedForFinal ?? reelEntry?.promotedForFinal);
    const effectivePersonalUseOnly =
      typeof candMeta?.personalUseOnly === 'boolean'
        ? candMeta.personalUseOnly
        : typeof reelEntry?.personalUseOnly === 'boolean'
        ? reelEntry.personalUseOnly
        : undefined;
    const effectiveLicenseVerified =
      typeof candMeta?.licenseVerified === 'boolean'
        ? candMeta.licenseVerified
        : typeof reelEntry?.licenseVerified === 'boolean'
        ? reelEntry.licenseVerified
        : undefined;

    const isClassCCandidate =
      effectiveSourceClass === 'C' ||
      sourceClass === 'C' ||
      effectiveOriginType === 'original_soundtrack';

    const explicitSoundtrackSlice = Boolean(item?.isSoundtrackSlice);

    // Hard gate: Class C references (`isReference === true`) or un-sliced raw Class C selections cannot be auto-selected via Pass-1;
    // users must extract bounded segments via the Soundtrack Slice Selector (`personalUseOnly: true`).
    if (isClassCCandidate && (effectiveIsReference || !explicitSoundtrackSlice)) {
      issues.push({
        field: `${prefix}.sourceClass`,
        candidateId,
        message: `Sınıf C (soundtrack / tam şarkı) adayı Pass-1 üzerinden doğrudan ACCEPT/terfi edilemez (${candidateId}); kesit için Soundtrack Parça Seçici'yi kullanın.`,
      });
      continue;
    }

    const canAcceptPromotedOriginal =
      effectivePromoted && (effectiveSourceClass === 'A' || effectiveSourceClass === 'B');
    const canAcceptPersonalOriginal = isUnverifiedPersonalOriginalAllowed({
      sourceClass: effectiveSourceClass,
      originType: effectiveOriginType,
      isReference: effectiveIsReference,
      personalUseOnly: effectivePersonalUseOnly,
    });
    const canAcceptBoundedSoundtrack =
      isClassCCandidate &&
      explicitSoundtrackSlice &&
      !effectiveIsReference &&
      effectivePersonalUseOnly === true;

    // Hard gate: Reference candidates MUST NOT leak into finals unless explicitly promoted (Class A/B only)
    if (effectiveIsReference && !canAcceptPromotedOriginal) {
      issues.push({
        field: `${prefix}.candidateId`,
        candidateId,
        message: `Referans aday (${candidateId}) yalnızca reference_reel içindir; UI'da Sınıf A/B olarak açıkça "finale terfi ettir" onayı verilmeden ACCEPT edilemez.`,
      });
      continue;
    }

    // Hard gate: Unverified license candidates MUST NOT enter finals unless explicitly promoted Class A/B
    // OR non-reference Class A/B original_game candidate flagged personalUseOnly: true OR bounded Class C soundtrack slice
    if (
      effectiveLicenseVerified === false &&
      !canAcceptPromotedOriginal &&
      !canAcceptPersonalOriginal &&
      !canAcceptBoundedSoundtrack
    ) {
      issues.push({
        field: `${prefix}.licenseVerified`,
        candidateId,
        message: `Lisansı doğrulanmamış aday (${candidateId}) açık Sınıf A/B terfi onayı veya referans dışı kişisel orijinal oyun koşulu (Sınıf A/B + originType: original_game + personalUseOnly: true) olmadan mastering/ZIP aşamasına ACCEPT edilemez.`,
      });
      continue;
    }

    // Validate referenceIds if provided (2d: enforce A/B/C class, current referenceReel membership, and non-blocking event-type mismatch warning)
    const rawRefs = Array.isArray(item?.referenceIds) ? item.referenceIds : [];
    const referenceIds: string[] = [];
    const refMismatchWarnings: string[] = [];
    let hasReferenceIdError = false;
    for (const ref of rawRefs) {
      const refStr = String(ref).trim();
      if (!refStr) continue;
      if (referenceMetaById) {
        const refMeta = referenceMetaById.get(refStr);
        if (!refMeta) {
          hasReferenceIdError = true;
          if (referenceMetaById.size === 0 || (validReferenceIds && validReferenceIds.size === 0)) {
            issues.push({
              field: `${prefix}.referenceIds`,
              candidateId,
              message: `Doğrulanmış referans yokken uydurma referenceId ("${refStr}") kullanılamaz.`,
            });
          } else {
            issues.push({
              field: `${prefix}.referenceIds`,
              candidateId,
              message: `Var olmayan referans kimliği: "${refStr}".`,
            });
          }
          continue;
        }
        if (!refMeta.sourceClass || !VALID_REFERENCE_SOURCE_CLASSES.has(refMeta.sourceClass)) {
          hasReferenceIdError = true;
          issues.push({
            field: `${prefix}.referenceIds`,
            candidateId,
            message: `Referans kimliği "${refStr}" geçerli A/B/C sınıfında değil (sınıf: ${
              refMeta.sourceClass ?? 'sınıfsız'
            }). D/E veya sınıfsız referans kabul edilmez.`,
          });
          continue;
        }
        if (!refMeta.inReferenceReel) {
          hasReferenceIdError = true;
          issues.push({
            field: `${prefix}.referenceIds`,
            candidateId,
            message: `Referans kimliği "${refStr}" güncel reference_reel manifestinde (workspace.referenceReel.entries) bulunmuyor; reele girmemiş referans kabul edilmez.`,
          });
          continue;
        }
        referenceIds.push(refStr);
        if (
          refMeta.targetEventHint &&
          refMeta.targetEventHint !== 'auto' &&
          refMeta.targetEventHint !== resolvedEventId
        ) {
          refMismatchWarnings.push(
            `${refStr} hedef olayı (${refMeta.targetEventHint}) ile seçilen olay (${resolvedEventId}) farklı`
          );
        }
      } else if (validReferenceIds && validReferenceIds.size > 0 && !validReferenceIds.has(refStr)) {
        hasReferenceIdError = true;
        issues.push({
          field: `${prefix}.referenceIds`,
          candidateId,
          message: `Var olmayan referans kimliği: "${refStr}".`,
        });
      } else if (validReferenceIds && validReferenceIds.size === 0) {
        hasReferenceIdError = true;
        issues.push({
          field: `${prefix}.referenceIds`,
          candidateId,
          message: `Doğrulanmış referans yokken uydurma referenceId ("${refStr}") kullanılamaz.`,
        });
      } else {
        referenceIds.push(refStr);
      }
    }
    const referenceMatchWarning =
      refMismatchWarnings.length > 0
        ? `Olay türü uyuşmazlığı: ${refMismatchWarnings.join('; ')}.`
        : undefined;

    // Hard gate & verified E -> D promotion:
    // Class E (unvetted stock) candidates can ONLY be accepted into finals when promoted to Class D
    // via referenceMatchStatus === "VERIFIED_REFERENCE_MATCHED" AND at least one valid referenceId.
    const isClassECandidate =
      effectiveSourceClass === 'E' ||
      candMeta?.sourceClass === 'E' ||
      reelEntry?.sourceClass === 'E' ||
      sourceClass === 'E';

    let finalSourceClass = sourceClass;
    if (isClassECandidate) {
      const canPromoteEToD =
        referenceMatchStatus === 'VERIFIED_REFERENCE_MATCHED' &&
        referenceIds.length > 0 &&
        !hasReferenceIdError;
      if (!canPromoteEToD) {
        issues.push({
          field: `${prefix}.sourceClass`,
          candidateId,
          message: `Sınıf E (Jenerik Atmosferik Ses) geçerli referenceIds ve referenceMatchStatus: "VERIFIED_REFERENCE_MATCHED" olmadan Sınıf D'ye yükseltilemez ve final pakete ACCEPT edilemez (${candidateId}).`,
        });
        continue;
      }
      finalSourceClass = 'D';
    }

    const dedupKey = `${entryInfo.baseCandidateId}:${resolvedEventId}`;
    if (seenEventPairs.has(dedupKey)) {
      issues.push({
        field: `${prefix}.candidateId`,
        candidateId,
        message: `${entryInfo.baseCandidateId} aynı olay (${resolvedEventId}) için birden fazla kez seçilemez.`,
      });
      continue;
    }
    seenEventPairs.add(dedupKey);

    const sourceStartSec = Number(item?.sourceStartSec);
    const sourceEndSec = Number(item?.sourceEndSec);
    if (!Number.isFinite(sourceStartSec) || !Number.isFinite(sourceEndSec)) {
      issues.push({
        field: `${prefix}.timestamps`,
        candidateId,
        message: 'sourceStartSec ve sourceEndSec geçerli sayısal değer olmalıdır.',
      });
      continue;
    }
    if (sourceStartSec < 0) {
      issues.push({
        field: `${prefix}.sourceStartSec`,
        candidateId,
        message: `sourceStartSec negatif olamaz (${sourceStartSec}).`,
      });
      continue;
    }
    if (sourceEndSec <= sourceStartSec) {
      issues.push({
        field: `${prefix}.sourceEndSec`,
        candidateId,
        message: `Negatif veya sıfır süre: sourceEndSec (${sourceEndSec}s) > sourceStartSec (${sourceStartSec}s) olmalıdır.`,
      });
      continue;
    }

    const segDuration = sourceEndSec - sourceStartSec;
    const minAllowedDuration =
      eventSpec.importance === 'micro' || eventSpec.importance === 'interaction' ? 0.015 : 0.2;
    if (segDuration < minAllowedDuration) {
      issues.push({
        field: `${prefix}.duration`,
        candidateId,
        message: `[${resolvedEventId}] Kırpma süresi aşırı kısa (${segDuration.toFixed(3)}s). En az ${minAllowedDuration}s olmalıdır.`,
      });
      continue;
    }

    if (sourceEndSec > entryInfo.maxDurationSec + 0.15) {
      issues.push({
        field: `${prefix}.sourceEndSec`,
        candidateId,
        message: `sourceEndSec (${sourceEndSec.toFixed(2)}s), ${candidateId} kaynağının toplam süresini (${entryInfo.maxDurationSec.toFixed(
          2
        )}s) aşıyor.`,
      });
      continue;
    }

    if (
      isClassCCandidate &&
      !isSoundtrackSliceAllowed({
        sourceClass: effectiveSourceClass,
        originType: effectiveOriginType,
        isReference: effectiveIsReference,
        personalUseOnly: effectivePersonalUseOnly ?? true,
        sliceDurationSec: segDuration,
        maxAllowedSec: Math.max(eventSpec.hardMaxSec, eventSpec.maxPreferredSec + 2),
      })
    ) {
      issues.push({
        field: `${prefix}.duration`,
        candidateId,
        message: `Sınıf C soundtrack adayı (${candidateId}) yalnızca ${resolvedEventId} için sınırlı bir kesit olarak kabul edilir (${segDuration.toFixed(
          2
        )}s sınırı aşıyor veya personalUseOnly eksik).`,
      });
      continue;
    }

    // 5-axis scores or legacy score
    const identityScore = item?.identityScore !== undefined ? Number(item.identityScore) : undefined;
    const familyCoherenceScore =
      item?.familyCoherenceScore !== undefined ? Number(item.familyCoherenceScore) : undefined;
    const functionalScore =
      item?.functionalScore !== undefined ? Number(item.functionalScore) : undefined;
    const fatigueScore = item?.fatigueScore !== undefined ? Number(item.fatigueScore) : undefined;
    const technicalScore =
      item?.technicalScore !== undefined ? Number(item.technicalScore) : undefined;

    let overallScore = Number(item?.overallScore ?? item?.score);
    if (
      !Number.isFinite(overallScore) &&
      identityScore !== undefined &&
      familyCoherenceScore !== undefined &&
      functionalScore !== undefined &&
      fatigueScore !== undefined &&
      technicalScore !== undefined
    ) {
      overallScore = computeV3WeightedScore({
        identityScore,
        familyCoherenceScore,
        functionalScore,
        fatigueScore,
        technicalScore,
      });
    }

    if (!Number.isFinite(overallScore) || overallScore < 0 || overallScore > 100) {
      issues.push({
        field: `${prefix}.score`,
        candidateId,
        message: 'overallScore / score 0 ile 100 arasında olmalıdır.',
      });
      continue;
    }

    const confidence = Number(item?.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      issues.push({
        field: `${prefix}.confidence`,
        candidateId,
        message: 'confidence 0 ile 1 arasında olmalıdır (örn. 0.88).',
      });
      continue;
    }

    if (!aestheticReason) {
      issues.push({
        field: `${prefix}.aestheticReason`,
        candidateId,
        message: 'aestheticReason / reason alanı boş bırakılamaz.',
      });
      continue;
    }

    const rawAlts = Array.isArray(item?.alternativeCandidates)
      ? item.alternativeCandidates
      : Array.isArray(item?.alternatives)
      ? item.alternatives
      : [];
    const validAlternatives: string[] = [];
    for (const alt of rawAlts) {
      const altId = String(alt).trim();
      if (!altId) continue;
      if (!validEntryMap.has(altId)) {
        issues.push({
          field: `${prefix}.alternativeCandidates`,
          candidateId,
          message: `alternativeCandidates içinde geçersiz kimlik: "${altId}".`,
        });
      } else {
        validAlternatives.push(validEntryMap.get(altId)!.baseCandidateId);
      }
    }

    const rawVariant = Number(item?.variantIndex ?? 1);
    const variantIndex = (
      eventSpec.variantCount === 3 && (rawVariant === 2 || rawVariant === 3) ? rawVariant : 1
    ) as 1 | 2 | 3;

    const defaultFadeIn = eventSpec.importance === 'micro' ? 4 : 8;
    const defaultFadeOut =
      eventSpec.importance === 'micro'
        ? 35
        : eventSpec.importance === 'interaction'
        ? 40
        : eventSpec.importance === 'functional'
        ? 55
        : 65;

    const minFadeOut = eventSpec.importance === 'micro' ? 20 : 30;
    const maxFadeOut = eventSpec.importance === 'micro' ? 60 : 80;
    const suggestedFadeInMs = Number(item?.suggestedFadeInMs ?? defaultFadeIn);
    const suggestedFadeOutMs = Number(item?.suggestedFadeOutMs ?? defaultFadeOut);
    const tailCutDetected = item?.tailCutDetected === true;

    normalizedSelections.push({
      batchId: batchId || matchedBatch?.batchId,
      candidateId: entryInfo.baseCandidateId,
      themeId: expectedGameCode,
      category: legacyCategory,
      eventId: resolvedEventId,
      variantIndex,
      sourceClass: finalSourceClass,
      referenceIds,
      referenceMatchStatus,
      referenceMatchWarning,
      identityScore:
        identityScore !== undefined && Number.isFinite(identityScore) ? identityScore : undefined,
      familyCoherenceScore:
        familyCoherenceScore !== undefined && Number.isFinite(familyCoherenceScore)
          ? familyCoherenceScore
          : undefined,
      functionalScore:
        functionalScore !== undefined && Number.isFinite(functionalScore)
          ? functionalScore
          : undefined,
      fatigueScore:
        fatigueScore !== undefined && Number.isFinite(fatigueScore) ? fatigueScore : undefined,
      technicalScore:
        technicalScore !== undefined && Number.isFinite(technicalScore)
          ? technicalScore
          : undefined,
      decision: 'ACCEPT',
      sourceStartSec: Math.round(sourceStartSec * 1000) / 1000,
      sourceEndSec: Math.min(
        entryInfo.maxDurationSec,
        Math.round(sourceEndSec * 1000) / 1000
      ),
      score: Math.round(overallScore * 10) / 10,
      confidence: Math.round(confidence * 100) / 100,
      aestheticReason,
      suggestedFadeInMs: Number.isFinite(suggestedFadeInMs)
        ? Math.min(40, Math.max(2, Math.round(suggestedFadeInMs)))
        : defaultFadeIn,
      suggestedFadeOutMs: Number.isFinite(suggestedFadeOutMs)
        ? Math.min(maxFadeOut, Math.max(minFadeOut, Math.round(suggestedFadeOutMs)))
        : defaultFadeOut,
      tailCutDetected,
      alternativeCandidates: validAlternatives,
    });
  }

  if (Array.isArray(obj.rejectedCandidates)) {
    for (const rej of obj.rejectedCandidates) {
      if (rej && typeof rej === 'object') {
        const r = rej as Record<string, unknown>;
        const cid = typeof r.candidateId === 'string' ? r.candidateId.trim() : '';
        const reason = typeof r.reason === 'string' ? r.reason.trim() : '';
        if (cid && validEntryMap.has(cid)) {
          rejectedCandidates.push({
            candidateId: validEntryMap.get(cid)!.baseCandidateId,
            reason: reason || 'Harici Neon analizinde elendi.',
          });
        }
      }
    }
  }

  if (
    normalizedSelections.length === 0 &&
    rejectedCandidates.length === 0 &&
    needsReviewCandidates.length === 0
  ) {
    issues.push({
      field: 'selections',
      message: 'selections veya rejectedCandidates içinde en az 1 geçerli aday kaydı bulunmalıdır.',
    });
  }

  if (issues.length > 0) {
    return {
      valid: false,
      issues,
      correctionPrompt: matchedBatch ? buildNeonCorrectionPrompt(matchedBatch, issues) : undefined,
    };
  }

  return {
    valid: true,
    parsed: {
      batchId,
      themeId: expectedGameCode,
      scope,
      selections: normalizedSelections,
      rejectedCandidates,
      needsReviewCandidates,
    },
    issues: [],
  };
}

/**
 * Strictly validates Pass 2 Aesthetic Review JSON against existing final WAV IDs.
 */
export function validatePass2ReviewJson(
  rawJsonText: string,
  expectedGameCode: GameCode,
  pass2Reel: AuditionReelBatch | null,
  finals: FinalSoundAsset[],
  candidateDurationsById: Map<string, number>
): NeonImportValidationResult<NeonPass2ImportPayload> {
  const issues: ValidationIssue[] = [];
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(extractJsonFromText(rawJsonText));
  } catch (err) {
    issues.push({
      field: 'json',
      message: `JSON ayrıştırma hatası: ${err instanceof Error ? err.message : 'Geçersiz JSON.'}`,
    });
    return {
      valid: false,
      issues,
      correctionPrompt: pass2Reel ? buildNeonCorrectionPrompt(pass2Reel, issues) : undefined,
    };
  }

  const obj = parsedRaw as Record<string, unknown>;
  const batchId = typeof obj?.batchId === 'string' ? obj.batchId.trim() : '';
  const themeId = typeof obj?.themeId === 'string' ? obj.themeId.trim() : '';
  if (themeId !== expectedGameCode) {
    issues.push({
      field: 'themeId',
      message: `themeId "${expectedGameCode}" olmalı (gelen: "${themeId}").`,
    });
  }

  const finalMap = new Map(finals.map((f) => [f.id, f]));
  const rawReviews = Array.isArray(obj?.reviews) ? obj.reviews : null;
  if (!rawReviews || rawReviews.length === 0) {
    issues.push({ field: 'reviews', message: 'reviews dizisi boş olamaz.' });
    return {
      valid: false,
      issues,
      correctionPrompt: pass2Reel ? buildNeonCorrectionPrompt(pass2Reel, issues) : undefined,
    };
  }

  const reviews: NeonPass2ReviewItem[] = [];
  for (let i = 0; i < rawReviews.length; i++) {
    const item = rawReviews[i] as Record<string, unknown>;
    const prefix = `reviews[${i}]`;
    const finalId = typeof item?.finalId === 'string' ? item.finalId.trim() : '';
    if (!finalId || !finalMap.has(finalId)) {
      issues.push({
        field: `${prefix}.finalId`,
        candidateId: finalId,
        message: `Geçersiz finalId: "${finalId}". Geçerliler: ${Array.from(finalMap.keys()).join(', ')}`,
      });
      continue;
    }

    const decision = item?.decision;
    if (
      decision !== 'approve' &&
      decision !== 'revise_trim' &&
      decision !== 'replace_with_alternative' &&
      decision !== 'reject'
    ) {
      issues.push({
        field: `${prefix}.decision`,
        candidateId: finalId,
        message: `Geçersiz decision: "${String(decision)}".`,
      });
      continue;
    }

    const fin = finalMap.get(finalId)!;
    const origDur = candidateDurationsById.get(fin.candidateId) ?? 30;

    if (decision === 'revise_trim') {
      const rs = Number(item.revisedStartSec);
      const re = Number(item.revisedEndSec);
      if (!Number.isFinite(rs) || !Number.isFinite(re) || rs < 0 || re <= rs || re > origDur + 0.15) {
        issues.push({
          field: `${prefix}.revisedTrim`,
          candidateId: finalId,
          message: `revise_trim için geçerli revisedStartSec/revisedEndSec (0..${origDur.toFixed(2)}s) gereklidir.`,
        });
        continue;
      }
    }

    if (decision === 'replace_with_alternative') {
      const repId =
        typeof item.replacementCandidateId === 'string'
          ? item.replacementCandidateId.trim()
          : '';
      if (!repId || !candidateDurationsById.has(repId)) {
        issues.push({
          field: `${prefix}.replacementCandidateId`,
          candidateId: finalId,
          message: `Geçersiz replacementCandidateId: "${repId}".`,
        });
        continue;
      }
    }

    reviews.push({
      finalId,
      outputFilename: fin.outputFilename,
      naturalStart: Boolean(item.naturalStart),
      naturalEnd: Boolean(item.naturalEnd),
      abruptCutFeel: Boolean(item.abruptCutFeel),
      tailCutDetected: Boolean(item.tailCutDetected),
      fitsGameAtmosphere: Boolean(item.fitsGameAtmosphere),
      fatiguingOnRepeat: Boolean(item.fatiguingOnRepeat),
      fitsTargetFunction: Boolean(item.fitsTargetFunction),
      decision,
      revisedStartSec:
        item.revisedStartSec !== undefined ? Number(item.revisedStartSec) : undefined,
      revisedEndSec: item.revisedEndSec !== undefined ? Number(item.revisedEndSec) : undefined,
      revisedFadeInMs:
        item.revisedFadeInMs !== undefined ? Number(item.revisedFadeInMs) : undefined,
      revisedFadeOutMs:
        item.revisedFadeOutMs !== undefined ? Number(item.revisedFadeOutMs) : undefined,
      replacementCandidateId:
        typeof item.replacementCandidateId === 'string'
          ? item.replacementCandidateId.trim()
          : undefined,
      reviewReason:
        typeof item.reviewReason === 'string' && item.reviewReason.trim()
          ? item.reviewReason.trim()
          : '2. aşama estetik değerlendirmesi.',
    });
  }

  if (issues.length > 0) {
    return {
      valid: false,
      issues,
      correctionPrompt: pass2Reel ? buildNeonCorrectionPrompt(pass2Reel, issues) : undefined,
    };
  }

  return {
    valid: true,
    parsed: {
      batchId: batchId || pass2Reel?.batchId || `${GAME_THEME_MAP[expectedGameCode].idPrefix}-P2`,
      themeId: expectedGameCode,
      reviews,
    },
    issues: [],
  };
}
