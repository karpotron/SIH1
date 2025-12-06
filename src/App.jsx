\
import React, { useState, useRef } from "react";

function parseMoneyToken(tok) {
  if (!tok) return null;
  let s = tok.replace(/[^0-9.,-]/g, "");
  if (!s) return null;
  if (s.includes(".") && s.includes(",")) {
    s = s.replace(/\./g, "").replace(/,/g, ".");
  } else {
    s = s.replace(/,/g, ".");
  }
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}
function isMoney(tok) {
  if (!tok) return false;
  return /^\d{1,3}(?:[.,]\d{3})*(?:[.,]\d+)?$/.test(tok.trim());
}

function parseBC3(text, options = {}) {
  const sep = options.sepGuess || "|";
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const nodes = {};
  const order = [];
  let lastCode = null;
  const meta = {};

  for (let ln of lines) {
    if (!ln.startsWith("~")) continue;
    const content = ln.slice(1);
    const parts = content.split(sep).map((p) => p.replace(/\\\\/g, "\\").trim());
    const rec = parts[0].toUpperCase();
    const fields = parts.slice(1);

    if (rec === "V") { meta.version = fields; continue; }
    if (rec === "K") { meta.K = meta.K || []; meta.K.push(fields); continue; }

    if (rec === "C") {
      const code = (fields[0] || "").trim();
      if (!code) continue;
      let desc = "";
      if (fields[2] && fields[2].trim()) desc = fields[2].trim();
      else if (fields[1] && fields[1].trim()) desc = fields[1].trim();
      let importe = null;
      for (let i = 3; i < fields.length; i++) {
        const tok = fields[i].trim();
        if (isMoney(tok) && importe === null) {
          importe = parseMoneyToken(tok);
        }
      }
      const node = {
        code,
        desc_short: desc.length > 25 ? desc.slice(0, 25) : desc,
        desc_long: "",
        unit: fields[1] || "",
        quantity: null,
        unit_price: null,
        importe: importe,
        raw: fields,
        children: [],
        parent: null,
        type: code.endsWith("#") ? "chapter" : "item",
      };
      nodes[code] = node;
      order.push(code);
      lastCode = code;
      continue;
    }

    if (rec === "T") {
      let textPart = "";
      if (fields.length >= 2) textPart = fields.slice(1).join(sep).trim();
      else textPart = fields.join(sep).trim();
      if (lastCode && nodes[lastCode]) {
        nodes[lastCode].desc_long = (nodes[lastCode].desc_long ? nodes[lastCode].desc_long + "\\n" : "") + textPart;
      } else {
        meta.orphanT = meta.orphanT || [];
        meta.orphanT.push(textPart);
      }
      continue;
    }

    if (fields.length >= 1) {
      const f0 = fields[0].trim();
      if (nodes[f0]) {
        let qty = null, up = null, imp = null;
        for (let tok of fields.slice(1)) {
          tok = tok.trim();
          if (!tok) continue;
          if (!qty && /^\\d+(?:[.,]\\d+)?$/.test(tok)) {
            qty = Number(tok.replace(/,/g, '.'));
            continue;
          }
          if (isMoney(tok)) {
            const val = parseMoneyToken(tok);
            if (up === null) up = val;
            else if (imp === null) imp = val;
          }
        }
        if (qty !== null) nodes[f0].quantity = qty;
        if (up !== null) nodes[f0].unit_price = up;
        if (imp !== null) nodes[f0].importe = imp;
        lastCode = f0;
      }
    }
  }

  // build hierarchy
  const codes = Object.keys(nodes);
  for (let code of codes) {
    const node = nodes[code];
    if (code.endsWith("#")) {
      const m = code.match(/^([A-Z]\\d{2})/);
      if (m) {
        const parent = m[1] + "#";
        if (parent !== code && nodes[parent]) { node.parent = parent; nodes[parent].children.push(node); continue; }
      }
    } else {
      let parentFound = null;
      for (let L = code.length - 1; L > 0; L--) {
        const cand = code.slice(0, L) + "#";
        if (nodes[cand]) { parentFound = cand; break; }
      }
      if (parentFound) { node.parent = parentFound; nodes[parentFound].children.push(node); }
    }
  }

  const roots = [];
  for (let code of order) { if (!nodes[code]) continue; if (!nodes[code].parent) roots.push(nodes[code]); }
  return { meta, nodes, roots };
}

async function readFileWithFallback(file) {
  const ab = await file.arrayBuffer();
  const encodings = ['utf-8', 'windows-1252', 'iso-8859-1'];
  for (const enc of encodings) {
    try {
      const text = new TextDecoder(enc, { fatal: false }).decode(ab);
      if (text.includes('~C') || text.includes('~T')) {
        return { text, encoding: enc };
      }
    } catch (e) {
    }
  }
  return { text: new TextDecoder('utf-8').decode(ab), encoding: 'utf-8-fallback' };
}

function treeToRows(roots) {
  const rows = [];
  function walk(node, chapterCode = null, subchapterCode = null) {
    if (node.type === 'chapter') {
      chapterCode = node.code;
      rows.push({ level: 'chapter', code: node.code, short: node.desc_short, long: node.desc_long, unit: '', qty: '', unit_price: node.unit_price || '', importe: node.importe || '' });
      for (let ch of node.children) walk(ch, chapterCode, subchapterCode);
      return;
    }
    if (node.code.endsWith('#')) {
      subchapterCode = node.code;
      rows.push({ level: 'subchapter', code: node.code, short: node.desc_short, long: node.desc_long, unit: '', qty: '', unit_price: node.unit_price || '', importe: node.importe || '' });
      for (let ch of node.children) walk(ch, chapterCode, subchapterCode);
      return;
    }
    rows.push({ level: 'item', chapter: chapterCode, subchapter: subchapterCode, code: node.code, short: node.desc_short, long: node.desc_long, unit: node.unit || '', qty: node.quantity || '', unit_price: node.unit_price || '', importe: node.importe || '' });
    for (let ch of node.children) walk(ch, chapterCode, subchapterCode);
  }
  for (let r of roots) walk(r);
  return rows;
}

export default function App() {
  const [fileName, setFileName] = useState(null);
  const [roots, setRoots] = useState([]);
  const [nodesMap, setNodesMap] = useState({});
  const [log, setLog] = useState('');
  const fileInputRef = useRef();

  async function handleFile(e) {
    const f = e.target.files[0];
    if (!f) return;
    setFileName(f.name);
    try {
      const { text, encoding } = await readFileWithFallback(f);
      const parsed = parseBC3(text);
      setRoots(parsed.roots);
      setNodesMap(parsed.nodes);
      setLog(`Parsed: ${Object.keys(parsed.nodes).length} nodes, ${parsed.roots.length} roots. (enc: ${encoding})`);
    } catch (err) {
      console.error(err);
      setLog('Error reading/parsing file: ' + err.message);
    }
  }

  function exportJSON() {
    const rows = treeToRows(roots);
    const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = (fileName || 'bc3') + '_parsed.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportCSV() {
    const rows = treeToRows(roots);
    if (rows.length === 0) return;
    const headers = Object.keys(rows[0] || {});
    const csv = [headers.join(',')];
    for (let r of rows) {
      csv.push(headers.map(h => '"' + (r[h] !== undefined ? String(r[h]).replace(/"/g, '""') : '') + '"').join(','));
    }
    const blob = new Blob([csv.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = (fileName || 'bc3') + '_parsed.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  function NodeView({ node, level = 0 }) {
    const [open, setOpen] = useState(level < 2);
    return (
      <div className="mb-2">
        <div className="flex items-start">
          <button onClick={() => setOpen(!open)} className="mr-2 p-1 bg-gray-200 rounded">{open ? '▾' : '▸'}</button>
          <div className="flex-1">
            <div className="text-sm font-mono">{node.code} {node.type === 'chapter' ? '(Capítulo)' : ''}</div>
            <div className="text-lg font-semibold">{node.desc_short}</div>
            {node.desc_long && <div className="text-sm mt-1 whitespace-pre-line">{node.desc_long}</div>}
            <div className="mt-2 grid grid-cols-4 gap-2 text-sm">
              <div>Unidad: <b>{node.unit || ''}</b></div>
              <div>Cantidad: <b>{node.quantity || ''}</b></div>
              <div>Precio u.: <b>{node.unit_price || ''}</b></div>
              <div>Importe: <b>{node.importe || ''}</b></div>
            </div>
          </div>
        </div>
        {open && node.children && node.children.length > 0 && (
          <div className="mt-2 border-l pl-4">
            {node.children.map((ch) => (
              <NodeView key={ch.code} node={ch} level={level+1} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <h1 className="text-2xl font-bold mb-4">BC3 → Jerarquía (PWA)</h1>
      <p className="mb-4">Arrastra o selecciona un archivo <code className="bg-gray-100 px-1">.bc3</code>. Este visor parsea y crea capítulos/subcapítulos/partidas según reglas comunes de FIEBDC-3.</p>

      <div className="mb-4 flex gap-2">
        <input ref={fileInputRef} type="file" accept=".bc3, text/*" onChange={handleFile} className="p-2" />
        <button onClick={exportJSON} className="bg-blue-600 text-white px-3 py-2 rounded">Exportar JSON</button>
        <button onClick={exportCSV} className="bg-green-600 text-white px-3 py-2 rounded">Exportar CSV</button>
      </div>

  <div className="mb-4 text-sm text-gray-600">{log}</div>

  <div>
    {roots.length === 0 && <div className="text-gray-500">No hay datos. Sube un .bc3.</div>}
    {roots.map((r) => (
      <div key={r.code} className="mb-6">
        <NodeView node={r} />
      </div>
    ))}
  </div>

  <hr className="my-6" />
  <div className="text-sm text-gray-600">Notas: Para convertir esto en una PWA completa, añade <code>manifest.json</code> y un service worker para caching.</div>
</div>
