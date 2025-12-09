# Tux Select

A lightweight AI tool for Linux that analyzes and explains any screen content—from code snippets and terminal errors to images and text.
It allows you to quickly take a screenshot, optionally add a prompt, and get an AI-generated response using Google Gemini.

Developed by **Bekir Efe Öztürk** GitHub: **@dethrandir23** Email: **efeoztrk23@proton.me**

---

## ✨ Features

-   🔍 **Image Mode:** Automatically captures your screen and sends it to the AI.
-   💬 **Prompt Mode:** Text-only mode — type your question and get an answer.
-   🖼️💬 **Image + Prompt Mode:** Combine screenshot + text prompt for better context.
-   🧼 **Auto-Cleanup:** Automatically cleans up temporary screenshot files.
-   ⚡ **Fast & Global:** Works with global system shortcuts and runs from anywhere.
-   🛠️ **Native Integration:** KDE-friendly (uses `spectacle` and `kdialog` when available, supports `zenity` as fallback).
-   📦 **Easy Setup:** Comes with automated install and uninstall scripts.

---

## 📦 Requirements

The following must be installed on your system:

-   `spectacle` (for screenshots)
-   `kdialog` or `zenity` (for dialogs)
-   Python 3.10+
-   A Google Gemini API key

---

## 🛠️ Installation

Tux Select comes with automated scripts to handle virtual environments, dependencies, and path integration.

1.  **Clone the repository (or download source):**
    ```bash
    git clone [https://github.com/dethrandir23/tux-select.git](https://github.com/dethrandir23/tux-select.git)
    cd tux-select
    ```

2.  **Run the setup script:**

    * **🇺🇸 English:**
        ```bash
        chmod +x setup.sh
        ./setup.sh
        ```

    * **🇹🇷 Türkçe:**
        ```bash
        chmod +x setup-tr.sh
        ./setup-tr.sh
        ```

The script will:
* Install the application to `~/.local/share/tux-select`.
* Create a dedicated Python virtual environment.
* Install required Python libraries.
* Ask for your Gemini API Key (if not already set).
* Create a global command `tux-select` in `~/.local/bin`.
* Create a Desktop Entry (so it appears in your App Launcher).

---

## 🔑 API Key Setup

The installation script will ask for your key automatically. However, if you need to update it manually later:

Edit the file:
`~/.gemini_api_key`

```bash
echo "YOUR_NEW_API_KEY_HERE" > ~/.gemini_api_key
````

-----

## 🚀 Usage

Since the installer adds the application to your PATH, you can run it from **any terminal window** simply by typing:

```bash
tux-select --mode <image|prompt|image_and_prompt>
```

### Examples:

```bash
tux-select --mode image
tux-select --mode prompt
tux-select --mode image_and_prompt
```

-----

## ⌨️ Recommended Global Shortcuts

Set these up in your desktop environment (e.g., KDE System Settings → Shortcuts → Custom Shortcuts) to use the tool instantly.

**Target Command:**
You no longer need full paths. Just use the global command:

  * **Image Mode:** `tux-select --mode image`
  * **Prompt Mode:** `tux-select --mode prompt`
  * **Image + Prompt:** `tux-select --mode image_and_prompt`

**Suggested Keys:**

  - **Alt + Shift + A** → Image Mode
  - **Alt + Shift + S** → Prompt Mode
  - **Alt + Shift + D** → Image + Prompt Mode

-----

## 🗑️ Uninstallation

To remove the application, virtual environment, and shortcuts, simply run the uninstall script from the source folder:

  * **🇺🇸 English:** `./uninstall.sh`
  * **🇹🇷 Türkçe:** `./uninstall-tr.sh`

-----

## 📁 Project Structure

```
tux-select/
├── setup.sh           # English Installer
├── setup-tr.sh        # Turkish Installer
├── uninstall.sh       # English Uninstaller
├── uninstall-tr.sh    # Turkish Uninstaller
├── run_tux.sh         # Internal wrapper
├── requirements.txt
└── tux_select/        # Source Code
    ├── main.py
    ├── dialogs.py
    ├── utils.py
    ├── constants.py
    ├── screen_capture.py
    └── system_prompts.py
```

-----

## 📄 License

This project is licensed under the GPL License. See the [LICENSE](https://www.google.com/search?q=LICENSE) file for details.

-----

## 👤 Author

**Bekir Efe Öztürk** GitHub: [@dethrandir23](https://github.com/dethrandir23)  
Email: **efeoztrk23@proton.me**
