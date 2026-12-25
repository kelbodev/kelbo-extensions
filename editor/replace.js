// Sostituzione nel progetto: la stessa espressione della ricerca (search) e il testo sostitutivo con
// i riferimenti di String.prototype.replace ($1, $<nome>, $&, $$). Usata dalla rotta replace.
'use strict';

// q e opzioni della ricerca → { source, flags } (flags con g)
function buildQuery({ q, regex, matchCase, word }) {
  let source = regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (word) source = `\\b(?:${source})\\b`;
  return { source, flags: `g${matchCase ? '' : 'i'}` };
}

// testo sostitutivo per una corrispondenza (m: risultato di exec)
function expand(template, m) {
  return template.replace(/\$(\$|&|`|'|<([^>]*)>|\d{1,2})/g, (all, k, name) => {
    if (k === '$') return '$';
    if (k === '&') return m[0];
    if (k === '`') return m.input.slice(0, m.index);
    if (k === "'") return m.input.slice(m.index + m[0].length);
    if (name !== undefined) return m.groups && name in m.groups ? m.groups[name] ?? '' : all;
    // $nn se il gruppo esiste, altrimenti $n e la cifra dopo come testo
    if (k.length === 2 && Number(k) < m.length && Number(k) > 0) return m[Number(k)] ?? '';
    const n = Number(k[0]);
    if (n > 0 && n < m.length) return (m[n] ?? '') + k.slice(1);
    return all;
  });
}

// testo di un file con le sostituzioni, riga per riga come la ricerca; skip: Set di "riga:colonna"
// (da 1) da lasciare com'è. { text, count }
function replaceText(text, re, template, skip) {
  let count = 0;
  const lines = text.split('\n').map((line, i) => {
    re.lastIndex = 0;
    let out = '', last = 0, m;
    while ((m = re.exec(line))) {
      if (m[0] === '') { re.lastIndex++; continue; }
      if (skip?.has(`${i + 1}:${m.index + 1}`)) continue;
      out += line.slice(last, m.index) + expand(template, m);
      last = m.index + m[0].length;
      count++;
    }
    return last ? out + line.slice(last) : line;
  });
  return { text: lines.join('\n'), count };
}

module.exports = { buildQuery, expand, replaceText };
