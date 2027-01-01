> Önceki sürüme ait arşiv belgesidir. Güncel kullanım için README.md dosyasına bakın.

# Game Audio Identity Profiles (AAA Forensic Specifications)

Her oyun teması yüzeysel atmosfer etiketleri yerine **enstrüman/malzeme, transient profili, tını & doku, frekans dengesi, armonik yapı, sönümleme/yankı, menü etkileşim dili, görev/odak karakteri, çapraz oyun ayrımı ve yasaklı jenerik sesler** üzerinden adli düzeyde tanımlanmıştır (`src/shared/identityProfiles.ts`).

**Ortak Taksonomi Süre Tasarım Hedefleri (`src/shared/taxonomy.ts` — üst sınır değil, doğal decay `-50 dBFS`'e kadar korunur):**
- **Mikro UI (`ui_click`, `ui_tab`, `ui_dropdown`):** `100–300 ms` (`ui_slider` / `ui_hover`: `40–120 ms`)
- **Etkileşim UI (`ui_select`, `ui_open`, `ui_close`, `ui_toggle_*`):** `200–600 ms` (`0.2–0.6 s`)
- **İşlevsel (`pause`, `resume`, `ui_save`):** `0.4–1.0 s` (`break_start`/`break_end`: `1.0–2.5 s`, `error`/`notification`: `0.8–2.0 s`)
- **Focus Start (`start`) & Tema İmzası (`theme_switch`):** `1.5–3.0 s`
- **Focus Complete (`end`):** `3.0–5.0 s`

---

## 1. Cyberpunk 2077 (`cyberpunk`) — First Pilot
- **İmza Özeti**: Kiroshi optik HUD, Netrunner arayüzü ve Night City donanımının keskin, cam-metal mikro klikleri ile sıcak analog/dijital hibrit synth çözülüşlerinin birleşimi.
- **UI Karakteri**: Kuru, ultra-temiz optik/dijital röle tıkları (`ui_menu_*`, `ui_hacking_*`), ince yüksek-orta netlikte veri onayları, asla cırtlak olmayan HUD tepkileri.
- **Enstrüman & Malzeme**: Analog polifonik synth (Prophet/CS-80 gövdesi), cam-metal elektro-optik anahtar, bant-geçişli hologram tarama dokusu, kontrollü sub-bass.
- **Transient & Frekans**: Mikro UI 2–10 ms yuvarlatılmış dijital atak, 1.2–4.5 kHz netlik, 8 kHz üstü keskin sibilans yok. İmza seslerde 180–600 Hz sıcak analog gövde.
- **Sönümleme**: Mikro UI kuru ve net (`100–300 ms`; slider/hover `40–120 ms`), etkileşim `200–600 ms`. Focus Start `1.5–3.0 s`; Focus Complete `3.0–5.0 s` kontrollü analog oda/synth kuyruğu (`-50 dBFS`'e dek kesilmeden).
- **Karıştırılmamalı**: GTA 6'nın güneşli tropikal synthwave sıcaklığına veya DS2'nin steril minimalizmine kaymamalı; 90'lar arcade lazeri veya ucuz sine beep kesinlikle elenir.

## 2. GTA 6 — Leonida / Vice City (`gta6`)
- **İmza Özeti**: Modern Rockstar Frontend & akıllı telefon (`PHONE_APP_SOUNDSET`) dokunsallığı ile sıcak Miami/Leonida analog synth, Rhodes/electric piano ve rafine pop-sinematik başarı hissi.
- **UI Karakteri**: Pürüzsüz, tok, yüksek prodüksiyonlu haptik telefon/menü tıkları (`NAV_UP`, `NAV_DOWN`, `ACCEPT`, `BACK`, `SELECT`, `WAYPOINT`, `PAUSE`).
- **Enstrüman & Malzeme**: Sıcak analog synth & hafif chorus pad, Rhodes elektrik piyano, haptik cam dokunma tıkları.
- **Sönümleme**: Mikro telefon/UI tıkları temiz (`100–300 ms`; slider/hover `40–120 ms`), etkileşim `200–600 ms`. Focus Start `1.5–3.0 s`; Focus Complete `3.0–5.0 s` sıcak analog kuyruklu (doğal decay kesilmeden).
- **Karıştırılmamalı**: Cyberpunk 2077 sibernetik keskinliğine kaymamalı. GTA V / GTA Online / Vice City (2002) sesleri asla GTA 6 orijinali gibi etiketlenmez.

## 3. Red Dead Redemption 2 (`rdr2`)
- **İmza Özeti**: 1899 sınır dönemi dokunsal katalog kağıdı, ahşap/pirinç mekanik tıklar (`HUD_PLAYER_MENU`), doğal akustik/resonator gitar ve ağırbaşlı pastoral western dinginliği.
- **Enstrüman & Malzeme**: Akustik steel-string / Dobro gitar, kalın basılı katalog kağıdı hışırtısı, deri/ahşap mekanik tık, mat pirinç cep saati ağırlığı.
- **Sönümleme**: Mikro UI yakın mikrofonlu kuru oda sesi (`100–300 ms`; slider/hover `40–120 ms`), etkileşim `200–600 ms`. Focus Start `1.5–3.0 s`; Focus Complete `3.0–5.0 s` doğal ahşap gitar gövdesi ve yumuşak salon sönümlemesi (doğal kuyruk kesilmeden).
- **Karıştırılmamalı**: Dijital synth kesinlikle yasak; Witcher 3 lavta/slav folkloru ile veya karikatür kovboy ıslığı/kamçı klişeleriyle karıştırılmaz.

## 4. The Witcher 3: Wild Hunt (`witcher3`)
- **İmza Özeti**: Ortaçağ parşömen/deri arayüz dokusu, Slav-folklorik lavta, lir, kelt arpı ve pastoral/destansı görev kabul-tamamlama asaleti.
- **Enstrüman & Malzeme**: Lavta, kelt arpı, parşömen kağıdı, ahşap sandık/envanter ve mat demir/deri dokusu, ölçülü pizzicato.
- **Sönümleme**: Mikro UI kuru-yakın (`100–300 ms`; slider/hover `40–120 ms`), etkileşim `200–600 ms`. Focus Start `1.5–3.0 s`; Focus Complete `3.0–5.0 s` orta büyüklükte taş/ahşap salon yankısı (doğal kuyruk kesilmeden).
- **Karıştırılmamalı**: Elden Ring kutsal katedral yankısından (daha mistik/soyut) ve RDR2 Amerikan steel-gitarından ayrılır. Çizgi-film peri tozu chime elenir.

## 5. Elden Ring (`eldenring`)
- **İmza Özeti**: Site of Grace dinginliği, antik taş/altın çan rezonansı, kontrollü katedral yankısı ve vakur, sade FromSoftware UI mimarisi.
- **Enstrüman & Malzeme**: Yumuşak antik bronz-altın çan armonisi (tizsiz), taş/mermer sürtünme, mat demir mikro tık, eterik saf armonik gövde.
- **Sönümleme**: Mikro UI kısa ve kontrollü (`100–300 ms`; slider/hover `40–120 ms`), etkileşim `200–600 ms`. Focus Start `1.5–3.0 s`; Focus Complete / Grace çözülmesi `3.0–5.0 s` zarif katedral/hava sönümlemesi (doğal kuyruk kesilmeden).
- **Karıştırılmamalı**: Korku jumpscare veya dissonant screech yasak; Witcher 3 halk/tavern enstrümanlarından kesin olarak ayrılır.

## 6. Death Stranding 2: On The Beach (`ds2`)
- **İmza Özeti**: Odradek / Bridges / Drawbridge terminal hassasiyeti, ultra-temiz minimalist Japon sci-fi donanım sesleri ve melankolik, geniş atmosferik kapanışlar.
- **Enstrüman & Malzeme**: Optik-mekanik tarayıcı klikleri, kristal temizliğinde minimalist dijital-analog tonlar, hafif okyanus/hava pad'i, cam/seramik terminal tıkları.
- **Sönümleme**: Mikro UI ultra-kuru ve hassas (`100–300 ms`; slider/hover `40–120 ms`), etkileşim `200–600 ms`. Focus Start `1.5–3.0 s`; teslimat/Focus Complete `3.0–5.0 s` zarif, ferah ve duygusal kuyruklu (doğal decay kesilmeden).
- **Karıştırılmamalı**: Cyberpunk 2077 yoğun synth/glitch karakterine kaymaz. DS1 (2019) varlıkları asla `DS2_ORIGINAL` olarak etiketlenmez.

## 7. Paper — Minimal Organik (`paper`)
- **İmza Özeti**: El yapımı kağıt dokusu, yumuşak keçe piyano tuşu, doğal ahşap/kalimba tınısı ve sıfır yapaylık taşıyan çalışma masası minimalizmi.
- **Enstrüman & Malzeme**: Gerçek sayfa çevirme foley'i (LaSonotheque CC0), keçe piyano, kalimba/marimba, yumuşak ahşap tıklar (Kenney CC0).
- **Sönümleme**: Mikro UI yakın ve yumuşak (`100–300 ms`; slider/hover `40–120 ms`), etkileşim `200–600 ms`. Focus Start `1.5–3.0 s` doğal piyano/kalimba ifadesi; Focus Complete `3.0–5.0 s` doğal piyano/kalimba çözülmesi (kuyruk kesilmeden).
- **Karıştırılmamalı**: Sentetik synth, plastik tıklama veya RDR2 western tozu içermez.
