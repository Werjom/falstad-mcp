@echo off
rem Opens the local Falstad simulator in the default browser. Close the minimized "Falstad" window to stop it.
cd /d "%~dp0"
start "Falstad" /min python -m http.server 8123 --bind 127.0.0.1 --directory app
ping -n 3 127.0.0.1 >nul
start "" http://127.0.0.1:8123/circuitjs.html
