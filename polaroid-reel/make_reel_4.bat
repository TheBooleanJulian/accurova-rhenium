@echo off
REM Template 4 (cinematic). Drag a photo folder onto this file to make <folder>_cinematic.mp4 next to it.
REM First time on a laptop: double-click setup.bat (it also installs the depth/people analysis).
REM Edit the options line below for each event, e.g.
REM   set OPTIONS=-t "Event Name 2026" -s "5 December 2026 | Singapore" -l "D:\Event\logo.png" -m "C:\Music\track.mp3"
REM Add --stills first to get a contact sheet of the key frames before the full render.
set OPTIONS=-t "Event Name" --credit "Photography by Accurova"
if "%~1"=="" (
  echo Drag a folder of photos onto this file.
  pause
  exit /b 1
)
set "PY=python"
if exist "%USERPROFILE%\.polaroid-reel\venv\Scripts\python.exe" set "PY=%USERPROFILE%\.polaroid-reel\venv\Scripts\python.exe"
"%PY%" "%~dp0cinematic_reel.py" "%~1" -o "%~1_cinematic.mp4" %OPTIONS%
if errorlevel 1 echo If Python or a module is missing, double-click setup.bat first.
pause
