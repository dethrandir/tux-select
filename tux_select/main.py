import subprocess
import os
from google import genai
from google.genai import types
from system_prompts import *
from dialogs import *
from utils import *
from constants import *
from screen_capture import *

def generate_response(p : str) -> tuple[str | None, str | None]:
    """Generates a response from the Gemini API.

    Returns:
        A tuple containing the response text and an error message.
        If successful, the error message will be None.
        If an error occurs, the response text will be None.
    """
    try:
        with open(f'{p}', 'rb') as f:
            image_bytes = f.read()

        client = genai.Client()
        response = client.models.generate_content(
            model='gemini-2.5-flash',
            contents=[
                types.Part.from_bytes(
                    data=image_bytes,
                    mime_type='image/png',
                ),
                get_system_prompt()
            ]
        )
        return response.text, None
        
    except FileNotFoundError:
        return None, f"Screenshot file not found: {path}"
    except Exception as e:
        return None, f"An unknown error occurred: {e}"
        

def main():
    if not check_dependencies():
        undetected_packages_str = ', '.join(undetected_packages)
        open_dialog("Error", f"Some required packages are not installed in your system: {undetected_packages_str} . Please install them and try again.")
        return
    
    if not find_google_api_key():
        open_dialog("Error", "Google API key not found.")
        return

    if not take_screenshot():
        open_dialog("Error", "Failed to take a screenshot.")
        return
    
    response, error = generate_response(path)
    if error:
        open_dialog("Error", f"Failed to generate a response: {error}")
        return
    
    if response is None:
        open_dialog("Error", "Failed to generate a response for an unknown reason.")
        return
    
    open_dialog("Tux Select -- Response", response)

    try:
        os.remove(path)
    except Exception as e:
        print(f"Error: Failed to remove the screenshot file: {e}")

if __name__ == '__main__':
    main()