// Ricerca nel progetto, in un worker: il processo principale lo ferma se ci mette troppo (anche
// per un'espressione regolare lenta). Manda i risultati un file alla volta.
const fs = require('fs');
const path = require('path');
const { parentPort, workerData } = require('worker_threads');

const { root, files, source, flags, max, maxFile } = workerData;
const re = new RegExp(source, flags);
const SNIPPET = 240; // caratteri della riga mostrati intorno al risultato
let count = 0, searched = 0;
for (const rel of files) {
  if (count >= max) break;
  searched++;
  let buf;
  try {
    const abs = path.join(root, rel);
    if (fs.statSync(abs).size > maxFile) continue;
    buf = fs.readFileSync(abs);
  } catch { continue; }
  if (buf.subarray(0, 8000).includes(0)) continue; // binario
  const lines = buf.toString('utf8').split('\n');
  const results = [];
  for (let i = 0; i < lines.length && count < max; i++) {
    const line = lines[i];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(line)) && count < max) {
      if (m[0] === '') { re.lastIndex++; continue; }
      const start = Math.max(0, m.index - 60);
      results.push({ path: rel, line: i + 1, column: m.index + 1, length: m[0].length, text: line.slice(start, start + SNIPPET), offset: m.index - start });
      count++;
    }
  }
  if (results.length || searched % 200 === 0) parentPort.postMessage({ results, searched });
}
parentPort.postMessage({ results: [], searched });
