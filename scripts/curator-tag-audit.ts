import { writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  formatTagPrecisionMarkdown,
  runTagPrecisionAuditFromSqlite,
} from '../apps/backend/src/modules/curator/core/tagging/tagPrecisionAudit.js';

function readArg(flag: string): string | undefined {
  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i]!;
    if (arg === flag) {
      const next = process.argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error(`Missing value for ${flag}`);
      }
      return next;
    }
    if (arg.startsWith(`${flag}=`)) {
      const value = arg.slice(flag.length + 1);
      if (!value) throw new Error(`Missing value for ${flag}`);
      return value;
    }
  }
  return undefined;
}

const snapshotPath = readArg('--snapshot');
if (!snapshotPath) {
  console.error('Usage: npm run audit:tags -- --snapshot <path> [--out-md <path>] [--out-json <path>]');
  process.exit(1);
}

const resolvedSnapshot = path.resolve(snapshotPath);
const protectedPaths = new Set([
  resolvedSnapshot.toLowerCase(),
  `${resolvedSnapshot}-wal`.toLowerCase(),
  `${resolvedSnapshot}-shm`.toLowerCase(),
]);
const outMd = readArg('--out-md');
const outJson = readArg('--out-json');

for (const outPath of [outMd, outJson]) {
  if (outPath && protectedPaths.has(path.resolve(outPath).toLowerCase())) {
    throw new Error('Output path must not overwrite the input snapshot or its SQLite sidecars');
  }
}

const report = runTagPrecisionAuditFromSqlite(snapshotPath);
console.log(JSON.stringify(report.summary, null, 2));

if (outMd) {
  writeFileSync(outMd, formatTagPrecisionMarkdown(report), 'utf8');
  console.log(`Wrote Markdown tag audit to ${outMd}`);
}
if (outJson) {
  writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Wrote JSON tag audit to ${outJson}`);
}
