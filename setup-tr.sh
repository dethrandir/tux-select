#!/bin/bash

set -e

APP_NAME="tux-select"
INSTALL_DIR="$HOME/.local/share/$APP_NAME"
BIN_DIR="$HOME/.local/bin"
DESKTOP_ENTRY_DIR="$HOME/.local/share/applications"

echo "🐧 Tux Select Kurulum Sihirbazı'na Hoş Geldin!"

if [ -d "$INSTALL_DIR" ]; then
    echo "♻️  Eski kurulum tespit edildi, temizleniyor..."
    rm -rf "$INSTALL_DIR"
fi

echo "📂 Dosyalar $INSTALL_DIR konumuna kopyalanıyor..."
mkdir -p "$INSTALL_DIR"

cp -r tux_select requirements.txt run_tux.sh "$INSTALL_DIR/"

echo "🐍 Virtual Environment oluşturuluyor..."
python3 -m venv "$INSTALL_DIR/.venv"

echo "⬇️  Kütüphaneler indiriliyor..."
"$INSTALL_DIR/.venv/bin/pip" install -r "$INSTALL_DIR/requirements.txt" --quiet

# 5. API Key Kontrolü
API_KEY_FILE="$HOME/.gemini_api_key"
if [ ! -f "$API_KEY_FILE" ]; then
    echo
    read -p "🔑 Lütfen Google Gemini API Key'ini gir: " user_key
    echo "$user_key" > "$API_KEY_FILE"
    chmod 600 "$API_KEY_FILE"
    echo "✅ API Key kaydedildi."
else
    echo "✅ API Key zaten mevcut, pas geçiliyor."
fi

echo "🔗 Global komut oluşturuluyor..."
mkdir -p "$BIN_DIR"

cat > "$BIN_DIR/$APP_NAME" <<EOF
#!/bin/bash
# Tux Select Launcher
cd "$INSTALL_DIR"
./run_tux.sh "\$@"
EOF

chmod +x "$BIN_DIR/$APP_NAME"

# 6.5 Shell PATH Ayarı (Bash/Zsh)
CURRENT_SHELL=$(basename "$SHELL")
SHELL_RC=""

if [ "$CURRENT_SHELL" = "zsh" ]; then
    SHELL_RC="$HOME/.zshrc"
elif [ "$CURRENT_SHELL" = "bash" ]; then
    SHELL_RC="$HOME/.bashrc"
fi

# ~/.local/bin PATH içinde mi kontrol et
if [[ ":$PATH:" != *":$HOME/.local/bin:"* ]]; then
    echo "⚙️  ~/.local/bin PATH içinde bulunamadı. Ekleniyor..."

    if [ -n "$SHELL_RC" ] && [ -f "$SHELL_RC" ]; then
        # Aynı satırı tekrar eklememek için kontrol
        if ! grep -q 'export PATH="$HOME/.local/bin:$PATH"' "$SHELL_RC"; then
            echo >> "$SHELL_RC"
            echo '# Tux Select tarafindan eklendi' >> "$SHELL_RC"
            echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$SHELL_RC"
            echo "✅ $SHELL_RC dosyasına eklendi."
        fi
    fi

    # Zsh kullanıcıları için özel düzeltme (KDE/Kısayollar için)
    if [ "$CURRENT_SHELL" = "zsh" ]; then
        ZPROFILE="$HOME/.zprofile"
        if [ ! -f "$ZPROFILE" ]; then touch "$ZPROFILE"; fi

        if ! grep -q 'export PATH="$HOME/.local/bin:$PATH"' "$ZPROFILE"; then
            echo >> "$ZPROFILE"
            echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$ZPROFILE"
            echo "✅ .zprofile dosyasına eklendi (kısayol sorunlarını çözer)."
        fi
    fi
else
    echo "✅ PATH ayarı zaten düzgün."
fi

echo "🖥️  Masaüstü kısayolu oluşturuluyor..."
mkdir -p "$DESKTOP_ENTRY_DIR"

cat > "$DESKTOP_ENTRY_DIR/$APP_NAME.desktop" <<EOF
[Desktop Entry]
Name=Tux Select
Comment=AI Screen Assistant
Exec=$BIN_DIR/$APP_NAME --mode image
Icon=spectacle
Type=Application
Categories=Utility;
Terminal=false
EOF

echo
echo "🎉 Kurulum Başarıyla Tamamlandı!"
echo "==================================================="
echo "Artık şu komutu herhangi bir terminalde deneyebilirsin:"
echo "  $APP_NAME --mode prompt"
echo
echo "Kısayol atarken komut kısmına sadece şunu yazman yeterli:"
echo "  $APP_NAME --mode image"
echo "==================================================="
