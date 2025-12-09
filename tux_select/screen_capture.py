#screen_capture.py
import subprocess
from constants import path

def take_screenshot() -> bool:
    try:
        subprocess.run(['spectacle', '-b', '-r', '-o', f'{path}', '--nonotify'])
        return True
    except:
        return False