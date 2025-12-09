# Tux Select

Linux için geliştirilmiş; kod parçacıklarından terminal hatalarına, resimlerden metinlere kadar ekrandaki her şeyi analiz edip açıklayan hafif bir yapay zeka aracıdır.
Ekran görüntüsü almanızı, isteğe bağlı bir soru (prompt) eklemenizi ve Google Gemini kullanarak saniyeler içinde yanıt almanızı sağlar.

Geliştirici: **Bekir Efe Öztürk** GitHub: **@dethrandir23** E-posta: **efeoztrk23@proton.me**

---

## ✨ Özellikler

-   🔍 **Görüntü Modu:** Ekranınızı otomatik olarak yakalar ve yapay zekaya gönderir.
-   💬 **Prompt Modu:** Sadece metin modu — sorunuzu yazın ve cevap alın.
-   🖼️💬 **Görüntü + Prompt Modu:** Ekran görüntüsü ile metin sorusunu birleştirerek daha bağlamlı cevaplar verir.
-   🧼 **Otomatik Temizlik:** Geçici ekran görüntüsü dosyalarını iş bittikten sonra temizler.
-   ⚡ **Hızlı ve Global:** Global sistem kısayolları ile çalışır ve terminalde her yerden çağrılabilir.
-   🛠️ **Yerel Entegrasyon:** KDE dostudur (`spectacle` ve `kdialog` kullanır, `zenity` desteği de vardır).
-   📦 **Kolay Kurulum:** Otomatik kurulum ve kaldırma scriptleri ile gelir.

---

## 📦 Gereksinimler

Sisteminizde aşağıdakilerin kurulu olması gerekir:

-   `spectacle` (Ekran görüntüsü için)
-   `kdialog` veya `zenity` (Diyalog pencereleri için)
-   Python 3.10+
-   Google Gemini API Anahtarı

---

## 🛠️ Kurulum

Tux Select; sanal ortamı (venv), bağımlılıkları ve yol (path) entegrasyonunu halleden otomatik scriptlerle gelir.

1.  **Depoyu klonlayın (veya indirin):**
    ```bash
    git clone [https://github.com/dethrandir23/tux-select.git](https://github.com/dethrandir23/tux-select.git)
    cd tux-select
    ```

2.  **Kurulum scriptini çalıştırın:**

    * **🇹🇷 Türkçe Kurulum:**
        ```bash
        chmod +x setup-tr.sh
        ./setup-tr.sh
        ```

    * **🇺🇸 İngilizce Kurulum:**
        ```bash
        chmod +x setup.sh
        ./setup.sh
        ```

Bu script şunları yapar:
* Uygulamayı `~/.local/share/tux-select` dizinine kurar.
* Özel bir Python sanal ortamı (venv) oluşturur.
* Gerekli Python kütüphanelerini yükler.
* Gemini API Anahtarınızı sorar ve kaydeder (eğer yoksa).
* `~/.local/bin` içinde global bir `tux-select` komutu oluşturur.
* Uygulama Menüsünde görünmesi için Masaüstü Kısayolu oluşturur.

---

## 🔑 API Anahtarı Kurulumu

Kurulum scripti anahtarınızı otomatik olarak soracaktır. Ancak daha sonra manuel olarak değiştirmek isterseniz:

Şu dosyayı düzenleyin:
`~/.gemini_api_key`

```bash
echo "YENI_API_ANAHTARINIZ" > ~/.gemini_api_key
````

-----

## 🚀 Kullanım

Kurulum scripti uygulamayı PATH'inize eklediği için, **herhangi bir terminal penceresinden** sadece şunu yazarak çalıştırabilirsiniz:

```bash
tux-select --mode <image|prompt|image_and_prompt>
```

### Örnekler:

```bash
tux-select --mode image
tux-select --mode prompt
tux-select --mode image_and_prompt
```

-----

## ⌨️ Önerilen Global Kısayollar

Aracı anında kullanmak için Masaüstü Ortamınızda (Örn: KDE Sistem Ayarları → Kısayollar → Özel Kısayollar) şu kısayolları ayarlayın.

**Hedef Komut:**
Tam dosya yolu yazmanıza gerek yok. Sadece global komutu kullanın:

  * **Görüntü Modu:** `tux-select --mode image`
  * **Prompt Modu:** `tux-select --mode prompt`
  * **Görüntü + Prompt:** `tux-select --mode image_and_prompt`

**Önerilen Tuş Kombinasyonları:**

  - **Alt + Shift + A** → Görüntü Modu
  - **Alt + Shift + S** → Prompt Modu
  - **Alt + Shift + D** → Görüntü + Prompt Modu

-----

## 🗑️ Kaldırma (Uninstall)

Uygulamayı, sanal ortamı ve kısayolları sisteminizden tamamen kaldırmak için kaynak klasördeki kaldırma scriptini çalıştırmanız yeterlidir:

  * **🇹🇷 Türkçe:** `./uninstall-tr.sh`
  * **🇺🇸 İngilizce:** `./uninstall.sh`

-----

## 📁 Proje Yapısı

```
tux-select/
├── setup.sh           # İngilizce Kurulum Scripti
├── setup-tr.sh        # Türkçe Kurulum Scripti
├── uninstall.sh       # İngilizce Kaldırma Scripti
├── uninstall-tr.sh    # Türkçe Kaldırma Scripti
├── run_tux.sh         # Dahili başlatıcı
├── requirements.txt
└── tux_select/        # Kaynak Kodlar
    ├── main.py
    ├── dialogs.py
    ├── utils.py
    ├── constants.py
    ├── screen_capture.py
    └── system_prompts.py
```

-----

## 📄 Lisans

Bu proje GPL Lisansı altında lisanslanmıştır. Detaylar için [LICENSE](https://www.google.com/search?q=LICENSE) dosyasına bakınız.

-----

## 👤 Yazar

**Bekir Efe Öztürk** GitHub: [@dethrandir23](https://github.com/dethrandir23)  
E-posta: **efeoztrk23@proton.me**