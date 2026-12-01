@echo off
rem Demo mode on this PC: seeded fictional data. Open http://localhost:5173 once it says running.
cd /d "%~dp0"
node server\index.js
pause
