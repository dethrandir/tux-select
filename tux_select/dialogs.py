#dialogs.py
import shutil
import subprocess

def open_dialog(title: str, msg: str):

    if shutil.which('kdialog'):
        try:
            subprocess.run(
                ['kdialog', '--title', title, '--msgbox', msg],
                check=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE
            )
            return True
        except subprocess.CalledProcessError as e:
            print(f"Hata: Kdialog kullanılamadı. Hata kodu: {e.returncode}")
            return False
    if shutil.which('zenity'):
        try:
            subprocess.run(
                ['zenity', '--info', '--title', title, '--text', msg],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE
            )
            return True
        except subprocess.CalledProcessError as e:
            print(f"Hata: Zenity kullanılamadı. Hata kodu: {e.returncode}")
            return False

def get_prompt_dialog(title: str, que: str, default: str) -> str:
    if shutil.which('kdialog'):
        try:
            result = subprocess.run(
                ['kdialog', '--title', title, '--inputbox', que, default],
                check=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE
            )
            return result.stdout.decode('utf-8').strip()
        except subprocess.CalledProcessError as e:
            print(f"Error: Kdialog kullanilamadi. Error code: {e.returncode}")
            return ""
        
    if shutil.which('zenity'):
        try:
            result = subprocess.run(
                [
                    'zenity', '--entry',
                    '--title', title,
                    '--text', que,
                    '--entry-text', default
                ],
                check=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE
            )
            return result.stdout.decode().strip()
        except subprocess.CalledProcessError as e:
            print(f"Zenity hata: {e}")
            return ""

    return ""