#!/usr/bin/env node
// tools/read_hitches.js — inspect gameplay hitch & session telemetry from prof_log.jsonl
// Usage: node tools/read_hitches.js [topN=15] [--all]
'use strict';

const fs = require('fs');
const path = require('path');

const logPath = path.join(__dirname, '..', 'prof_log.jsonl');
if (!fs.existsSync(logPath)) {
  console.log('No prof_log.jsonl found yet — play the game for a few seconds and re-run.');
  process.exit(0);
}

const args = process.argv.slice(2);
const showAll = args.includes('--all');
const topN = Number(args.find(a => /^\d+$/.test(a))) || 15;

const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
const records = [];
for (const line of lines) {
  try {
    const parsed = JSON.parse(line);
    if (Array.isArray(parsed)) records.push(...parsed);
    else if (parsed && typeof parsed === 'object') records.push(parsed);
  } catch (_) {}
}

if (!records.length) {
  console.log('prof_log.jsonl is empty.');
  process.exit(0);
}

// Group by session ID (legacy records without sid go into 'legacy')
const sessions = new Map();
for (const r of records) {
  const sid = r.sid || 'legacy';
  if (!sessions.has(sid)) sessions.set(sid, { sid, hitches: [], summaries: [], firstT: r.t || 0, lastT: r.t || 0 });
  const s = sessions.get(sid);
  if (r.t && (!s.firstT || r.t < s.firstT)) s.firstT = r.t;
  if (r.t && r.t > s.lastT) s.lastT = r.t;
  if (r.type === 'hitch') s.hitches.push(r);
  else if (r.type === 'summary' || r.fps != null) s.summaries.push(r);
}

const list = [...sessions.values()].sort((a, b) => a.lastT - b.lastT);
const target = showAll ? list : [list[list.length - 1]];

console.log(`Found ${list.length} session(s) in prof_log.jsonl (${records.length} records).`);
for (const s of target) {
  const when = s.lastT ? new Date(s.lastT).toISOString().replace('T', ' ').slice(0, 19) : 'unknown';
  const durS = s.firstT && s.lastT ? Math.max(0, Math.round((s.lastT - s.firstT) / 1000)) : 0;
  const avgFps = s.summaries.length
    ? (s.summaries.reduce((acc, x) => acc + (x.fps || 0), 0) / s.summaries.length).toFixed(1)
    : 'n/a';
  const worstMs = s.hitches.length
    ? Math.max(...s.hitches.map(h => h.ms || 0)).toFixed(0)
    : (s.summaries.length ? Math.max(...s.summaries.map(x => x.maxGap || x.maxMs || 0)).toFixed(0) : '0');
  const gfx = (s.summaries[s.summaries.length - 1] || s.hitches[s.hitches.length - 1] || {}).gfx || '?';
  const bigCount = s.hitches.filter(h => (h.ms || 0) >= 200).length;

  console.log(`\n=== Session ${s.sid} (${when} UTC, ~${durS}s, gfx:${gfx}) ===`);
  console.log(`Summaries: ${s.summaries.length} | Avg FPS: ${avgFps} | Hitches (>=80ms): ${s.hitches.length} | Huge (>=200ms): ${bigCount} | Worst: ${worstMs}ms`);

  if (s.summaries.length) {
    const sysSum = {};
    let dcSum = 0, triSum = 0;
    for (const x of s.summaries) {
      dcSum += x.dc || 0;
      triSum += x.tri || 0;
      if (x.ms) for (const k in x.ms) sysSum[k] = (sysSum[k] || 0) + x.ms[k];
    }
    const n = s.summaries.length;
    const sysAvg = Object.entries(sysSum)
      .map(([k, v]) => [k, v / n])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([k, v]) => `${k}:${v.toFixed(1)}ms`)
      .join('  ');
    console.log(`Avg draw calls: ${Math.round(dcSum / n)} | Avg tris: ${(triSum / n / 1e6).toFixed(2)}M`);
    if (sysAvg) console.log(`Avg frame ms:   ${sysAvg}`);

    // RAM & VRAM telemetry (start -> peak -> end reveals any leaks immediately)
    const ramSamples = s.summaries.filter(x => x.ram && x.ram.usedMB != null);
    if (ramSamples.length) {
      const r0 = ramSamples[0].ram.usedMB;
      const rEnd = ramSamples[ramSamples.length - 1].ram.usedMB;
      const rPeak = Math.max(...ramSamples.map(x => x.ram.usedMB));
      const rLim = ramSamples[ramSamples.length - 1].ram.limitMB;
      console.log(`RAM (JS heap):  start ${r0.toFixed(1)}MB -> peak ${rPeak.toFixed(1)}MB -> end ${rEnd.toFixed(1)}MB (limit ${rLim}MB)`);
    }
    const vramSamples = s.summaries.filter(x => x.vram && x.vram.totalMB != null);
    if (vramSamples.length) {
      const v0 = vramSamples[0].vram;
      const vEnd = vramSamples[vramSamples.length - 1].vram;
      const vPeak = vramSamples.reduce((best, x) => x.vram.totalMB > best.totalMB ? x.vram : best, v0);
      console.log(
        `VRAM (est):     start ${v0.totalMB}MB -> peak ${vPeak.totalMB}MB -> end ${vEnd.totalMB}MB  ` +
        `(tex:${vPeak.texMB}MB[${vPeak.texCount}/${vPeak.glTex}gl] geo:${vPeak.geoMB}MB[${vPeak.geoCount}/${vPeak.glGeo}gl] rt:${vPeak.rtMB}MB` +
        (vPeak.dupTex ? ` dupTex:${vPeak.dupTex}/${vPeak.dupTexMB}MB` : '') + ')'
      );
      if (vPeak.topTex && vPeak.topTex.length) {
        console.log('Top VRAM tex:   ' + vPeak.topTex.map(t => `${t[0]}:${t[1]}MB(${t[2]})`).join('  '));
      }
    }
  }

  if (!s.hitches.length) {
    console.log('No hitches recorded in this session.');
    continue;
  }

  const ranked = s.hitches.slice().sort((a, b) => (b.ms || 0) - (a.ms || 0)).slice(0, topN);
  console.log(`\nTop ${ranked.length} Hitches:`);
  for (const h of ranked) {
    const topStr = (h.top || []).slice(0, 4).map(p => `${p[0]}:${p[1]}ms`).join(' ');
    const asyncStr = (h.async && h.async.length)
      ? '  ASYNC[' + h.async.map(a => `${a.n}:${a.ms}ms${a.d ? '(' + a.d + ')' : ''}`).join(', ') + ']'
      : '';
    const posStr = h.pos ? `pos(${h.pos[0]},${h.pos[2]})` : '';
    const memStr = h.vram
      ? ` vram:${h.vram.totalMB}MB` + (h.ram ? ` ram:${h.ram.usedMB}MB` : '')
      : (h.mem ? ` g:${h.mem.g} t:${h.mem.t}` : '');
    console.log(
      `  ${String(Math.round(h.ms)).padStart(4)}ms (work:${Math.round(h.work || 0)}ms between:${Math.round(h.between || 0)}ms) ` +
      `@${h.up}s ${posStr} dc:${h.dc} tri:${((h.tri || 0) / 1e6).toFixed(2)}M awake:${h.awake || 0}${memStr} | ${topStr}${asyncStr}`
    );
  }
}
