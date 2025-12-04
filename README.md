# Tux Select

A lightweight AI tool for Linux that analyzes and explains any screen content—from code snippets and terminal errors to images and text.
It allows you to quickly take a screenshot, optionally add a prompt, and
get an AI-generated response using Google Gemini.

Developed by **Bekir Efe Öztürk**\
GitHub: **@dethrandir23**\
Email: **efeoztrk23@proton.me**

------------------------------------------------------------------------

## ✨ Features

-   🔍 **Image Mode:** Automatically captures your screen and sends it
    to the AI.\
-   💬 **Prompt Mode:** Text-only mode --- type your question and get an
    answer.\
-   🖼️💬 **Image + Prompt Mode:** Combine screenshot + text prompt for
    better context.\
-   🧼 Automatically cleans up temporary screenshot files.\
-   ⚡ Works with fast and simple global shortcuts.\
-   🛠️ KDE-friendly (uses `spectacle` and `kdialog` when available).

------------------------------------------------------------------------

## 📦 Requirements

The following must be installed on your system:

-   `spectacle` (for screenshots)
-   `kdialog` or `zenity` (for dialogs)
-   Python 3.10+
-   A Google Gemini API key

Install Python dependencies:

``` bash
python3 -m venv venv
source venv/bin/activate

pip install -r requirements.txt
```

------------------------------------------------------------------------

## 🔑 API Key Setup

Tux Select looks for your Gemini API key in:

    ~/.gemini_api_key

Create the file:

``` bash
echo "YOUR_API_KEY_HERE" > ~/.gemini_api_key
```

------------------------------------------------------------------------

## 🚀 Usage

The main runner script:

``` bash
chmod +x run_tux.sh
./run_tux.sh --mode <image|prompt|image_and_prompt>
```

### Examples:

``` bash
./run_tux.sh --mode image
./run_tux.sh --mode prompt
./run_tux.sh --mode image_and_prompt
```

------------------------------------------------------------------------

## ⌨️ Recommended Global Shortcuts

These combinations avoid most KDE conflicts:

-   **Alt + Shift + A** → Image Mode\
-   **Alt + Shift + S** → Prompt Mode\
-   **Alt + Shift + D** → Image + Prompt Mode

Assign them via:

    System Settings → Shortcuts → Custom Shortcuts

Target command:

    /path/to/run_tux.sh --mode image

(and same for other modes)

------------------------------------------------------------------------

## 📁 Project Structure

    tux-select/
    ├── run_tux.sh
    ├── requirements.txt
    └── tux_select/
        ├── main.py
        ├── dialogs.py
        ├── utils.py
        ├── constants.py
        ├── screen_capture.py
        ├── system_prompts.py

------------------------------------------------------------------------

## 🧩 How It Works

1.  Takes screenshot (unless in prompt mode).\
2.  Loads the system prompt depending on mode.\
3.  Sends image + text to Google Gemini.\
4.  Displays the AI response via `kdialog` / `zenity`.\
5.  Removes screenshot file.

------------------------------------------------------------------------

## 📄 License

This project is licensed under the GPL License. See the [LICENSE](LICENSE) file for details.

------------------------------------------------------------------------

## 👤 Author

**Bekir Efe Öztürk**\
GitHub: [@dethrandir23](https://github.com/dethrandir23)\
Email: **efeoztrk23@proton.me**
