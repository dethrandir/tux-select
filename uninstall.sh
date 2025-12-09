#!/bin/bash

APP_NAME="tux-select"
INSTALL_DIR="$HOME/.local/share/$APP_NAME"
BIN_FILE="$HOME/.local/bin/$APP_NAME"
DESKTOP_ENTRY="$HOME/.local/share/applications/$APP_NAME.desktop"
API_KEY_FILE="$HOME/.gemini_api_key"

echo "🗑️  Tux Select Uninstaller"
echo "--------------------------------"

# 1. Remove main files
if [ -d "$INSTALL_DIR" ]; then
    echo "📂 Removing application files..."
    rm -rf "$INSTALL_DIR"
else
    echo "⚠️  Application folder not found."
fi

# 2. Remove global command
if [ -f "$BIN_FILE" ]; then
    echo "🔗 Removing global command ($APP_NAME)..."
    rm "$BIN_FILE"
fi

# 3. Remove desktop entry
if [ -f "$DESKTOP_ENTRY" ]; then
    echo "🖥️  Removing desktop shortcut..."
    rm "$DESKTOP_ENTRY"
fi

echo "✅ Application successfully uninstalled."

# 4. Ask about API Key
if [ -f "$API_KEY_FILE" ]; then
    echo
    read -p "❓ Do you also want to delete your saved Gemini API key? (y/n): " reply
    if [[ "$reply" =~ ^[Yy]$ ]]; then
        rm "$API_KEY_FILE"
        echo "🔑 API key deleted."
    else
        echo "🛡️  API key kept on system."
    fi
fi

echo
echo "Goodbye! 👋"