// Cloudflare Pages (gemstar-test3dmodel.pages.dev) 배포 스크립트
// 사용: npm run deploy
import { spawnSync } from 'node:child_process';

const ACCOUNT_ID = 'b1d321ac1cbf215e528bf480467baac2';
const PROJECT = 'gemstar-test3dmodel';
const DPAPI_HELPER = 'D:/CodexData/Home/credentials/cloudflare_dpapi.py';

const result = spawnSync(
  'python',
  [
    DPAPI_HELPER,
    '--account-id',
    ACCOUNT_ID,
    '--run',
    '--',
    'npx',
    '--yes',
    'wrangler',
    'pages',
    'deploy',
    'dist',
    '--project-name',
    PROJECT,
    '--branch',
    'main',
    '--commit-dirty=true',
  ],
  { stdio: 'inherit', shell: false },
);

process.exit(result.status ?? 1);
