# Flow Sound Curator · The Witcher 3 pilotu

44 olayın 48 hedefi için birer ana fikir ve ikişer alternatif bulunur. Bu 144 fikir, oyuna özgü kayıtları arayıp değerlendirmek içindir. Nefes egzersizinin üç önerisi de ayrıca doğrulama gerektirir. Pakette oyun kaydı, müzik veya test sesi yoktur.

## Kurulum

Node.js 22.12 veya üzeri, npm, FFmpeg ve ffprobe gereklidir. Arşivi ayrı bir klasöre açın. İlk kurulum için internet gerekir. Klasörde terminal açıp şu iki komutu çalıştırın.

```sh
npm ci
npm start
```

Tarayıcıda http://127.0.0.1:3000 adresini açın. Çalışmalar yerel data klasöründe kalır. Önceki sürümden veri taşımadan önce yedek alın. İki sunucuyu aynı data klasöründe çalıştırmayın.

## Herhangi bir efekt için üç seçeneği karşılaştırma

1. Witcher 3 panelinin üstündeki **İncelenen efekt** listesinden istediğiniz hedefi seçin. Örneğin **Odak Duraklat** için çarkın açılması, duraklatma menüsüne giriş ve işaret seçerken zamanın yavaşlaması önerilir. Üçünde de beklemeye geçiş duyulmalıdır. İdeal süre 0,65 saniyedir.
2. **Kayıt yükle** ile kullanma hakkınız olan kısa oyun efektlerini, klasörü veya ZIP dosyasını ekleyin. İngilizce arama terimleri veya Türkçe fikir başlığı dosyada geçiyorsa adaylar ilgili kartta görünür. Örneğin pause_menu_enter.wav adı duraklatmanın ilk alternatifine karşılık gelir. Fikir isimleri oyun dosyalarının doğrulanmış adları değildir.
3. **Kayıtlı kaynakları tara** mevcut kaynak listesini çevrimiçi kontrol eder. Bulunan tam kayıtlar tüm fikirlerle eşleştirilir. Referans veya katalog kaydı tek başına seçilebilir ses sayılmaz. Tarama açık web genelinde 144 ayrı sorgu çalıştırmaz. Uygulama oyun müziği indirmez.
4. **Eşleşenler** listesindeki adaylar önce kullanım durumuna, sonra tercih edilen süreye, ani kesilme riskine ve hedef süreye uzaklığa göre sıralanır. Bir karta tıklayarak ilgili fikre ait kayıtları süzebilirsiniz. Eşleşmeyen veya başka yerde kullanılan bir dosyayı **Kayıt havuzu** içinde adıyla ya da numarasıyla arayın.
5. En az iki ayrı aday olduğunda **Adları gizleyerek karşılaştır** ile en çok üçünü dinleyin. Harflerin arkasındaki adları sonradan açabilirsiniz. Dalga biçimleri birbirine çok yakın olanlar ve aynı dosyanın kopyaları bu karşılaştırmada birlikte gösterilmez. Yakınlık uyarısı kesin bir ses tanıma sonucu değildir. Seçilen dosyayı değiştirerek diğer kayıtları da karşılaştırabilirsiniz.
6. **Aday kaydı dinle** oynatıcısında kaydı baştan sona dinleyin. **Atanacak efekt** listesi 48 hedefin tamamını içerir. Hedef değişirse yeni süre, kaynak, hedefe özgü eleme ifadeleri, sessizlik, kırpılma, kopya ve kilit denetimleri yapılır. Yalnızca isim farklıysa hareketin hedefe uyduğunu ayrıca doğrulayabilirsiniz. Teknik sınırlar aşıldığında işlem engellenir.
7. **Bu hedefe ata** boş alanı doldurur. **Seçimi değiştir** önce mevcut kaydın değiştirilmesi için onay ister. **Kaydı taşı** seçeneği eski alanı boşaltır. Hedef doluysa her iki değişiklik için onay gerekir. Önceki ham kayıt havuzda kalır. Kilitli bir alanı değiştirmek için klasik katalogda kilidi açın.
8. **Onaylı ZIP** yalnızca pilotta dinlenip onaylanmış, değişmemiş kayıtları içerir. Tam veya kısmi paketi Pomodoro’nun ses içe aktarma bölümüne verin. Genel dışa aktarma klasik seçimleri de içerebilir. Paketleri paylaşmadan önce dağıtım haklarını kontrol edin.

## Davranış ve kapsam

Witcher 3’te uygun kayıt bulunmazsa ilgili alan boş kalır. Dinleme ile oyuna ve işlevine uygunluğu kullanıcı doğrular. Onaylanan kısa dosyanın tamamı işlenir. Ses, hedefin seviyesine göre orijinalden hazırlanır. İç sessizlikte otomatik kesilmez. Uygun kısa bir kesit gerekiyorsa ayrı bir dosya olarak yükleyin.

Kalan beş oyunda mevcut seçim ve sentez akışları sürer. Toplu üretim aracı packs.ts pilotu atlar. Önceki rapor ve kılavuzlar önceki sürümü anlatır. Bu pilotta README.md geçerlidir.

## Teknik dosyalar

- src/shared/witcherPlan.json iki araştırmadan birleştirilen hedefleri, ölçütleri ve arama terimlerini içerir. Dinlenmiş kayıt içermez.
- src/shared/witcherPilot.ts eşleştirme, süre ve kopya denetimlerini uygular.
- npm run lint türleri kontrol eder. npm run build istemciyi dist klasörüne derler. npm test tüm testleri çalıştırır ve FFmpeg gerektirir.
