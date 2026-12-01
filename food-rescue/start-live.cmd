@echo off
rem Live mode on this PC: empty database, real clock, no demo accounts. Data is kept in the data folder.
cd /d "%~dp0"
if "%AHAAR_ADMIN_EMAIL%"=="" set /p AHAAR_ADMIN_EMAIL=Admin email: 
if "%AHAAR_ADMIN_PASSWORD%"=="" set /p AHAAR_ADMIN_PASSWORD=Admin password (12 or more characters): 
set AHAAR_MODE=live
node server\index.js
pause
