@echo off
TITLE Aegis-Elite SolConsensus - Installation Script
COLOR 0A

echo ==========================================
echo    AEGIS-ELITE SOLCONSENSUS - INSTALLATION
echo ==========================================
echo.

:: AI Engine Setup
echo [*] Setting up AI Engine (Python)...
cd ai-engine
if not exist "venv" (
    python -m venv venv
    echo [+] Virtual environment created.
)
call venv\Scripts\activate
echo [*] Installing Python dependencies...
pip install -r requirements.txt
if not exist ".env" (
    copy .env.example .env
    echo [+] AI .env file created from example.
)
cd ..

echo.
:: Core Engine Setup
echo [*] Setting up Core Engine (Node.js)...
cd core-engine
echo [*] Installing Node.js dependencies...
call npm install
if not exist ".env" (
    copy .env.example .env
    echo [+] Core .env file created from example.
)
cd ..

echo.
echo ==========================================
echo    INSTALLATION COMPLETED SUCCESSFULLY
echo ==========================================
echo.
echo [!] IMPORTANT: Please update your .env files with your 
echo     RPC URLs and Private Key before starting.
echo.
echo [!] You can now use start-all.bat to run the system.
echo.
pause
