#!/bin/bash

# Exit on error
set -e

APP_NAME="tux-select"
INSTALL_DIR="$HOME/.local/share/$APP_NAME"
BIN_DIR="$HOME/.local/bin"
DESKTOP_ENTRY_DIR="$HOME/.local/share/applications"

echo "🐧 Welcome to the Tux Select Installer!"

# 1. Clean up old installation
if [ -d "$INSTALL_DIR" ]; then
    echo "♻️  Removing previous installation..."
    rm -rf "$INSTALL_DIR"
fi

# 2. Copy files
echo "📂 Copying files to $INSTALL_DIR..."
mkdir -p "$INSTALL_DIR"
# Copy only necessary files
cp -r tux_select requirements.txt run_tux.sh "$INSTALL_DIR/"

# 3. Create Virtual Environment
echo "🐍 Creating Python virtual environment..."
python3 -m venv "$INSTALL_DIR/.venv"

# 4. Install Dependencies
echo "⬇️  Installing dependencies..."
"$INSTALL_DIR/.venv/bin/pip" install -r "$INSTALL_DIR/requirements.txt" --quiet

# 5. API Key Check
API_KEY_FILE="$HOME/.gemini_api_key"
if [ ! -f "$API_KEY_FILE" ]; then
    echo
    read -p "🔑 Please enter your Google Gemini API Key: " user_key
    echo "$user_key" > "$API_KEY_FILE"
    chmod 600 "$API_KEY_FILE"
    echo "✅ API Key saved."
else
    echo "✅ API Key found, skipping setup."
fi

# 6. Create Global Command (~/.local/bin)
echo "🔗 Creating global executable..."
mkdir -p "$BIN_DIR"

# Write the wrapper script
cat > "$BIN_DIR/$APP_NAME" <<EOF
#!/bin/bash
# Tux Select Launcher
cd "$INSTALL_DIR"
./run_tux.sh "\$@"
EOF

chmod +x "$BIN_DIR/$APP_NAME"

# 6.5 Setup PATH for Shell (Bash/Zsh)
CURRENT_SHELL=$(basename "$SHELL")
SHELL_RC=""

if [ "$CURRENT_SHELL" = "zsh" ]; then
    SHELL_RC="$HOME/.zshrc"
elif [ "$CURRENT_SHELL" = "bash" ]; then
    SHELL_RC="$HOME/.bashrc"
fi

# Check if ~/.local/bin is in PATH
if [[ ":$PATH:" != *":$HOME/.local/bin:"* ]]; then
    echo "⚙️  ~/.local/bin is not in PATH. Adding it..."

    if [ -n "$SHELL_RC" ] && [ -f "$SHELL_RC" ]; then
        # Avoid duplicate entries
        if ! grep -q 'export PATH="$HOME/.local/bin:$PATH"' "$SHELL_RC"; then
            echo >> "$SHELL_RC"
            echo '# Added by Tux Select' >> "$SHELL_RC"
            echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$SHELL_RC"
            echo "✅ Added to $SHELL_RC"
        fi
    fi

    # Special fix for Zsh users (KDE/Global Shortcuts)
    if [ "$CURRENT_SHELL" = "zsh" ]; then
        ZPROFILE="$HOME/.zprofile"
        if [ ! -f "$ZPROFILE" ]; then touch "$ZPROFILE"; fi

        if ! grep -q 'export PATH="$HOME/.local/bin:$PATH"' "$ZPROFILE"; then
            echo >> "$ZPROFILE"
            echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$ZPROFILE"
            echo "✅ Added to .zprofile (fixes global shortcuts)"
        fi
    fi
else
    echo "✅ PATH is already correctly set."
fi

# 7. Create .desktop file (For Application Menus)
echo "🖥️  Creating desktop entry..."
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
echo "🎉 Installation Completed Successfully!"
echo "==================================================="
echo "You can now verify the installation by running:"
echo "  $APP_NAME --mode prompt"
echo
echo "To set up a global shortcut, map your key to:"
echo "  $APP_NAME --mode image"
echo "==================================================="
