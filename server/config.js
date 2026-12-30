import fs from 'node:fs';
import path from 'node:path';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  dataDir: path.resolve(env.DATA_DIR || 'data'),
  maxUpload: Number(env.MAX_UPLOAD_MB || 100) * 1024 * 1024,
};
// A pasta guarda a chave da sua conta e suas conversas: só o seu usuário do computador pode ler.
fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
fs.chmodSync(config.dataDir, 0o700);
for (const d of ['files', 'media']) fs.mkdirSync(path.join(config.dataDir, d), { recursive: true });
