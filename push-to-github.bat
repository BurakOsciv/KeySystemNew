@echo off
cd /d "%~dp0"

where git >nul 2>nul
if errorlevel 1 goto nogit
if not exist server.js goto wrongfolder
if not exist .gitignore goto wrongfolder

if not exist .git git init
if errorlevel 1 goto failed

git config user.name >nul 2>nul
if not errorlevel 1 goto havename
set /p GNAME=Your name for Git: 
git config user.name "%GNAME%"
:havename
git config user.email >nul 2>nul
if not errorlevel 1 goto haveemail
set /p GMAIL=Your GitHub email: 
git config user.email "%GMAIL%"
:haveemail

git remote get-url origin >nul 2>nul
if not errorlevel 1 goto haveremote
echo Create an EMPTY PRIVATE repository at https://github.com/new
set /p REPO=Paste the repository URL: 
git remote add origin "%REPO%"
if errorlevel 1 goto failed
:haveremote

rem Never upload secrets or saved data
git rm -r --cached --quiet --ignore-unmatch .env .env.example data.json node_modules >nul 2>nul
git add -A
git diff --cached --quiet
if errorlevel 1 git commit -m "Update project"
git branch -M main
git push -u origin main
if errorlevel 1 goto failed
echo.
echo Done. Your project is on GitHub.
goto end

:nogit
echo Git is not installed. Get it from https://git-scm.com/download/win
goto end
:wrongfolder
echo Put this file and .gitignore in the same folder as server.js.
goto end
:failed
echo.
echo Something failed. Read the message above.
echo If the repository URL was wrong, run: git remote remove origin
:end
echo.
pause
