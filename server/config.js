import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  dataDir: path.resolve(env.DATA_DIR || 'data'),
  maxUpload: Number(env.MAX_UPLOAD_MB || 100) * 1024 * 1024,
};
// A pasta guarda a chave da sua conta e suas conversas: só o seu usuário do aparelho pode ler.
fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
fs.chmodSync(config.dataDir, 0o700);
// Outros programas do mesmo aparelho também alcançam localhost: só entra quem tem esta chave.
const keyFile = path.join(config.dataDir, 'chave');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(24).toString('base64url'), { mode: 0o600 });
config.key = fs.readFileSync(keyFile, 'utf8').trim();
// Com o Drive, os arquivos passam só por uma pasta temporária.
// Dentro do aplicativo Android, os avisos saem pela saída padrão e quem mostra é o próprio Android.
config.app = env.MYMSS_APP === '1';
config.cloud = env.MYMSS_DRIVE === '1';
config.filesRoot = config.cloud ? path.join(config.dataDir, 'tmp') : config.dataDir;
for (const d of ['files', 'media']) fs.mkdirSync(path.join(config.filesRoot, d), { recursive: true });
