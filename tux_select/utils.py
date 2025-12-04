import locale
import os
import shutil

def get_system_language_code() -> str:
    try:
        lang_code = locale.getlocale()[0]
        
        if not lang_code:
            lang_code = os.getenv('LANG')

        if lang_code:
            return lang_code.split('_')[0].lower()
            
    except Exception:
        pass

    return 'en'

def check_dependencies() -> bool:

    try:
        for package in packages:
            if shutil.which(package) is None:
                undetected_packages.append(package)

        if len(undetected_packages) > 0:
            return False
        else:
            return True
    except:
        return False
    
packages = ['kdialog', 'spectacle']
undetected_packages = []
    
def find_google_api_key() -> bool:
    try:
        if "GOOGLE_API_KEY" not in os.environ:
            key_path = os.path.expanduser("~/.gemini_api_key")
            if os.path.exists(key_path):
                with open(key_path, "r") as f:
                    os.environ["GOOGLE_API_KEY"] = f.read().strip()
            else:
                return False
        return True
    except Exception as e:
        print(e)
        return False
