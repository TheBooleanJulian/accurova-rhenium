@echo off
REM Template 3 (montage). Drag a photo folder onto this file to make <folder>_montage.mp4 next to it.
REM First time on a laptop: double-click setup.bat.
REM Edit the options line below for each event, e.g.
REM   set OPTIONS=-t "Event Name 2026" -s "5 December 2026 | Singapore" -l "D:\Event\logo.png" -d 60 -m "C:\Music\track.mp3"
set OPTIONS=-t "Event Name" --credit "Photography by Accurova"
if "%~1"=="" (
  echo Drag a folder of photos onto this file.
  pause
  exit /b 1
)
set "PY=python"
if exist "%USERPROFILE%\.polaroid-reel\venv\Scripts\python.exe" set "PY=%USERPROFILE%\.polaroid-reel\venv\Scripts\python.exe"
"%PY%" "%~dp0montage_reel.py" "%~1" -o "%~1_montage.mp4" %OPTIONS%
if errorlevel 1 echo If Python or a module is missing, double-click setup.bat first.
pause
