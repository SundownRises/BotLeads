// npm run tune -- <path-to-export.txt>
// Checks the rules against a WhatsApp chat export on this laptop. Writes <path>.report.html next to
// the export and prints only the three counts. The report holds real chat text: keep it on the laptop.
import { readFileSync, writeFileSync } from 'node:fs';
import { DEFAULT_LEAD_WORDS } from '../shared/types';
import { parseExport } from './export-parser';
import { formatCounts, renderReport, runTuning } from './tune';

const exportPath = process.argv[2];
if (exportPath === undefined) {
  console.error('Usage: npm run tune -- <path-to-export.txt>');
  process.exit(1);
}
const result = runTuning(parseExport(readFileSync(exportPath, 'utf8')), DEFAULT_LEAD_WORDS);
writeFileSync(`${exportPath}.report.html`, renderReport(result), 'utf8');
console.log(formatCounts(result));
