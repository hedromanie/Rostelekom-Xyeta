// Grep the saved theory text for a question's options; prints best-matching sentences.
// node look.mjs "<question words>" "<option 1>" "<option 2>" ...
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const words = process.argv.slice(3);
const files = readdirSync(dir).filter(f => f.startsWith('lesson-') && f.endsWith('.txt')).sort();
const hits = new Map();
for (const f of files) {
  const text = readFileSync(join(dir, f), 'utf8').replace(/\s+/g, ' ');
  for (const w of words) {
    if (w.length < 3) continue;
    const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    let m;
    while ((m = re.exec(text))) {
      const s = Math.max(0, m.index - 160);
      const chunk = text.slice(s, m.index + w.length + 200);
      hits.set(chunk, f);
      if (hits.size > 40) break;
    }
  }
}
let i = 0;
for (const [chunk, f] of hits) {
  console.log(`[${f}] ...${chunk.trim()}...`);
  if (++i >= 8) break;
}
