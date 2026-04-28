@echo off
TITLE Aegis-Elite SolConsensus - Launcher
COLOR 0B

echo ==========================================
echo    AEGIS-ELITE SOLCONSENSUS - STARTING SYSTEM
echo ==========================================
echo.

:: Check for AI Engine directory
if not exist "ai-engine" (
    echo [!] ERROR: ai-engine folder not found!
    pause
    exit
)

:: Check for Core Engine directory
if not exist "core-engine" (
    echo [!] ERROR: core-engine folder not found!
    pause
    exit
)

:: Check for Ollama (optional but helpful)
echo [*] Checking for Ollama...
tasklist /NH /FI "IMAGENAME eq ollama app.exe" 2>nul | find /I "ollama app.exe" >nul
if %ERRORLEVEL% NEQ 0 (
    echo [!] WARNING: Ollama App process not detected in background.
    echo [!] Ensure Ollama is running so AI models can be accessed.
    echo.
)

:: Start AI Engine
echo [*] Launching AI Engine (Python)...
start "AI Engine Server" cmd /k "cd ai-engine && venv\Scripts\activate && python main.py"

:: Wait for AI Engine to warm up
echo [*] Waiting for AI Engine to initialize (5s)...
timeout /t 5 /nobreak >nul

:: Start Core Engine
echo [*] Launching Core Engine (Node.js)...
start "Core Engine Bot" cmd /k "cd core-engine && npm start"

echo.
echo ==========================================
echo    SYSTEM INITIALIZED SUCCESSFULLY
echo ==========================================
echo [*] Dashboard: http://localhost:3000
echo [*] AI API: http://localhost:8000
echo.
echo [!] Note: Keep the two new windows open while trading.
echo [!] You can close this launcher window now.
echo ==========================================
pause
