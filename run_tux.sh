#!/bin/bash

#set -x
#exec >/tmp/tux_debug 2>&1

cd /home/efe/Documents/projects/tux-select

./.venv/bin/python tux_select/main.py "$@"
echo "ARGS: $@" >> /tmp/tux_debug.txt
