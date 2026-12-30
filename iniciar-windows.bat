@echo off
chcp 65001 >nul
cd /d "%~dp0"
title MyMSS
where node >nul 2>nul || (echo Instale o Node.js em https://nodejs.org e abra este arquivo de novo. & start https://nodejs.org & pause & exit /b)
if not exist node_modules (echo Preparando pela primeira vez... & call npm install --omit=dev || (pause & exit /b))
node --disable-warning=ExperimentalWarning server/index.js --abrir
pause
