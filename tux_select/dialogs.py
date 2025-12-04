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