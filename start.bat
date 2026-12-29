@echo off
rem Starts the dashboard on a Windows PC with sample data. Works from any folder.
cd /d "%~dp0"

python -c "import flask, cryptography" 2>nul
if errorlevel 1 (
    echo Installing the required packages...
    python -m pip install -r requirements.txt || goto :failed
)

python -c "import db, sys; db.init_db(); sys.exit(db.count_users() == 0)"
if errorlevel 1 (
    echo Choose the login for the dashboard. The password stays hidden while you type.
    python manage.py create-user || goto :failed
)

python -c "import db, sys; sys.exit(not db.list_devices())"
if errorlevel 1 python manage.py demo

echo.
echo Open http://localhost:8443 in your browser. Press Ctrl+C here to stop.
echo.
python app.py --http --demo
exit /b

:failed
echo.
echo Could not start. Read the message above, then run this file again.
exit /b 1
