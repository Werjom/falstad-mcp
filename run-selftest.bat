@echo off
cd /d "%~dp0"
call npm run selftest > selftest-output.txt 2>&1
echo done >> selftest-output.txt
echo Gotovo. Rezultat v selftest-output.txt
pause
