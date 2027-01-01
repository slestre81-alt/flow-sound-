> Önceki sürüme ait arşiv belgesidir. Güncel kullanım için README.md dosyasına bakın.

# Flow Sound Curator — Kullanım Kılavuzu

Flow Sound Curator; 7 tema (`Cyberpunk 2077`, `GTA 6`, `RDR2`, `The Witcher 3`, `Elden Ring`, `Death Stranding 2`, `Kağıt / Ahşap`) için ses adaylarını bulmanızı, tarayıcıda dinlemenizi, kesit almanızı ve Flow 3.1.0 uyumlu ZIP ses paketini indirmenizi sağlayan yerel katalog stüdyosudur.

## 1. Hızlı İş Akışı (Bul → Dinle → Seç → İndir)

1. **Tema Seçin & Tarayın:** Üst çubuktan temayı seçin ve **"Tara (Metadata-Önce)"** butonuna tıklayın. Tarama sırasında yalnızca ses bilgileri (metadata) çekilir; ses dosyaları yer kaplamamak için siz oynatana veya seçene kadar indirilmez.
2. **Olay Ağacından Hedef Seçin:** Sol sütundaki 44 etkileşim olayından birini seçin (veya **Temel 10 / Pilot 23 / Tam 39+9** kapsam düğmelerini kullanın). Eksik kalan olaylarda Flow oynatıcısı tanımlı **alias** eşlemesini (`→ ui_open` gibi) kullanabilir; bunu mavi bilgi kutusundan görebilirsiniz.
3. **Adayları Dinleyin & Bölümleri İnceleyin:** Adaylar asla gizlenmez; dört net grupta listelenir:
   - **1. Oyunun kendi sesleri (Sınıf A/B/C):** Otomatik öneri yalnızca bu havuzdaki kısa (`≤ 15 sn`) veya uygun pencere seslerinden seçer.
   - **2. Aynı serinin başka oyunu:** Örneğin DS2 ekranında Death Stranding 1, RDR2 ekranında RDR1 kayıtları ayrı rozetle gösterilir; yalnızca elle seçilebilir.
   - **3. Topluluk ve soundboard** & **4. Benzer his veren stok:** Elle seçilebilir; `hedef süreden kısa / uzun` veya anlamsal uyarılar rozet olarak gösterilir.
4. **Tek Tıkla Atayın veya Soundtrack'tan Kesit Alın:**
   - Kısa seslerde **"Seç"** ile doğrudan slot `01..03` üzerine atayın ve Mastered / Ham kaynak A/B oynatıcısıyla karşılaştırın.
   - Uzun resmi OST parçalarında (>15 sn) **"Parça Seç ve Ata"** veya imza olaylarında **"Resmî OST'den kesit öner"** kısayolunu kullanın. Parça Seçici'de zoom, ince ayar (`±0.05s / ±0.5s`), sessizlik önerileri, çoklu aralık önizleme kuyruğu ve `-50 dBFS` doğal decay koruma ayarları yer alır (`> 15 sn` kesit doğrudan atanamaz).
5. **Simülatörde Ses Dengesini Test Edin:** **"Simülatör"** sekmesinden gerçekçi odak/tıklama dizisini çalın ve `Mikro`, `Etkileşim`, `İşlevsel` sınıfları için `±3 dB`, `İmza` sınıfı için `-3 .. 0 dB` (master tepe `-3 dBFS` tavanı korumalı) göreli ses ayarı uygulayın.
6. **Flow Uygunluk Kontrolü & ZIP İndir:** Sağ üstteki **"Seçilenleri hazırla ve ZIP indir"** butonuna tıklayın:
   - Dahil etmek istediğiniz bir veya birden çok temayı işaretleyin.
   - **Kırmızı engelleyici hatalar** (eksik/bozuk WAV, `-3 dBFS` üstü tepe, Ajv şema hatası, SHA-256 uyumsuzluğu) indirmeyi durdurur.
   - **Sarı uyarılar** (`MISSING` olaylar, hedef pencere dışı süreler, `KAYNAK_KISA`, `personalUseOnly`) indirmeyi engellemez.

## 2. Klavye Kısayolları (`?` ile Açılır)

- `↑` / `↓`: Aday listesinde yukarı veya aşağı odaklan
- `←` / `→`: Olay ağacında önceki veya sonraki olaya geç
- `Space`: Odaklı adayı oynat / duraklat
- `Enter`: Odaklı adayı seçili slota ata ve bir sonraki boş olaya ilerle
- `F`: Favori olarak işaretle / kaldır
- `X`: Reddet / geri al (kayıt silinmez, alta düşer)
- `?`: Kısayol yardım penceresini aç / kapat

## 3. Toplu Yükleme & Yedekleme

- **Toplu Yükle:** Yerel ses dosyalarını, klasörleri veya ZIP arşivlerini sürükleyip bırakabilirsiniz. Klasör ve dosya adlarından (`menu_open.wav`, `nav_up.ogg` vb.) hedef olay otomatik tahmin edilir. `.wem`, `.awc`, `.bnk`, `.fsb` gibi ham oyun arşivi uzantıları için yerleşik `vgmstream-cli` dönüştürme kılavuzu gösterilir.
- **Yedekleme (Üst Çubuk):** Çalışma alanı değiştikçe üst çubukta **"Yedek Gerekli"** uyarısı ve tahmini ZIP boyutu görünür. Tam yedek yalnızca seçilen/kırpılan WAV'ları, kullanıcı yüklemelerini ve workspace `state.json` dosyasını içerir; geçici aday ses önbelleği (`_audio_cache`) yedekten hariç tutulur.
