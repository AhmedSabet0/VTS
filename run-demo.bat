@echo off
cd /d "%~dp0"
set DEMO_MODE=1
set ADMIN_USER=admin
set ADMIN_PASSWORD=admin12345
set SECRET_KEY=change-this-to-any-long-random-string-123
echo.
echo Open http://localhost:8080  (user: admin / admin12345)
echo Keep this window open. Close it to stop the monitor.
echo.
python -m uvicorn app.main:app --host 0.0.0.0 --port 8080
echo.
echo Server stopped (exit code %ERRORLEVEL%).
pause
