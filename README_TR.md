# Tux Select

**OpenCode** ile güçlendirilmiş hafif bir Linux masaüstü yapay zeka katmanı — ekranınızın herhangi bir bölgesini seçin veya doğrudan yazmaya başlayın; kodları, terminal hatalarını, logları ve arayüzleri cam efektli yüzen bir asistanda analiz edin.

Geliştirici: **Bekir Efe Öztürk** · GitHub: [@dethrandir](https://github.com/dethrandir) · E-posta: `efeoztrk23@proton.me`

---

## ✨ Özellikler

- **Tek Kısayol Akışı (`Super+X`):** İki tuşluk tek bir global kısayol ile tüm iş akışı:
  - **Sürükleyerek seç:** Ekranı anlık dondurarak net bölge seçimi yapar, ardından tek `Tab` tuşuyla kabul edilebilen hayalet önerili hızlı bir görsel ön analiz (triage) çalıştırır.
  - **Yazarak geç:** Kısayoldan hemen sonra yazmaya başlayarak ekran seçimini atlayıp doğrudan metin sorusu sorun.
- **Canlı OpenCode Ajanı ve İzinler:** Yanıtları canlı aktarır, düşünme/araç/yetenek durumunu gösterir ve araç izinlerini kart içinden onaylamanıza veya reddetmenize olanak tanır.
- **Tek Tıkla OpenCode Devri (Handoff):** Aktif oturumu tam çalışma alanı desteğiyle **OpenCode CLI** (terminalinizde) veya **OpenCode Desktop** uygulamasına devredin.
- **İsteğe Bağlı Sesli Giriş:** OpenAI uyumlu Speech-to-Text (`whisper-1` veya yerel Whisper uç noktaları), seçim sonrası otomatik dinleme ve sistem anahtarlığı (`secret-tool` / `safeStorage`) üzerinden güvenli API anahtarı saklama.
- **Yerel Linux Sistem Tepsisi ve Wayland Desteği:** Türkçe ve İngilizce yerelleştirilmiş sistem tepsisi menüsü, kart dışı tıklama geçirgenliği (`wl_surface.set_input_region` / XShape) ve `system` / `dark` / `light` temalarla çalışır.

---

## 📦 Gereksinimler

- **Node.js** `>= 22.0.0`
- Kurulu ve yetkilendirilmiş **OpenCode**:
  ```bash
  # OpenCode kurulumunu ve oturumunu doğrulayın
  opencode --version
  opencode auth login
  ```
- **Linux Masaüstü:** Wayland (KDE Plasma 6, GNOME, Hyprland, Sway, COSMIC) veya X11.

---

## 🛠️ Kurulum

npm ile global olarak kurun (masaüstü kaydını ve oturum açılışında otomatik başlatmayı kurulumda ekler; isterseniz `tux-select autostart disable` ile kapatabilirsiniz):

```bash
npm install -g tux-select
```

Veya kaynak koddan derleyip çalıştırın:

```bash
git clone https://github.com/dethrandir/tux-select.git
cd tux-select
npm install
npm run build
npm link
```

Ortamınızı, XDG portallarını, `.desktop` kaydını ve OpenCode bağlantısını kontrol edin:

```bash
tux-select doctor
```

---

## 🚀 Kullanım ve CLI Komutları

Arka plan tepsi servisini başlatın:

```bash
tux-select start
```

Tüm CLI alt komutları:

| Komut | Açıklama |
| --- | --- |
| `tux-select` / `tux-select start` | Arka plan sistem tepsisi servisini başlatır (zaten çalışıyorsa işlem yapmaz) |
| `tux-select trigger` | Ekran seçim katmanını tetikler (gerekirse servisi otomatik başlatır) |
| `tux-select settings` | Ayarlar penceresini açar |
| `tux-select autostart enable` | Oturum açılışında otomatik başlatmayı etkinleştirir |
| `tux-select autostart disable` | Oturum açılışında otomatik başlatmayı devre dışı bırakır |
| `tux-select doctor` | Linux oturumu, XDG portalları, `.desktop` girişi ve OpenCode durumunu raporlar |

### Katman İçi Kısayollar

- **Sürükle** → bölge seçimi + görsel ön analiz ve yüzen sohbet kartı
- **Yazmaya başla** → ekran yakalamayı atla ve doğrudan metin sorusu sor
- **`Tab`** → önerilen takip sorusunu kabul et
- **`Esc`** → ses kaydını iptal et veya pencereyi kapat (aktif turu durdurur)
- **Terminal simgesi** → oturumu OpenCode CLI veya OpenCode Desktop’a devret

KDE Plasma’nın Wayland oturumunda XWayland varsa Tux Select, seçim sırasında Electron’un yerel Wayland bağlantısının kopmasını önlemek için pencerelerini XWayland üzerinden açar. Kısayol ve ekran yakalama oturumun Wayland portallarını kullanır. Yerel Wayland pencereleriyle başlatmak için `TUX_SELECT_OZONE_PLATFORM=wayland` ayarını kullanabilirsiniz. Linux’ta oturum açılışı başlatıcısı, art arda hata sayısını sınırlayarak beklenmedik kapanışlardan sonra servisi yeniden başlatır.

---

## ⌨️ Wayland Pencere Yöneticisi Kısayolları (Sway / i3 / Hyprland)

`org.freedesktop.portal.GlobalShortcuts` destekleyen ortamlarda (ör. KDE Plasma 6 ve güncel GNOME/Hyprland kurulumları) Tux Select global kısayolu otomatik kaydeder.

Pencere yöneticiniz GlobalShortcuts portalını sunmuyorsa (ör. **Sway**, **i3** veya minimal Wayland oturumları), kısayolu doğrudan yapılandırmanıza ekleyin:

```text
# Sway / i3 (~/.config/sway/config veya ~/.config/i3/config)
bindsym $mod+x exec tux-select trigger
```

```text
# Hyprland (~/.config/hypr/hyprland.conf)
bind = SUPER, X, exec, tux-select trigger
```

Oturumunuzda `GlobalShortcuts` desteğinin durumunu görmek için `tux-select doctor` komutunu çalıştırabilirsiniz.

---

## 🛡️ Ubuntu 24.04+ / AppArmor ve Sorun Giderme

`kernel.apparmor_restrict_unprivileged_userns=1` aktif olan Ubuntu 24.04+/26.04 sistemlerde `tux-select`, yerel arayüzü root yetkisi gerektirmeden çalıştırabilmek için bu kısıtlamayı otomatik algılar ve `--no-sandbox` yedeğiyle başlar.

Chromium OS userns sandbox'ını açık tutmayı tercih ederseniz `/etc/apparmor.d/tux-select` profili ekleyip `sudo apparmor_parser -r /etc/apparmor.d/tux-select` ile yükleyebilirsiniz:

```apparmor
abi <abi/4.0>,
include <tunables/global>

profile "tux-select" "/path/to/node_modules/electron/dist/electron" flags=(unconfined) {
  userns,
  include if exists <local/tux-select>
}
```

Arka plan servis logları `~/.local/state/tux-select/daemon.log` dosyasına yazılır; canlı terminal çıktısı için `tux-select start --foreground` çalıştırabilirsiniz.

---

## 📁 Proje Yapısı

```text
tux-select/
├── apps/
│   └── desktop/          # Electron ana servisi, sistem tepsisi, preload, kontrolcü ve CLI
├── packages/
│   ├── core/             # Yapılandırma deposu, OpenCode v2 köprüsü, i18n, ses ve devir (handoff)
│   ├── platform-linux/   # Ortam/portal tespiti, XDG masaüstü kaydı, IPC soketi, yakalama, shape sync
│   └── ui/               # React + Vite cam efektli katman, ayarlar ve kurulum arayüzü
├── package.json
└── vitest.config.ts
```

---

## 📄 Lisans

Bu proje **GNU General Public License v3.0** altında lisanslanmıştır. Ayrıntılar için [LICENSE](./LICENSE) dosyasına bakınız.

---

## 👤 Geliştirici

**Bekir Efe Öztürk**
GitHub: [@dethrandir](https://github.com/dethrandir) · E-posta: `efeoztrk23@proton.me`
