> Önceki sürüme ait arşiv belgesidir. Güncel kullanım için README.md dosyasına bakın.

# Reference-Based Curation & Authenticity Matching Report

## 1. Mimari İlke: Referans Önce, Kural Sonra
Flow AI Sound Curator V3, dış Gemini 4 Neon Playground değerlendirmesini kör metin kurallarına değil, mümkün olan her temada **doğrulanmış gerçek oyun referans seslerine (`reference_reel.mp3`)** dayandırır.

## 2. Cyberpunk 2077 Referans Hattı (Canlı Doğrulanan Akış)
- **Birincil Referans Kaynağı**: Cyberpunk 2077 SoundDB OpenAPI v1 (`https://sounddb.zhincore.eu/v1/version` -> `2.3.1b-2`, `/v1/search/sounds`).
- **Gerçek Ses Önizleme Akışı**: `https://static.zhincore.eu/cp/sfx/<soundHashId>.ogg` — her indirilen önizleme ikili sihirli bayt (`OggS`), minimum boyut (`>= 256 B`), SHA-256 tekilleştirme ve FFprobe PCM sessizlik/NaN testlerinden geçer.
- **Kimlik ve Hak Ayrımı (Dürüstlük Kuralı)**:
  - İndirilen SoundDB OGG önizlemeleri **Kaynak Sınıfı `A` (`original_game`, `isReference: true`, `REF001..`)** olarak işaretlenir.
  - Ancak `licenseVerified: false` ve `PROPRIETARY_GAME_AUDIO_REFERENCE` olarak tutulur; çünkü gerçek oyun varlığı olması açık ticari yeniden dağıtım lisansı olduğu anlamına gelmez.
- **Bundle Otomasyonu**: `buildAuditionBundleZip` fonksiyonu, bir temada en az 1 doğrulanmış referans bulunduğunda `audition_reel.mp3` + `audition_manifest.json` + `neon_analysis_prompt.txt` ile birlikte **`reference_reel.mp3` ve `reference_manifest.json`** dosyalarını da otomatik olarak tek ZIP içine paketler.

## 3. `UNVERIFIED_IDENTITY` Dürüstlük Kuralı
- Herhangi bir temada henüz yüklenmiş veya canlı doğrulanmış referans ses (`isReference: true`) yoksa:
  - Prompt içinde açıkça `REFERANS DURUMU: UNVERIFIED_IDENTITY` uyarısı verilir.
  - Neon JSON doğrulayıcı (`validatePass1NeonJson`), `validReferenceIds` boşken gönderilen uydurma `"referenceIds": ["REF001"]` alanlarını reddeder.
  - Manifest v3.0.0 içinde referanssız onaylanan veya önceki V2 pilotundan devralınan varlıklar **`referenceMatchStatus: "UNVERIFIED_IDENTITY"`** olarak dürüstçe raporlanır; asla sahte referans eşleşmesi yazılmaz.

## 4. Mevcut Pilot Durumu
- Önceden onaylanmış **6/6 Cyberpunk 2077 Pass-2 Final WAV (`cyberpunk_start_01..03.wav`, `cyberpunk_end_01..03.wav`)** dosyaları V2 döneminde Freesound `licensed_alternative` (Sınıf `D`) kaynaklarından harici Neon analiziyle üretildiğinden, V3 göçünde dürüstçe `sourceClass: "D"` ve `referenceMatchStatus: "UNVERIFIED_IDENTITY"` olarak etiketlenmiş ve veri kaybı olmadan korunmuştur.
- `Kaynak & Kimlik` panelinden SoundDB referansları çekildiğinde `REF001..` paketi anında oluşturulur ve 13 eksik UI/sistem olayı referansla karşılaştırılarak kürate edilebilir.
