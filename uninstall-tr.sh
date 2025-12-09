#!/bin/bash

APP_NAME="tux-select"
INSTALL_DIR="$HOME/.local/share/$APP_NAME"
BIN_FILE="$HOME/.local/bin/$APP_NAME"
DESKTOP_ENTRY="$HOME/.local/share/applications/$APP_NAME.desktop"
API_KEY_FILE="$HOME/.gemini_api_key"

echo "🗑️  Tux Select Kaldırma Aracı"
echo "--------------------------------"

if [ -d "$INSTALL_DIR" ]; then
    echo "📂 Uygulama dosyaları siliniyor..."
    rm -rf "$INSTALL_DIR"
else
    echo "⚠️  Uygulama klasörü zaten bulunamadı."
fi

if [ -f "$BIN_FILE" ]; then
    echo "🔗 Global komut ($APP_NAME) siliniyor..."
    rm "$BIN_FILE"
fi

if [ -f "$DESKTOP_ENTRY" ]; then
    echo "🖥️  Masaüstü kısayolu siliniyor..."
    rm "$DESKTOP_ENTRY"
fi

echo "✅ Uygulama başarıyla kaldırıldı."

if [ -f "$API_KEY_FILE" ]; then
    echo
    read -p "❓ Kayıtlı Gemini API anahtarın da silinsin mi? (e/h): " reply
    if [[ "$reply" =~ ^[Ee]$ ]]; then
        rm "$API_KEY_FILE"
        echo "🔑 API anahtarı silindi."
    else
        echo "🛡️  API anahtarı sistemde bırakıldı."
    fi
fi

echo
echo "Güle güle! 👋"