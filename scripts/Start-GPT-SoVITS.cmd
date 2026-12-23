@echo off
setlocal
set "SETUP=%~dp0gpt-sovits-windows\Setup-GptSovits.ps1"
if not exist "%SETUP%" (
  echo GPT-SoVITS setup files are missing. Extract the complete Visunovia folder first.
  if "%~1"=="" pause
  exit /b 1
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%SETUP%" %*
set "SETUP_EXIT=%errorlevel%"
if not "%SETUP_EXIT%"=="0" if "%~1"=="" pause
exit /b %SETUP_EXIT%
