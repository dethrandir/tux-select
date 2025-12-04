#!/bin/bash

# Debug mode (uncomment if needed)
# set -x

# Step 1: Resolve the actual directory of the script
# $0 is the script name. realpath finds the full path, dirname gives the folder.
PROJECT_DIR="$(dirname "$(realpath "$0")")"

# Step 2: Navigate to the project directory
cd "$PROJECT_DIR" || exit 1

# Debug: Log current directory and arguments (optional)
# echo "Working Directory: $(pwd)" >> /tmp/tux_debug.txt
# echo "ARGS: $@" >> /tmp/tux_debug.txt

# Step 3: Check if the virtual environment exists
if [ ! -f ".venv/bin/python" ]; then
    # Try to show a GUI error if kdialog is available, otherwise echo to terminal
    kdialog --error "Virtual environment (.venv) not found!\nPlease install dependencies first." --title "Tux Select Error" 2>/dev/null || \
    echo "Error: .venv/bin/python not found. Please install dependencies."
    exit 1
fi

# Step 4: Run the application
./.venv/bin/python tux_select/main.py "$@"