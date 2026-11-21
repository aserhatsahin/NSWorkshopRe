# Eski sistemden veri aktarımı

Eski PHP/MySQL programındaki (depo: `aserhatsahin/NSWorkshop`, atölye
bilgisayarında WAMP üzerinde çalışıyor) öğrenciler, gruplar, ürünler,
fotoğraflar ve açık borçlar bir kez bu sisteme taşınır.

## Neler taşınır, neler taşınamaz

| Eski sistem | Yeni sistem |
|---|---|
| Öğrenci (ad, veli, telefon, kayıt tarihi, aylık ücret) | `StudentProfile` (`guardianName`, `phone`, `customPrice`, `createdAt`). Giriş kimliği ve şifre verilmez. |
| Aktif / pasif | Aktif → `ACTIVE`, pasif → `LEFT` (kontrol listesinde değiştirilebilir) |
| `Pazar – Grup 1` gibi gruplar | Yalnızca kullanılanlar; saatler geçici: Grup 1 = 10:00–12:00, Grup 2 = 13:00–15:00, Grup 3 = 16:00–18:00. İçinde aktif öğrenci kalmayan grup pasif açılır. |
| Ürün kataloğu | `Product` (ad + tür, ör. `30/40 (tuval)`). Fiyatı 0 olan ürün atlanır. |
| Öğrenci fotoğrafı | `StudentPhoto` (320 px kare JPEG) |
| Ödenmemiş kurs ücreti ve ürün | Her biri ayrı bir `MANUAL_CHARGE` (kurs → `COURSE`, ürün → `MATERIAL`), eski tarihiyle |
| **Ödeme geçmişi** | **Taşınamaz.** Eski sistem ödeme alınca kalemin tutarını düşürüp "ödendi" yapıyordu; ne zaman ne kadar ödendiği hiçbir yerde yok. |
| Ders yoklaması, dönem | Eski sistemde yoktu. Aktif öğrencilere ilk dönem elle açılır. |

Her öğrenci için bir `STUDENT_IMPORTED` audit kaydı yazılır (eski ID, eski
borç, aktarılan borç, kontrol listesindeki karar). Geçmiş sayfasında
"Öğrenci eski sistemden aktarıldı" olarak görünür.

## Neden kontrol listesi

Eski sistem, bırakan öğrenci "Pasif" yapılmadıysa her ay ücret yazmaya devam
ediyordu ve bazı ödemeler sisteme girilmemiş görünüyor (2026-11-21 itibarıyla
toplam açık borç 3.274.132 TL; 11 aktif öğrencide 14 ay, birinde 492.281 TL'lik
hatalı bir kalem var). Bu yüzden borçlar aktarılmadan önce atölye sahibi
Excel'de kontrol eder.

## Adımlar

### 1. Kontrol listesi (atölye bilgisayarı, eski depo)

```
C:\wamp64\bin\php\php8.3.14\php.exe migration\export.php migration\out\<tarih>\legacy-export.json
python migration\make_review.py migration\out\<tarih>\legacy-export.json migration\out\<tarih>\borc-kontrol.xlsx
```

`borc-kontrol.xlsx` atölye sahibine verilir. Sarı sütunları doldurur: yeni
durum, ayrıldığı ay, doğru kurs/ürün borcu, not. İlk sayfada nasıl
doldurulacağı ve örnek var. Geçerli liste 2026-12-04 tarihli olandır;
21 Kasım'da alınan paket yalnızca yedektir.

### 2. Bu depodaki değişikliğin yayına çıkması

Veli alanı (`guardianName`) migration'ı ile aktarım betiği aynı PR'dadır.
PR birleşince Vercel migration'ı canlıya uygular. **Aktarım bundan önce
çalıştırılmaz**: betik `guardianName` alanına yazar.

### 3. Geçiş günü: son veri ve kararlar (atölye bilgisayarı)

Bu andan sonra eski programa veri girilmez. Program silinmez; yeni sistem
doğrulanana kadar yedek olarak açık kalır.

```
C:\wamp64\bin\php\php8.3.14\php.exe migration\export.php migration\out\<gecis-tarihi>\legacy-export.json
python migration\read_review.py <doldurulmus-borc-kontrol.xlsx> migration\out\<gecis-tarihi>\review-decisions.json
```

Okunamayan bir hücre varsa hangi satır olduğunu söyler. Bu iki dosya
çocukların adını, velisini, telefonunu ve fotoğrafını içerir: GitHub
depoları herkese açık olduğu için hiçbir depoya konmaz.

Kontrol listesi doldurulduktan sonra eski programda borcu değişen bir öğrenci
için elle "doğru borç" yazılmışsa, betik aktarımı durdurur ve o öğrencilerin
yeniden kontrol edilmesini ister. Durum ve ayrıldığı ay kararları bundan
etkilenmez.

### 4. Yedek

Neon panelinde canlı veritabanından bir branch (yedek) açılır. Aktarımda
bir şey ters giderse oradan geri dönülür.

### 5. Aktarım (bu depo, güncel `main`)

Atölye bilgisayarındaki kopyadan (`C:\Users\asilo\source\NSWorkshopRe`)
çalıştırılır; böylece kişisel veri dosyaları bilgisayarlar arasında
taşınmaz. Herhangi bir bilgisayarda da çalışır.

`.env` içinde `DATABASE_URL` ve `DIRECT_URL` canlı (Neon) adresleri olmalı;
bu adresleri kullanıcı kendisi yapıştırır. Betik önce `DIRECT_URL`'i kullanır.

```bash
# Deneme: hiçbir şey yazmaz; ne yapılacağını ve neyin silineceğini gösterir
npm run import:legacy -- --veri legacy-export.json --kararlar review-decisions.json --sifirla

# Çıktıdaki "Veritabanı:" satırı canlı adres mi, sayılar ve toplam borç
# Excel'deki "Aktarılacak toplam borç" ile aynı mı, silinecekler yalnızca
# deneme kayıtları mı? Hepsi doğruysa:
npm run import:legacy -- --veri legacy-export.json --kararlar review-decisions.json --sifirla --uygula
```

- `--sifirla`: canlıdaki deneme öğrencilerini (ve onlara bağlı dönem, ödeme,
  satış, finans kayıtlarını), grupları ve ürünleri siler. Atölye sahibi ve
  personel hesapları, ayarlar ve onların işlem geçmişi kalır. Finans
  defterinin "silinmez" kuralının tek istisnasıdır; gerçek veri girilmeden
  önce bir kez çalışır.
- Her şey tek transaction'dadır: yazım sonunda tutarlar yeniden okunup
  planla karşılaştırılır, tutmazsa hiçbir şey kalmaz.
- Aynı veritabanına ikinci kez aktarım yapılamaz.
- `--kontrolsuz`: kontrol listesi olmadan aktarır; yalnızca yerel deneme için.

### 6. Aktarımdan sonra

1. **Gruplar** sayfasında grupların gerçek saatleri düzeltilir.
2. Aktif öğrencilere ilk dönem elle açılır. Excel'deki **"Ücreti yazılmış
   son gün"** sütunu, eski sistemin o öğrenciye hangi güne kadar ücret
   yazdığını gösterir; ilk dönem bu tarihten sonra başlatılmazsa aynı haftalar
   iki kez ücretlendirilir.
3. Taşınan her borç kalemi tek tek görünür ve gerekirse "Ters kayıt" ile
   düzeltilebilir.
4. Öğrencilerin giriş hesabı yoktur; panele girecek olana Bilgiler
   sekmesinden kullanıcı adı ve şifre verilir.

## Kod

- `scripts/legacy-import/plan.ts` — eski veriden aktarım planını hesaplar
  (saf fonksiyon, `plan.test.ts` ile test edilir)
- `scripts/legacy-import/reset.ts` — deneme verisini temizler
- `scripts/import-legacy.ts` — komut satırı: dosyaları okur, planı gösterir, yazar
- Eski deponun `migration/` klasöründe (atölye bilgisayarı; 21 Kasım
  paketinde de var): `export.php`, `make_review.py`, `read_review.py`
