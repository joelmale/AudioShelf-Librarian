import { writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  formatMetadataHygieneMarkdown,
  runMetadataHygieneAuditFromSqlite,
} from '../apps/backend/src/modules/curator/core/metadataHygieneAudit.js';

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
  console.error('Usage: npm run audit:metadata -- --snapshot <path> [--out-md <path>] [--out-json <path>]');
  process.exit(1);
}

const resolvedSnapshot = path.resolve(snapshotPath);
const outMd = readArg('--out-md');
const outJson = readArg('--out-json');

for (const outPath of [outMd, outJson]) {
  if (outPath && path.resolve(outPath) === resolvedSnapshot) {
    throw new Error('Output path must not overwrite the input snapshot');
  }
}

const report = runMetadataHygieneAuditFromSqlite(snapshotPath);
console.log(JSON.stringify(report.summary, null, 2));

if (outMd) {
  writeFileSync(outMd, formatMetadataHygieneMarkdown(report), 'utf8');
  console.log(`Wrote Markdown audit to ${outMd}`);
}
if (outJson) {
  writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Wrote JSON audit to ${outJson}`);
}
