#main.py
import argparse
import os
from google import genai
from google.genai import types
from system_prompts import *
from dialogs import *
from utils import *
from constants import *
from screen_capture import *
from enum import Enum
import sys

class Mode(Enum):
    IMAGE = 1
    PROMPT = 2
    IMAGE_AND_PROMPT = 3

mode_map = {
    "image": Mode.IMAGE,
    "prompt": Mode.PROMPT,
    "image_and_prompt": Mode.IMAGE_AND_PROMPT
}

def get_system_prompt(mode: Mode, lang: str | None = None) -> str:
    if lang is None:
        lang = get_system_language_code()
    if mode == Mode.IMAGE:
        return system_prompts["image"].get(lang, system_prompts["image"]["en"])

    elif mode == Mode.PROMPT:
        return system_prompts["prompt"].get(lang, system_prompts["prompt"]["en"])

    elif mode == Mode.IMAGE_AND_PROMPT:
        return system_prompts["image_and_prompt"].get(
            lang, 
            system_prompts["image_and_prompt"]["en"]
        )

    # fallback
    return system_prompts["prompt"].get(lang, system_prompts["prompt"]["en"])



def generate_response(
    mode: Mode,
    lang: str | None = None,
    image_path: str | None = None,
    user_prompt: str | None = None
) -> tuple[str | None, str | None]:

    try:
        contents = []

        if mode in (Mode.IMAGE, Mode.IMAGE_AND_PROMPT):
            if not image_path or not os.path.exists(image_path):
                return None, "Image mode requires a valid screenshot path."

            with open(image_path, 'rb') as f:
                image_bytes = f.read()

            contents.append(
                types.Part.from_bytes(
                    data=image_bytes,
                    mime_type='image/png',
                )
            )

        system_prompt_text = get_system_prompt(mode, lang)
        contents.append(system_prompt_text)

        if mode == Mode.IMAGE_AND_PROMPT and user_prompt:
            contents.append(f"USER_REQUEST:\n{user_prompt}")

        if mode == Mode.PROMPT:
            if not user_prompt:
                return None, "Prompt mode requires a user prompt."
            contents.append(f"USER_REQUEST:\n{user_prompt}")
            
        # 5) API çağrısı
        client = genai.Client()
        response = client.models.generate_content(
            model='gemini-2.5-flash',
            contents=contents
        )

        return response.text, None

    except Exception as e:
        return None, f"Unexpected error: {e}"


def run_image_mode():
    text, err = generate_response(
        mode=Mode.IMAGE,
        image_path=path
    )
    return text, err


def run_prompt_mode():
    user_prompt = get_prompt_dialog("Prompt", "Enter your request:", "")
    text, err = generate_response(
        mode=Mode.PROMPT,
        user_prompt=user_prompt
    )
    return text, err


def run_image_and_prompt_mode():
    user_prompt = get_prompt_dialog("Prompt", "Enter your request:", "")
    text, err = generate_response(
        mode=Mode.IMAGE_AND_PROMPT,
        image_path=path,
        user_prompt=user_prompt
    )
    return text, err


def remove_screenshot_file():
    try:
        os.remove(path)
    except Exception as e:
        print(f"Error: Failed to remove the screenshot file: {e}")

def main():
    #print("ARGV:", sys.argv)

    #default mode
    mode = "image"

    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", type=str, default="image")
    args = parser.parse_args()

    mode = args.mode.lower().strip()

    mode_enum = mode_map.get(mode, None)
    if mode_enum is None:
        open_dialog("Error", f"Unknown mode: {mode}")
        return

    if not check_dependencies():
        undetected_packages_str = ', '.join(undetected_packages)
        open_dialog("Error", f"Some required packages are not installed in your system: {undetected_packages_str} . Please install them and try again.")
        return
    
    if not find_google_api_key():
        open_dialog("Error", "Google API key not found.")
        return

    if mode_enum != Mode.PROMPT:
        if not take_screenshot():
            open_dialog("Error", "Failed to take a screenshot.")
            return
    
    response = None
    error = None
    
    if mode_enum == Mode.IMAGE:
        response, error = run_image_mode()

    elif mode_enum == Mode.PROMPT:
        response, error = run_prompt_mode()

    elif mode_enum == Mode.IMAGE_AND_PROMPT:
        response, error = run_image_and_prompt_mode()
    else:
        open_dialog("Error", f"Unknown run mode specified: {mode}. Please use 'image', 'prompt', or 'image_and_prompt'.")
        return

    if error:
        open_dialog("Error", f"Failed to generate a response: {error}")
        return
    
    if response is None:
        open_dialog("Error", "Failed to generate a response for an unknown reason.")
        return
    
    open_dialog("Tux Select -- Response", response)


    # Remove the screenshot file
    if mode != "prompt":
        remove_screenshot_file()

if __name__ == '__main__':
    main()