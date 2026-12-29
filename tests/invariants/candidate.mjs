import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const candidateRoot = process.env.GCK_CANDIDATE_ROOT
  ? resolve(process.env.GCK_CANDIDATE_ROOT)
  : fileURLToPath(new URL('../../', import.meta.url));

export const fromCandidate = file => import(pathToFileURL(resolve(candidateRoot, file)).href);
