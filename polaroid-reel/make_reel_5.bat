@echo off
REM Template 5 (video highlights): drag a folder of event videos onto this file.
REM Default run writes the selected-shots sheet + manifest for approval (no render).
REM After approving the sheet, add --render (and -t/-l/-m) to OPTIONS and drag again.
REM First time on a laptop: double-click setup.bat.
REM Edit the options line below per event, e.g. set OPTIONS=-d 90 --render -t "Event Name 2026" -m "C:\Music\track.mp3"
set OPTIONS=-d 60
if "%~1"=="" (
  echo Drag a folder of event videos onto this file.
  pause
  exit /b 1
)
set "PY=python"
if exist "%USERPROFILE%\.polaroid-reel\venv\Scripts\python.exe" set "PY=%USERPROFILE%\.polaroid-reel\venv\Scripts\python.exe"
"%PY%" "%~dp0highlight_reel.py" "%~1" -o "%~1_highlights" --stills %OPTIONS%
if errorlevel 1 echo If Python or a module is missing, double-click setup.bat first.
pause
