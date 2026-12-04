// tvc-midi-player - MIDI-lejátszó és konverter Videoton TVC-re
// Copyright (C) 2026 kks2003 és a közreműködők
//
// Ez a program szabad szoftver: terjeszthető és módosítható a Free Software
// Foundation által kiadott GNU General Public License 2. vagy (választás
// szerint) bármely későbbi változata szerint. A programot a hasznosság
// reményében adjuk közre, de MINDENFÉLE GARANCIA NÉLKÜL. Részletek: COPYING.
//
// midi2tvc.js - a midi2tvc.py JavaScript-portja (böngészőben és node-ban).
// A kimenete bájtra azonos a Python változatéval (test/web_parity.js
// ellenőrzi), ezért a függvények és a sorrendek a Python kódot követik.
// A .cas összeállításához a players.js (tools/export_players.py) kell.
(function (root) {
  'use strict';

  const TVC_CLOCK = 195312.5;
  const FRAME_RATE = 49.76;
  const DRUM_CHANNEL = 9;
  const CPU_CLOCK = 3125000.0;
  const POLY_HANDLER_CYCLES = 253;
  const POLY_VOICES = 3;
  const POLY_DIV_MIN = 17, POLY_DIV_MAX = 64;
  const WAVES = ['square', 'pulse', 'triangle', 'saw', 'noise', 'sine', 'pulse12'];
  const WAVE_NAMES = { square: 'négyszög', pulse: 'impulzus (25%)', triangle: 'háromszög', saw: 'fűrész', noise: 'zaj', sine: 'szinusz', pulse12: 'keskeny impulzus (12,5%)' };
  const TONE_WAVES = WAVES.filter((w) => w !== 'noise');
  const MAX_SLOTS = 5;

  // Python round(): a .5 a páros felé
  function pyRound(x) {
    const r = Math.round(x);
    if (Math.abs(x % 1) === 0.5) return 2 * Math.round(x / 2);
    return r;
  }
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  // tömbök lexikografikus összehasonlítása (Python tuple)
  function cmpTuple(a, b) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] < b[i]) return -1;
      if (a[i] > b[i]) return 1;
    }
    return a.length - b.length;
  }
  // Python max(seq, key=...): az első legnagyobb
  function maxBy(seq, key) {
    let best = seq[0], bk = key(seq[0]);
    for (let i = 1; i < seq.length; i++) {
      const k = key(seq[i]);
      if (cmpTuple(k, bk) > 0) { best = seq[i]; bk = k; }
    }
    return best;
  }
  function minBy(seq, key) {
    let best = seq[0], bk = key(seq[0]);
    for (let i = 1; i < seq.length; i++) {
      const k = key(seq[i]);
      if (cmpTuple(k, bk) < 0) { best = seq[i]; bk = k; }
    }
    return best;
  }

  // ---- MIDI olvasás ---------------------------------------------------------
  function readVlq(data, pos) {
    let value = 0;
    for (;;) {
      const b = data[pos++];
      if (b === undefined) throw new Error('váratlan fájlvég');
      value = (value * 128) + (b & 0x7F);
      if (!(b & 0x80)) return [value, pos];
    }
  }
  const u32 = (d, p) => ((d[p] << 24) >>> 0) + (d[p + 1] << 16) + (d[p + 2] << 8) + d[p + 3];
  const u16 = (d, p) => (d[p] << 8) | d[p + 1];

  // -> {division, events: [[tick, order, kind, ch, a, b]], tracks: [{name, channels}]}
  function parseMidi(data) {
    if (String.fromCharCode(data[0], data[1], data[2], data[3]) !== 'MThd')
      throw new Error('nem Standard MIDI fájl (hiányzik az MThd)');
    const hlen = u32(data, 4), ntrks = u16(data, 10), division = u16(data, 12);
    if (division & 0x8000) throw new Error('SMPTE időalapú MIDI nem támogatott');
    let pos = 8 + hlen;
    const events = [], tracks = [];
    let order = 0;
    const isTrk = (p) => data[p] === 0x4D && data[p + 1] === 0x54 && data[p + 2] === 0x72 && data[p + 3] === 0x6B;
    for (let ti = 0; ti < ntrks; ti++) {
      while (pos + 8 <= data.length && !isTrk(pos)) pos += 8 + u32(data, pos + 4);
      if (pos + 8 > data.length) break;
      const tlen = u32(data, pos + 4);
      let p = pos + 8;
      const end = Math.min(p + tlen, data.length);
      pos = p + tlen;
      let tick = 0, status = 0;
      const info = { name: '', channels: {}, programs: {} };
      tracks.push(info);
      while (p < end) {
        let delta;
        [delta, p] = readVlq(data, p);
        tick += delta;
        const b = data[p];
        if (b & 0x80) { status = b; p++; }
        else if (status === 0) throw new Error('futó státusz előzmény nélkül');
        if (status === 0xFF) {
          const mtype = data[p];
          let mlen;
          [mlen, p] = readVlq(data, p + 1);
          if (mtype === 0x51 && mlen === 3) {
            events.push([tick, order, 'tempo', 0, (data[p] << 16) | (data[p + 1] << 8) | data[p + 2], 0]);
          } else if (mtype === 0x03 && !info.name) {
            info.name = latin1(data.subarray(p, p + mlen));
          } else if (mtype === 0x2F) {
            p += mlen;
            break;
          }
          p += mlen;
          status = 0;
          order++;
          continue;
        }
        if (status === 0xF0 || status === 0xF7) {
          let slen;
          [slen, p] = readVlq(data, p);
          p += slen;
          status = 0;
          continue;
        }
        const hi = status & 0xF0, ch = status & 0x0F;
        if (hi === 0xC0 || hi === 0xD0) {
          if (hi === 0xC0) {
            if (!(ch in info.programs)) info.programs[ch] = data[p];   // az első hangszer (kijelzéshez)
            events.push([tick, order, 'prog', ch, data[p], 0]);
            order++;
          }
          p++;
          continue;
        }
        const a = data[p], v = data[p + 1];
        p += 2;
        if (hi === 0x90 && v > 0) {
          events.push([tick, order, 'on', ch, a, v]);
          const c = info.channels[ch] || (info.channels[ch] = { notes: 0, lo: 127, hi: 0 });
          c.notes++; c.lo = Math.min(c.lo, a); c.hi = Math.max(c.hi, a);
        } else if (hi === 0x80 || hi === 0x90) {
          events.push([tick, order, 'off', ch, a, 0]);
        } else if (hi === 0xE0) {
          events.push([tick, order, 'pb', ch, a, v]);
        } else if (hi === 0xB0) {
          events.push([tick, order, 'cc', ch, a, v]);
        }
        order++;
      }
    }
    events.sort((x, y) => (x[0] - y[0]) || (x[1] - y[1]));
    return { division, events, tracks };
  }
  function latin1(u8) {
    let s = '';
    for (const c of u8) s += String.fromCharCode(c);
    return s;
  }

  function tickToSeconds(division, events) {
    const map = [[0, 0.0, 500000]];
    for (const [tick, , kind, , tempo] of events) {
      if (kind !== 'tempo') continue;
      const [t0, s0, tp] = map[map.length - 1];
      const s = s0 + (tick - t0) * tp / (division * 1e6);
      if (tick === t0) map[map.length - 1] = [t0, s0, tempo];
      else map.push([tick, s, tempo]);
    }
    return function (tick) {
      let lo = 0, hi = map.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (map[mid][0] <= tick) lo = mid; else hi = mid - 1;
      }
      const [t0, s0, tp] = map[lo];
      return s0 + (tick - t0) * tp / (division * 1e6);
    };
  }

  // ---- szerkesztett dal <-> MIDI (kottaszerkesztő, noteedit.js) ---------------------
  // A beolvasott eseményekből hangok (on/off párok, mint a collectNotes-ban: azonos
  // hangnál a legrégebbi nyitott zárul, a CC 120/123 mindet lezárja) és a többi esemény.
  // -> {division, notes: [{ch, n, t, d, v}], ctrl: [[tick, kind, ch, a, b]], names: {ch: név}}
  function songFromParsed(p) {
    const notes = [], ctrl = [], open = new Map(), prio = new Array(16).fill(0);
    let last = 0;
    const close = (k, tick) => {
      const lst = open.get(k);
      const nt = lst.shift();
      nt.d = Math.max(1, tick - nt.t);
      if (!lst.length) open.delete(k);
    };
    for (const [tick, , kind, ch, a, b] of p.events) {
      last = Math.max(last, tick);
      if (kind === 'on') {
        const nt = { ch, n: a, t: tick, d: 0, v: b };
        if (prio[ch]) nt.pr = prio[ch];
        notes.push(nt);
        const k = ch * 256 + a;
        if (!open.has(k)) open.set(k, []);
        open.get(k).push(nt);
      } else if (kind === 'off') {
        const k = ch * 256 + a;
        if (open.has(k)) close(k, tick);
      } else if (kind === 'cc' && a === NOTE_PRIO_CC) {
        prio[ch] = notePrio(b);             // a hanghoz kerül (nt.pr), a writeMidi írja vissza
      } else {
        ctrl.push([tick, kind, ch, a, b]);
        if (kind === 'cc' && (a === 120 || a === 123)) {
          for (const k of [...open.keys()]) if ((k >> 8) === ch) while (open.has(k)) close(k, tick);
        }
      }
    }
    for (const k of [...open.keys()]) while (open.has(k)) close(k, Math.max(last, open.get(k)[0].t + 1));
    const names = {};
    for (const t of p.tracks || []) {
      if (!t.name) continue;
      for (const ch of Object.keys(t.channels || {})) if (!(ch in names)) names[ch] = t.name.trim();
    }
    return { division: p.division, notes, ctrl, names };
  }

  // -> Standard MIDI (1-es formátum): 0. sáv a tempó, utána csatornánként egy sáv
  // (névvel); azonos időpontban a vezérlők, a hangok vége, majd az elejük.
  function writeMidi(song) {
    const vlq = (n, out) => {
      const b = [n & 0x7F];
      for (n >>>= 7; n; n >>>= 7) b.unshift(0x80 | (n & 0x7F));
      out.push(...b);
    };
    const enc = (s) => Array.from(s, (c) => { const x = c.charCodeAt(0); return x < 256 ? x : 0x3F; });
    const track = (evs, name) => {
      const out = [];
      if (name) { vlq(0, out); const b = enc(name); out.push(0xFF, 0x03); vlq(b.length, out); out.push(...b); }
      evs.sort((x, y) => (x[0] - y[0]) || (x[1] - y[1]) || (x[2] - y[2]));
      let prev = 0, pr = 0;
      for (const [tick, , , bytes, npr] of evs) {
        if (npr !== undefined && npr !== pr) {      // a hang szólam-elsőbbsége (CC 16) előtte
          vlq(tick - prev, out); prev = tick;
          out.push(0xB0 | (bytes[0] & 0x0F), NOTE_PRIO_CC, npr > 0 ? 127 : (npr < 0 ? 16 : 0));
          pr = npr;
        }
        vlq(tick - prev, out); prev = tick; out.push(...bytes);
      }
      out.push(0x00, 0xFF, 0x2F, 0x00);
      return out;
    };
    const tempo = [], per = new Map();
    const add = (ch, ev) => { if (!per.has(ch)) per.set(ch, []); per.get(ch).push(ev); };
    song.ctrl.forEach(([tick, kind, ch, a, b], i) => {
      if (kind === 'tempo') tempo.push([tick, 0, i, [0xFF, 0x51, 0x03, (a >> 16) & 0xFF, (a >> 8) & 0xFF, a & 0xFF]]);
      else if (kind === 'prog') add(ch, [tick, 0, i, [0xC0 | ch, a & 0x7F]]);
      else if (kind === 'cc') add(ch, [tick, 0, i, [0xB0 | ch, a & 0x7F, b & 0x7F]]);
      else if (kind === 'pb') add(ch, [tick, 0, i, [0xE0 | ch, a & 0x7F, b & 0x7F]]);
    });
    song.notes.forEach((nt, i) => {
      if (nt.off) return;                      // kihagyott hang
      add(nt.ch, [nt.t, 2, i, [0x90 | nt.ch, nt.n & 0x7F, Math.max(1, Math.min(127, nt.v))], nt.pr || 0]);
      add(nt.ch, [nt.t + Math.max(1, nt.d), 1, i, [0x80 | nt.ch, nt.n & 0x7F, 0x40]]);
    });
    const chans = [...per.keys()].sort((a, b) => a - b);
    const tracks = [track(tempo, '')].concat(chans.map((ch) => track(per.get(ch), (song.names || {})[ch] || '')));
    const out = [0x4D, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, (tracks.length >> 8) & 0xFF, tracks.length & 0xFF,
      (song.division >> 8) & 0xFF, song.division & 0xFF];
    // (nagy sávoknál nem push(...t): a böngésző veremkorlátja miatt)
    let size = out.length;
    for (const t of tracks) size += 8 + t.length;
    const res = new Uint8Array(size);
    res.set(out, 0);
    let o = out.length;
    for (const t of tracks) {
      res.set([0x4D, 0x54, 0x72, 0x6B, (t.length >>> 24) & 0xFF, (t.length >> 16) & 0xFF, (t.length >> 8) & 0xFF, t.length & 0xFF], o);
      res.set(t, o + 8);
      o += 8 + t.length;
    }
    return res;
  }

  // a hang szólam-elsőbbsége (kottaszerkesztő): CC 16 = 64..127 mindenképp szóljon (1),
  // 1..63 csak ha van hely (-1), 0 normál (midi2tvc.py note_prio)
  const NOTE_PRIO_CC = 16;
  const notePrio = (v) => (v >= 64 ? 1 : (v > 0 ? -1 : 0));
  // -> [[start, end, note, vel, ch, program, prio]] (program: a leütéskor érvényes hangszer)
  function collectNotes(division, events, channels, transpose, speed) {
    const conv = tickToSeconds(division, events);
    const open = new Map(), held = new Map();
    const sustain = new Array(16).fill(false);
    const volume = new Array(16).fill(100), expression = new Array(16).fill(127);
    const program = new Array(16).fill(0);
    const notes = [];
    const K = (ch, n) => ch * 256 + n;
    const prio = new Array(16).fill(0);
    const finish = (ch, note, start, [vel, pg, pr], end) =>
      notes.push([start, end, note, vel * volume[ch] * expression[ch] / (127 * 127), ch, pg, pr]);
    for (const [tick, , kind, ch, a, b] of events) {
      const t = conv(tick) / speed;
      if (kind === 'tempo') continue;
      if (channels && !channels.has(ch)) continue;
      if (kind === 'prog') { program[ch] = a; continue; }
      if (kind === 'cc') {
        if (a === 7) volume[ch] = b;
        else if (a === 11) expression[ch] = b;
        else if (a === NOTE_PRIO_CC) prio[ch] = notePrio(b);
        else if (a === 64) {
          const down = b >= 64;
          if (sustain[ch] && !down) {
            for (const [k, lst] of [...held]) {
              if ((k >> 8) === ch) {
                for (const [st, v] of lst) finish(ch, k & 255, st, v, t);
                held.delete(k);
              }
            }
          }
          sustain[ch] = down;
        } else if (a === 120 || a === 123) {
          for (const [k, lst] of [...open, ...held]) {
            if ((k >> 8) === ch) for (const [st, v] of lst) finish(ch, k & 255, st, v, t);
          }
          for (const d of [open, held]) for (const k of [...d.keys()]) if ((k >> 8) === ch) d.delete(k);
        }
        continue;
      }
      const note = a + transpose;
      if (note < 0 || note > 127) continue;
      const key = K(ch, note);
      if (kind === 'on') {
        if (held.has(key)) {
          for (const [st, v] of held.get(key)) finish(ch, note, st, v, t);
          held.delete(key);
        }
        if (!open.has(key)) open.set(key, []);
        open.get(key).push([t, [b, program[ch], prio[ch]]]);
      } else {
        const lst = open.get(key);
        if (!lst || !lst.length) continue;
        const [st, v] = lst.shift();
        if (!lst.length) open.delete(key);
        if (sustain[ch]) {
          if (!held.has(key)) held.set(key, []);
          held.get(key).push([st, v]);
        } else finish(ch, note, st, v, t);
      }
    }
    const end = events.length ? conv(events[events.length - 1][0]) / speed : 0.0;
    for (const d of [open, held])
      for (const [k, lst] of d) for (const [st, v] of lst) finish(k >> 8, k & 255, st, v, end);
    notes.sort(cmpTuple);
    return notes;
  }

  // ---- hangmagasság-hajlítás, vibrato (bend) -----------------------------------
  // egész számokkal, mint a midi2tvc.py (CENT_RATIO, bent_freq)
  const CENT_RATIO = [65536, 65574, 65612, 65650, 65688, 65726, 65764, 65802, 65840, 65878, 65916, 65954, 65992, 66030, 66068, 66106, 66144, 66183, 66221, 66259, 66297, 66336, 66374, 66412, 66451, 66489, 66528, 66566, 66605, 66643, 66682, 66720, 66759, 66797, 66836, 66874, 66913, 66952, 66990, 67029, 67068, 67107, 67145, 67184, 67223, 67262, 67301, 67340, 67378, 67417, 67456, 67495, 67534, 67573, 67612, 67651, 67691, 67730, 67769, 67808, 67847, 67886, 67926, 67965, 68004, 68043, 68083, 68122, 68161, 68201, 68240, 68280, 68319, 68359, 68398, 68438, 68477, 68517, 68556, 68596, 68635, 68675, 68715, 68755, 68794, 68834, 68874, 68914, 68953, 68993, 69033, 69073, 69113, 69153, 69193, 69233, 69273, 69313, 69353, 69393];
  const VIB_SIN = [0, 383, 707, 924, 1000, 924, 707, 383, 0, -383, -707, -924, -1000, -924, -707, -383];
  const VIB_HZ = 5.5, VIB_DEPTH = 50;
  // -> [{cs: [[mp, cent]]} hajlítás, {cs: [[mp, 0..127]]} moduláció]
  function collectControls(division, events, channels, speed) {
    const conv = tickToSeconds(division, events);
    const rng = new Array(16).fill(2);
    const rpn = Array.from({ length: 16 }, () => [127, 127]);
    const bends = {}, mods = {};
    const add = (o, ch, x) => { (o[ch] = o[ch] || []).push(x); };
    for (const [tick, , kind, ch, a, b] of events) {
      if (channels && !channels.has(ch)) continue;
      const t = conv(tick) / speed;
      if (kind === 'cc') {
        if (a === 101) rpn[ch][0] = b;
        else if (a === 100) rpn[ch][1] = b;
        else if (a === 6 && rpn[ch][0] === 0 && rpn[ch][1] === 0) rng[ch] = b;
        else if (a === 1) add(mods, ch, [t, b]);
        else if (a === 121) { add(bends, ch, [t, 0]); add(mods, ch, [t, 0]); }
      } else if (kind === 'pb') {
        const val = ((b << 7) | a) - 8192;
        add(bends, ch, [t, pyRound(val * rng[ch] * 100 / 8192.0)]);
      }
    }
    return [bends, mods];
  }
  function controlTicks(ctl, shift, rate) {
    const out = {};
    for (const [ch, lst] of Object.entries(ctl)) {
      const ts = [], vs = [];
      for (const [t, v] of lst) {
        const tk = Math.max(0, pyRound((t - shift) * rate));
        if (ts.length && ts[ts.length - 1] === tk) vs[vs.length - 1] = v;
        else { ts.push(tk); vs.push(v); }
      }
      out[ch] = [ts, vs];
    }
    return out;
  }
  function controlAt(ctl, ch, t) {
    const c = ctl[ch];
    if (!c) return 0;
    const [ts, vs] = c;
    let lo = 0, hi = ts.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ts[mid] <= t) lo = mid + 1; else hi = mid; }
    return lo ? vs[lo - 1] : 0;
  }
  function bentFreq(ftab, note, cents) {
    const n = clamp(note + Math.floor(cents / 100), 0, 127);
    return clamp(Math.floor((ftab[n] * CENT_RATIO[((cents % 100) + 100) % 100] + 32768) / 65536), 1, 32767);
  }

  // A dal egy része: from..to (másodperc az eredeti MIDI idejében, a speed
  // előtt; null = eleje / vége). trim: az első hang előtti csend is kimarad.
  // -> [hangok, dobhangok, a rész kezdete a lejátszás idejében, legkisebb hossz vagy null]
  function selectRange(notes, drumNotes, start, end, speed, trim) {
    const lo = (start || 0.0) / speed;
    const hi = end !== null && end !== undefined ? end / speed : Infinity;
    const clip = (lst, onsetOnly) => {
      const out = [];
      for (const [s, e, n, v, ch, pg, pr] of lst) {
        if (onsetOnly) { if (lo <= s && s < hi) out.push([s, Math.min(e, hi), n, v, ch, pg, pr]); }
        else if (s < hi && e > lo) out.push([Math.max(s, lo), Math.min(e, hi), n, v, ch, pg, pr]);
      }
      return out;
    };
    notes = clip(notes, false);
    drumNotes = clip(drumNotes, true);
    let shift = lo;
    if (trim) {
      const onsets = notes.map((n) => n[0]).concat(drumNotes.map((d) => d[0]));
      if (onsets.length) shift = onsets.reduce((a, b) => Math.min(a, b));
    }
    const minLen = (end !== null && end !== undefined && !trim) ? hi - lo : null;
    const move = (lst) => lst.map(([s, e, n, v, ch, pg, pr]) => [s - shift, e - shift, n, v, ch, pg, pr]).sort(cmpTuple);
    return [move(notes), move(drumNotes), shift, minLen];
  }

  // ---- TVC adatok ---------------------------------------------------------------
  const pitchValue = (f) => 4096.0 - TVC_CLOCK / f;
  const noteFreq = (n, tuning) => tuning * Math.pow(2.0, (n - 69) / 12.0);
  function pitchTable(tuning) {
    const t = [];
    for (let n = 0; n < 128; n++) {
      let f = noteFreq(n, tuning);
      while (pitchValue(f) < 0) f *= 2;
      t.push(clamp(pyRound(pitchValue(f)), 0, 4094));
    }
    return t;
  }

  const DRUM_KIT = [
    ['lábdob', [[160, 15, 6, 1], [110, 14, 0, 0], [80, 12, 0, 0], [60, 9, 0, 0]]],
    ['pergő', [[220, 9, 13, 6], [190, 5, 10, 5], [null, 0, 7, 4]]],
    ['zárt cin', [[null, 0, 8, 1]]],
    ['nyitott cin', [[null, 0, 9, 3], [null, 0, 7, 3], [null, 0, 5, 3], [null, 0, 3, 2]]],
    ['crash', [[null, 0, 12, 7], [null, 0, 10, 6], [null, 0, 8, 5], [null, 0, 6, 4], [null, 0, 4, 3], [null, 0, 3, 2]]],
    ['mély tam', [[190, 14, 4, 1], [140, 12, 0, 0], [110, 10, 0, 0], [95, 7, 0, 0]]],
    ['közép tam', [[260, 14, 4, 1], [200, 12, 0, 0], [160, 10, 0, 0], [140, 7, 0, 0]]],
    ['magas tam', [[350, 14, 4, 1], [270, 12, 0, 0], [220, 10, 0, 0], [190, 7, 0, 0]]],
    ['taps', [[null, 0, 12, 2], [null, 0, 11, 3], [null, 0, 6, 3]]],
    ['kolomp', [[800, 12, 5, 1], [800, 7, 0, 0]]],
    ['ride', [[null, 0, 6, 2], [null, 0, 4, 2], [null, 0, 3, 2]]],
    ['perem', [[1200, 10, 8, 1]]],
  ];
  const [KICK, SNARE, HAT, OPENHAT, CRASH, LOTOM, MIDTOM, HITOM, CLAP, COWBELL, RIDE, RIM] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const GM_DRUMS = { 35: KICK, 36: KICK, 37: RIM, 38: SNARE, 40: SNARE, 39: CLAP, 42: HAT, 44: HAT, 46: OPENHAT, 54: OPENHAT,
    49: CRASH, 52: CRASH, 55: CRASH, 57: CRASH, 51: RIDE, 53: RIDE, 59: RIDE,
    41: LOTOM, 43: LOTOM, 45: MIDTOM, 47: MIDTOM, 48: HITOM, 50: HITOM, 56: COWBELL };
  const DRUM_PRIORITY = [KICK, SNARE, CLAP, CRASH, LOTOM, MIDTOM, HITOM, OPENHAT, RIDE, COWBELL, RIM, HAT];

  // a dob egy hangereje (0..15) a drumVolume százalékkal, 15-ön telít
  const drumLevel = (v, pct) => Math.min(15, pyRound(v * pct / 100));
  function buildKit(kitOffset, pct) {
    const steps = DRUM_KIT.map(([, kit]) => {
      const b = [];
      for (const [hz, tvol, nvol, nlen] of kit) {
        let lo = 0, hi = 0xFF;
        if (hz !== null) {
          const p = clamp(pyRound(pitchValue(hz)), 0, 4094);
          lo = p & 0xFF; hi = p >> 8;
        }
        b.push(drumLevel(tvol, pct), lo, hi, (drumLevel(nvol, pct) << 4) | Math.min(8, nlen));
      }
      b.push(0xFF);
      return b;
    });
    const out = [steps.length];
    let pos = kitOffset + 1 + 2 * steps.length;
    for (const st of steps) { out.push(pos & 0xFF, pos >> 8); pos += st.length; }
    for (const st of steps) out.push(...st);
    return out;
  }

  function drumHits(notes, rate, curve) {
    const hits = new Map();
    for (const [s, , n, v] of notes) {
      if (!(n in GM_DRUMS) && !(n >= 27 && n <= 87)) continue;
      const k = (n in GM_DRUMS) ? GM_DRUMS[n] : HAT;
      const t = pyRound(s * rate);
      const att = clamp(pyRound((1.0 - Math.pow(clamp(v / 127.0, 0.0, 1.0), curve)) * 8), 0, 15);
      const old = hits.get(t);
      if (old === undefined || DRUM_PRIORITY.indexOf(k) < DRUM_PRIORITY.indexOf(old[0]) ||
          (k === old[0] && att < old[1])) hits.set(t, [k, att]);
    }
    return hits;
  }

  const POLY_KIT = {
    [KICK]: ['square', 50, 45, 15, 1, 5],
    [LOTOM]: ['square', 55, 90, 13, 1, 6],
    [MIDTOM]: ['square', 59, 120, 13, 1, 6],
    [HITOM]: ['square', 63, 160, 13, 1, 6],
    [COWBELL]: ['square', 79, 780, 10, 1, 4],
    [SNARE]: ['noise', 60, null, 13, 1, 8],
    [CLAP]: ['noise', 62, null, 12, 1, 6],
    [HAT]: ['noise', 57, null, 7, 1, 2],
    [OPENHAT]: ['noise', 57, null, 8, 2, 10],
    [CRASH]: ['noise', 45, null, 11, 3, 30],
    [RIDE]: ['noise', 52, null, 6, 2, 8],
    [RIM]: ['noise', 64, null, 9, 1, 2],
  };

  // -> [mintafrekvencia, minta/tick, tick/s]
  function polyRates(div) {
    const sr = TVC_CLOCK / div;
    const tickn = clamp(pyRound(sr / 50.0), 1, 255);
    return [sr, tickn, sr / tickn];
  }
  const polyCpuLoad = (div, fastIrq, fastMix) => (POLY_HANDLER_CYCLES - (fastIrq ? 10 : 0) - (fastMix ? 11 : 0)) / (CPU_CLOCK / (TVC_CLOCK / div));
  function polyFreqTable(tuning, sr) {
    const out = [];
    for (let n = 0; n < 128; n++) out.push(clamp(pyRound(noteFreq(n, tuning) * 65536 / sr), 1, 32767));
    return out;
  }
  const polyPeak = (vol) => (vol > 0 ? 2 * ((vol + 1) >> 1) - 1 : 0);
  // clean: a három szólam teljes összege arányosan 0..15-re (nem telít);
  // soft: a térdig 1:1, fölötte lágy telítés
  // gain: globális hangerő százalékban (a keverés előtt szoroz)
  function polyMixTable(knee, ceiling = 15, mode = 'clean', vmax = 9, gain = 100) {
    const out = [];
    const full = 3 * polyPeak(vmax);
    for (let s = 0; s < 64; s++) {
      const g = s * gain / 100.0;
      const v = mode === 'fast' ? Math.min(Math.floor(ceiling / 3), g * ceiling / full)
        : mode === 'clean' ? g * ceiling / full
        : g <= knee ? g : knee + (ceiling - knee) * (1 - Math.exp(-(g - knee) / 12.0));
      out.push(clamp(pyRound(v), 0, ceiling));
    }
    return out;
  }

  // az egyszólamú lejátszó hangereje a globális hangerővel; 15-ön megáll
  const gainVolume = (vol, gain) => clamp(pyRound(vol * gain / 100.0), 1, 15);
  // a torzítás nélküli legnagyobb globális hangerő (%)
  const maxGain = (full, peak) => (peak ? Math.floor(100 * full / peak) : 100);
  function velocityToVolume(vel, curve, vmin, vmax) {
    const x = Math.pow(clamp(vel / 127.0, 0.0, 1.0), curve);
    return clamp(pyRound(vmin + x * (vmax - vmin)), vmin, vmax);
  }
  function buildTicks(notes, rate) {
    return notes.map(([s, e, n, v, ch, pg], i) => {
      const st = pyRound(s * rate);
      return [st, Math.max(st + 1, pyRound(e * rate)), n, v, ch, i, pg];
    });
  }
  // notePr: idx -> szólam-elsőbbség (midi2tvc.py choose)
  function choose(active, mode, prio, maxNotes, keepBass, notePr) {
    if (!active.length) return [];
    if (notePr && notePr.size) {
      const P = (idx) => notePr.get(idx) || 0;
      const top = Math.max(...active.map((a) => P(a[3])));
      if (mode === 'mono') active = active.filter((a) => P(a[3]) === top);
      else if (active.some((a) => P(a[3]))) {
        const uniq = new Map();
        for (const [n, v, st, idx] of active) {
          const u = uniq.get(n);
          if (!u || P(idx) > P(u[3]) || (P(idx) === P(u[3]) && st > u[2])) uniq.set(n, [n, v, st, idx]);
        }
        const ordered = [...uniq.values()].sort((a, b) => (P(b[3]) - P(a[3])) || (b[0] - a[0]));
        let pick = ordered.slice(0, maxNotes);
        const rest = ordered.filter((a) => P(a[3]) >= 0);
        if (keepBass && ordered.length > maxNotes && rest.length) {
          const bass = rest.reduce((m, a) => (a[0] < m[0] ? a : m));
          if (!pick.includes(bass) && P(pick[pick.length - 1][3]) <= 0) pick = pick.slice(0, maxNotes - 1).concat([bass]);
        }
        pick.sort((a, b) => a[0] - b[0]);
        return pick.map(([n, v, , idx]) => [n, v, idx]);
      }
    }
    if (mode === 'mono') {
      let best;
      if (prio === 'high') best = maxBy(active, (a) => [a[0], a[2]]);
      else if (prio === 'low') best = minBy(active, (a) => [a[0], -a[2]]);
      else best = maxBy(active, (a) => [a[2], a[0]]);
      return [[best[0], best[1], best[3]]];
    }
    const uniq = new Map();
    for (const [n, v, st, idx] of active) {
      if (!uniq.has(n) || st > uniq.get(n)[2]) uniq.set(n, [n, v, st, idx]);
    }
    const ordered = [...uniq.values()].sort((a, b) => b[0] - a[0]);
    let pick = ordered.slice(0, maxNotes);
    if (keepBass && ordered.length > maxNotes) pick = ordered.slice(0, maxNotes - 1).concat([ordered[ordered.length - 1]]);
    pick.sort((a, b) => a[0] - b[0]);
    return pick.map(([n, v, , idx]) => [n, v, idx]);
  }
  function encodeWait(out, n, longCode) {
    while (n > 0) {
      if (n <= 63) { out.push(0xBF + n); return; }
      const k = Math.min(n, 65535);
      out.push(longCode, k & 0xFF, k >> 8);
      n -= k;
    }
  }
  function maxOf(arr) {
    let m = -Infinity;
    for (const x of arr) if (x > m) m = x;
    return m;
  }
  function groupStarts(ticks) {
    const starts = new Map();
    for (const t of ticks) {
      if (!starts.has(t[0])) starts.set(t[0], []);
      starts.get(t[0]).push(t);
    }
    return starts;
  }
  function expire(active, t) {
    for (const [k, a] of [...active]) if (a[1] <= t) active.delete(k);
  }

  function convert(notes, o, drums) {
    const ticks = buildTicks(notes, o.rate);
    const notePr = new Map();
    notes.forEach((n, i) => { if (n[6]) notePr.set(i, n[6]); });
    let pause = 0;
    let total = maxOf(ticks.map((t) => t[1]).concat([...drums.keys()].map((t) => t + 6),
      o.minLen ? [pyRound(o.minLen * o.rate)] : []));
    const starts = groupStarts(ticks);
    const active = new Map();
    const out = [];
    let prev = null, curVol = null, pending = 0;
    const stats = { chords: 0, notes: 0, rests: 0, drums: drums.size, max_vol: 0 };
    for (let t = 0; t <= total; t++) {
      expire(active, t);
      for (const [st, en, n, v, , idx] of starts.get(t) || []) active.set(idx, [st, en, n, v]);
      const sel = choose([...active].map(([i, a]) => [a[2], a[3], a[0], i]), o.mode, o.prio, o.maxNotes, o.arpBass, notePr);
      const notesKey = sel.map((s) => s[0]).join(',');
      const idxSet = new Set(sel.map((s) => s[2]));
      const same = prev && prev.notesKey === notesKey && prev.idxSet.size === idxSet.size &&
        [...idxSet].every((i) => prev.idxSet.has(i));
      if (!same) {
        const newAttack = prev === null || sel.some((s) => !prev.idxSet.has(s[2]));
        if ((prev ? notesKey !== prev.notesKey : true) || newAttack) {
          encodeWait(out, pending, 0xA0);
          pending = 0;
          if (!sel.length) { out.push(0x80); stats.rests++; }
          else {
            let vol = velocityToVolume(Math.max(...sel.map((s) => s[1])), o.curve, o.minVolume, o.maxVolume);
            stats.max_vol = Math.max(stats.max_vol, vol);
            vol = gainVolume(vol, o.gain);
            if (vol !== curVol) { out.push(0x90 | vol); curVol = vol; }
            if (sel.length === 1) { out.push(sel[0][0]); stats.notes++; }
            else { out.push(0x80 | sel.length, ...sel.map((s) => s[0])); stats.chords++; }
          }
        }
        prev = { notesKey, idxSet };
      }
      if (drums.has(t)) {
        encodeWait(out, pending, 0xA0);
        pending = 0;
        const [k, att] = drums.get(t);
        out.push(0xA1 + k, att);
      }
      pending++;
    }
    encodeWait(out, pending, 0xA0);
    out.push(0x80);
    if (o.loop && o.loopPause) {
      const n = pyRound(o.loopPause * o.rate);
      encodeWait(out, n, 0xA0);       // beállított szünet az ismétlés előtt
      total += n;
      pause = n;
    }
    out.push(0xFF);
    return { body: out, total, stats, pause };
  }

  // ---- hangszer-burkológörbék (a midiplay envelope.txt formátuma) ---------------
  // A formátum és a működés Varga István midiplay programjából való (GPL 2 vagy
  // későbbi; https://github.com/istvan-v/midiplay, midiconv.cpp, daveplay.cpp);
  // ugyanaz, mint a midi2tvc.py compile_envelopes / envelope_levels.
  const ENV_TAIL_MAX = 250;
  const isDigit = (c) => c >= '0' && c <= '9';
  // -> Map(program -> [képkockák [[bal, jobb]], jelzők])
  // a kitartott (ismétlődő) rész átlagos hangmagassága 0 legyen, ha egy félhangon
  // belül tér el tőle (midiplay kórus-hangszerek, pl. 88 + 89: a TVC-n csak egy
  // réteg szól); a vibrato megmarad (midi2tvc.py center_envelope_pitch)
  function centerEnvelopePitch(frames) {
    const start = frames.findIndex((f) => (f[0] & 0xC0) === 0x40);
    if (start < 0) return;
    let end = -1;
    for (let i = start + 1; i < frames.length; i++) if ((frames[i][0] & 0xC0) === 0x80) { end = i; break; }
    if (end < 0 || frames[end][1] === 0xFF) return;
    let sum = 0;
    for (let i = start; i < end; i++) sum += frames[i][2];
    const mean = sum / (end - start);
    if (!(Math.abs(mean) > 0 && Math.abs(mean) < 64)) return;
    const off = pyRound(mean);
    for (const f of frames) if (!((f[0] & 0xC0) === 0x80 && f[2] === 0)) f[2] -= off;
  }
  function compileEnvelopes(text) {
    let buf = '', comment = false;
    for (const c of text) {
      if (comment && c !== '\r' && c !== '\n' && c !== '\0') continue;
      comment = false;
      if (c.codePointAt(0) <= 32) continue;
      if (c === '#') { comment = true; continue; }
      buf += c;
    }
    buf += '\0';
    let pos = 0;
    const fail = (m) => { throw new Error(m + ' a burkológörbe-fájlban'); };
    const readChar = () => {
      const c = buf[pos];
      if (isDigit(c) || c === '+' || c === '-') return '0';
      if (c !== '\0') pos++;
      return c;
    };
    const readNumber = () => {
      let neg = false, c = buf[pos];
      if (c === '+' || c === '-') { neg = c === '-'; c = buf[++pos]; }
      if (!isDigit(c)) fail('hibás szám');
      let n = 0;
      while (isDigit(buf[pos])) n = n * 10 + (buf.charCodeAt(pos++) - 48);
      return neg ? -n : n;
    };
    const expect = (ch) => { if (readChar() !== ch) fail('szintaktikai hiba'); };
    const out = new Map();
    while (buf[pos] !== '\0') {
      let flags = 0x20;
      const progs = [];
      for (;;) {
        const n = readNumber();
        if (n < -127 || n > 127) fail('hibás programszám');
        progs.push(n);
        let c = readChar();
        while (c.toLowerCase() === 'p' || c.toLowerCase() === 'd') {
          if (c.toLowerCase() === 'd') flags = 0x30;
          c = readChar();
        }
        if (c === ':') { expect('0'); readNumber(); expect(','); expect('0'); readNumber(); c = readChar(); }
        if (c === '{') break;
        if (c !== ',') fail('szintaktikai hiba');
      }
      let vl = 0x80, vlInc = 0, vlMult = 0, vr = 0x80, vrInc = 0, vrMult = 0, d = 0, pb = 0x80, pbInc = 0, anyDist = false;
      const frames = [];
      for (;;) {
        if (d) {
          frames.push([(vl >> 8) & 0xFF, (vr >> 8) & 0xFF, pb >> 8]);
          pb += pbInc;
          d--;
          vl &= 0x3FFF;
          vl = vlMult ? (vl * vlMult + 64) >> 7 : vl + vlInc;
          vl = vl < 0 ? 0 : Math.min(vl, 0x3FFF);
          vr &= 0x3FFF;
          vr = vrMult ? (vr * vrMult + 64) >> 7 : vr + vrInc;
          vr = vr < 0 ? 0 : Math.min(vr, 0x3FFF);
          continue;
        }
        let c = readChar();
        if (c === '}') break;
        expect('0');
        const n = readNumber();
        if (n < 0 || n > 255) fail('hibás szakaszhossz');
        d = n;
        if (c !== '0' && n) {
          const m = c.toLowerCase();
          if (m === 'l') { if (flags !== 0x20) fail('hibás ismétlés'); vl |= 0x4000; flags = 0x00; }
          else if (m === 'r') { if (flags === 0x10) fail('hibás ismétlés'); vl |= flags ? 0xC000 : 0x8000; flags = 0x10; }
          else if (m === 's') { if (flags !== 0x20) fail('hibás ismétlés'); vl |= 0xC000; }
          else fail('szintaktikai hiba');
          c = '0';
        }
        if (c !== '0' || readChar() !== ',') fail('szintaktikai hiba');
        for (const side of [0, 1]) {
          c = readChar();
          const mult = c === '*';
          if (mult) c = readChar();
          if (c !== '0') fail('szintaktikai hiba');
          const v = readNumber();
          if (mult ? !(v >= 1 && v < 256) : !(v >= 0 && v < 64)) fail('hibás hangerő');
          const step = (cur) => {
            let x = ((v << 8) | 0x80) - (cur & 0x3FFF);
            x += x < 0 ? -(d >> 1) : d >> 1;
            return Math.trunc(x / d);
          };
          if (side === 0) {
            if (mult) vlMult = v;
            else { vlMult = 0; if (!d) vl = (vl & 0xC000) | (v << 8) | 0x80; else vlInc = step(vl); }
          } else if (mult) vrMult = v;
          else { vrMult = 0; if (!d) vr = (v << 8) | 0x80; else vrInc = step(vr); }
          if (readChar() !== ',') fail('szintaktikai hiba');
        }
        expect('0');                                 // hangmagasság (768 = egy oktáv)
        const pn = readNumber();
        if (pn < -2048 || pn > 2047) fail('hibás hangmagasság');
        const pv = (pn << 8) | 0x80;
        pbInc = 0;
        if (!d) pb = pv;
        else if (pv !== pb) { let x = pv - pb; x += x < 0 ? -(d >> 1) : d >> 1; pbInc = Math.trunc(x / d); }
        expect(',');
        expect('0'); if (readNumber() !== 0) anyDist = true; expect(';');      // torzítás
      }
      frames.push([0x80, flags ? 0xFF : 0x00, 0]);
      // a torzítást használó hangszernél a hangmagasság a DAVE torzításának kiegyenlítése
      // (és az erre épülő trükkök): a TVC-n nincs torzítás, így az egész elmarad
      if (anyDist) for (const f of frames) f[2] = 0;
      else centerEnvelopePitch(frames);
      for (const n of progs) if (n >= 0) out.set(n, [frames, flags]);
    }
    return out;
  }
  // a hang burkológörbéje képkockánként (0..63); held képkocka után engedik el
  const envelopeLevels = (env, held) => envelopeFrames(env, held).map((f) => f[0]);
  // képkockánként [hangerő 0..63, hangmagasság (768 = egy oktáv)]
  function envelopeFrames([frames, flags], held) {
    let state = flags & 0xB0, releasing = false, ptr = 0, loop = null, t = 0;
    const out = [];
    while (out.length < held + ENV_TAIL_MAX) {
      if (t === held && !releasing) {
        if (!(state & 0x10)) break;
        releasing = true;
        if (frames[ptr][0] >= 0xC0) ptr++;
      }
      if (ptr >= frames.length) break;
      let [b0, b1, pt] = frames[ptr];
      if (b0 & 0xC0) {
        if (b1 === 0xFF) break;
        if (!releasing) {
          const m = b0 & 0xC0;
          if (m === 0x40) { loop = ptr; ptr++; }
          else if (m === 0x80) {
            if (loop === null) break;
            [b0, b1, pt] = frames[loop];
            ptr = loop + 1;
          } else state = 0x10;
        } else ptr++;
        b0 &= 0x3F;
      } else ptr++;
      out.push([Math.max(b0, b1), pt]);
      t++;
    }
    return out;
  }
  // -> [tickek, Map(idx -> [hangerő tickenként, az elengedés tickje])]
  // envPlayer: a használt hangszerek görbéi a lejátszónak (midi2tvc.py env_table)
  function envTable(env, used, base) {
    const order = [...used.keys()].sort((a, b) => used.get(a) - used.get(b));
    const blobs = order.map((pg) => {
      const [frames, flags] = env.get(pg);
      const b = [flags & 0xFF];
      for (const [b0, b1] of frames) {
        if (b0 & 0xC0) { if (b1 === 0xFF) b.push(0xFF); else b.push(b0 & 0xC0, Math.max(b0 & 0x3F, b1)); }
        else b.push(Math.max(b0, b1));
      }
      return b;
    });
    const out = [];
    let off = base + 2 * order.length;
    for (const bl of blobs) { out.push(off & 0xFF, off >> 8); off += bl.length; }
    for (const bl of blobs) for (const x of bl) out.push(x);
    return out;
  }
  function polyEnvelopeTicks(ticks, o, vmin, vmax) {
    const env = o.envelopeData;
    const seqs = new Map();
    if (!env) return [ticks, seqs];
    const out = [];
    const floor = clamp(o.decayFloor, 0, 15);
    for (const [st, en, n, v, ch, idx, pg] of ticks) {
      const base = velocityToVolume(v, o.curve, vmin, vmax);
      let seq;
      let pit = null;
      if (env.has(pg)) {
        const fr = envelopeFrames(env.get(pg), en - st);
        seq = fr.map(([x]) => Math.floor((x * base * 2 + 63) / 126));
        if (fr.some(([, p]) => p)) pit = fr.map(([, p]) => pyRound(p * 25 / 16.0));   // cent
      }
      else if (o.decay) seq = Array.from({ length: en - st }, (_, k) => Math.max(Math.min(base, floor), base - Math.floor(k / o.decay)));
      else seq = new Array(en - st).fill(base);
      while (seq.length && !seq[seq.length - 1]) seq.pop();
      if (!seq.length) continue;
      seqs.set(idx, [seq, en, pit]);
      out.push([st, st + seq.length, n, v, ch, idx, pg]);
    }
    return [out, seqs];
  }
  // 'midiplay' / 'tvc' (a mellékelt fájlok, envelopes.js) vagy {name, text}
  function envelopeSource(spec) {
    if (!spec) return null;
    if (typeof spec === 'string') {
      const lib = (typeof globalThis !== 'undefined' && globalThis.TVC_ENVELOPES) || {};
      if (!(spec in lib)) throw new Error('ismeretlen burkológörbe-készlet: ' + spec);
      return lib[spec];
    }
    return spec.text;
  }

  function convertPoly(notes, drums, o, sr, tickRate, ftab, chWaves) {
    const vmax = o.polyVolume;
    const vmin = Math.max(1, Math.min(vmax, pyRound(o.minVolume * vmax / 15.0)));
    const [ticks, seqs] = polyEnvelopeTicks(buildTicks(notes, tickRate), o, vmin, vmax);
    let pause = 0;
    let total = maxOf(ticks.map((t) => t[1]).concat([...drums].map(([t, [k]]) => t + Math.max(8, POLY_KIT[k] ? POLY_KIT[k][5] : 8)), [1],
      o.minLen ? [pyRound(o.minLen * tickRate)] : []));
    const starts = groupStarts(ticks);
    const out = [];
    let pending = 0;
    const stats = { notes: 0, drums: drums.size, voices_max: 0, chords: 0, rests: 0, peak_sum: 0 };
    const lvl = new Array(POLY_VOICES).fill(0);   // a szólamok hangereje a megszólaláskor (felső becslés)
    const slots = [];
    const slotOf = (wave) => {
      const w = WAVES.indexOf(wave);
      if (!slots.includes(w)) {
        if (slots.length >= MAX_SLOTS) throw new Error('legfeljebb ' + MAX_SLOTS + ' féle hullámforma használható egyszerre');
        slots.push(w);
      }
      return slots.indexOf(w);
    };
    const emit = (...b) => { encodeWait(out, pending, 0xBF); pending = 0; out.push(...b); };
    const active = new Map();
    const cur = new Array(POLY_VOICES).fill(null);
    const reserved = new Array(POLY_VOICES).fill(0);
    const vslot = new Array(POLY_VOICES).fill(0);
    const vfreq = new Array(POLY_VOICES).fill(null);
    const bendOn = !!o.bend;
    const [bends, mods] = o.bendCtl || [{}, {}];
    // envPlayer: a burkológörbés hangot a lejátszó lépteti (B6 / B7), ha a hang az elején
    // kap szólamot; a többi hang hangerejét a lejátszó lecsengése viszi (midi2tvc.py)
    const env = o.envelopeData || null;
    const envplay = !!o.envPlayer && !!env;
    const envIds = new Map();
    const notePg = new Map();
    const eng = new Array(POLY_VOICES).fill(false);
    slotOf(o.wave);
    const setWave = (v, wave) => {
      const sl = slotOf(wave);
      if (vslot[v] !== sl) { emit(0xBB + v, sl); vslot[v] = sl; }
    };
    const range = [...Array(POLY_VOICES).keys()];
    const fill = [];                  // tickenként az adat hossza (a „túl nagy” dalnál: meddig fér el)
    for (let t = 0; t <= total; t++) {
      fill.push(out.length);
      expire(active, t);
      for (const [st, en, n, v, ch, idx, pg] of starts.get(t) || []) { active.set(idx, [st, en, n, v, ch]); notePg.set(idx, pg); }
      for (let v = 0; v < POLY_VOICES; v++) {
        if (reserved[v] && reserved[v] <= t) { reserved[v] = 0; emit(0xB0 + v); cur[v] = null; lvl[v] = 0; }
      }
      // (burkológörbével az elengedett, még lecsengő hangok csak a szabad
      // szólamokra jutnak, a lenyomva tartottak után)
      // a kottaszerkesztő jelölése (CC 16): a „mindenképp” hangok előre, a „csak ha van hely” hátra
      const uniq = new Map(), tails = [];
      for (const [idx, [st, , n, v]] of active) {
        const pr = notes[idx][6] || 0;
        if (seqs.has(idx) && t >= seqs.get(idx)[1]) tails.push([st, idx, n]);
        else if (!uniq.has(n) || pr > uniq.get(n)[3] || (pr === uniq.get(n)[3] && st > uniq.get(n)[0])) uniq.set(n, [st, idx, v, pr]);
      }
      const ordered = [...uniq.keys()].sort((a, b) => b - a);
      let prio = ordered.length > 1
        ? [ordered[0], ordered[ordered.length - 1], ...ordered.slice(1, -1)] : ordered;
      if (prio.some((n) => uniq.get(n)[3]))
        prio = prio.filter((n) => uniq.get(n)[3] > 0).concat(prio.filter((n) => uniq.get(n)[3] === 0), prio.filter((n) => uniq.get(n)[3] < 0));
      const cands = prio.map((n) => [uniq.get(n)[1], n]);
      for (const [, idx, n] of tails.sort((a, b) => cmpTuple(b, a))) if (!uniq.has(n)) cands.push([idx, n]);
      if (drums.has(t)) {
        const [k, att] = drums.get(t);
        const kit = POLY_KIT[k];
        if (kit) {
          const [wave, note, endHz, vol0, dec, dur] = kit;
          const keep = new Set(prio.slice(0, 2));
          let cand = range.filter((v) => !reserved[v] && cur[v] === null);
          cand = cand.concat(range.filter((v) => !reserved[v] && cur[v] !== null && !keep.has(cur[v][1])));
          cand = cand.concat(range.filter((v) => reserved[v]));
          if (prio.length) {
            const last = prio[prio.length - 1];
            cand = cand.concat(range.filter((v) => !reserved[v] && cur[v] !== null && cur[v][1] === last));
          }
          if (cand.length) {
            const v = cand[0];
            let slide = 0;
            if (endHz !== null) slide = pyRound((pyRound(endHz * 65536 / sr) - ftab[note]) / dur) & 0xFFFF;
            setWave(v, wave);
            const dv = Math.max(1, drumLevel(vol0, o.drumVolume) - att);
            emit(0xB8 + v, note, (dv << 4) | dec, slide & 0xFF, slide >> 8);
            stats.slides = (stats.slides || 0) + 1;
            lvl[v] = dv;
            reserved[v] = t + dur;
            cur[v] = null;
            eng[v] = false;
          }
        }
      }
      const free = range.filter((v) => !reserved[v]);
      const want = cands.slice(0, free.length);
      const wantIdx = new Map(want);
      stats.voices_max = Math.max(stats.voices_max, want.length);
      const newCur = new Map();
      for (const v of free) if (cur[v] !== null && wantIdx.has(cur[v][0])) newCur.set(v, cur[v]);
      const placed = new Set([...newCur.values()].map((c) => c[0]));
      const fresh = new Set();
      const empty = free.filter((v) => !newCur.has(v));
      for (const [idx, n] of wantIdx) {
        if (placed.has(idx)) continue;
        const v = empty.shift();
        const a = active.get(idx);
        let vol = seqs.has(idx) ? seqs.get(idx)[0][t - a[0]] : velocityToVolume(a[3], o.curve, vmin, vmax);
        setWave(v, chWaves[a[4]] || o.wave);
        const pg = notePg.get(idx);
        if (envplay && seqs.has(idx) && env.has(pg) && t === a[0]) {
          const base = velocityToVolume(a[3], o.curve, vmin, vmax);
          if (!envIds.has(pg)) envIds.set(pg, envIds.size);
          emit(0xB6, (v << 4) | base, n, envIds.get(pg));
          vol = maxOf(seqs.get(idx)[0]);                // (a statisztikához)
          eng[v] = true;
        } else {
          emit(0x80 + 16 * v + vol, n);
          eng[v] = false;
        }
        lvl[v] = vol;
        vfreq[v] = ftab[n];
        stats.notes++;
        newCur.set(v, [idx, n]);
        placed.add(idx);
        fresh.add(v);
      }
      for (const v of free) {
        if (!newCur.has(v) && cur[v] !== null) { emit(0xB0 + v); lvl[v] = 0; eng[v] = false; }
        cur[v] = newCur.has(v) ? newCur.get(v) : null;
        // burkológörbe: ha a hangerő változik, a hang újra (a fázis marad);
        // envPlayer: a lejátszó görbéje (B6) vagy lecsengése viszi
        if (cur[v] !== null && !fresh.has(v) && seqs.has(cur[v][0])) {
          const [idx, n] = cur[v];
          const lev = seqs.get(idx)[0][t - active.get(idx)[0]];
          if (envplay && (eng[v] || !env.has(notePg.get(idx)))) {
            lvl[v] = lev;
            if (eng[v] && t === seqs.get(idx)[1]) emit(0xB7, v);      // elengedik
          } else if (lev !== lvl[v]) { emit(0x80 + 16 * v + lev, n); lvl[v] = lev; vfreq[v] = ftab[n]; }
        }
        // hajlítás, vibrato, a burkológörbe hangmagassága: B3+s lo hi
        if (bendOn && cur[v] !== null) {
          const [idx, n] = cur[v];
          const a = active.get(idx), st = a[0], ch = a[4];
          let c = controlAt(bends, ch, t);
          const m = controlAt(mods, ch, t);
          if (m) {
            const k = Math.floor(t * VIB_HZ * 16 / tickRate) % 16;
            c += pyRound(m * VIB_DEPTH * VIB_SIN[k] / (127 * 1000.0));
          }
          const sq = seqs.get(idx);
          if (sq && sq[2] && t - st < sq[2].length) c += sq[2][t - st];
          const f = bentFreq(ftab, n, c);
          if (f !== vfreq[v]) { emit(0xB3 + v, f & 0xFF, f >> 8); vfreq[v] = f; stats.bends = (stats.bends || 0) + 1; }
        }
      }
      stats.peak_sum = Math.max(stats.peak_sum, lvl.reduce((a, x) => a + polyPeak(x), 0));
      pending++;
    }
    encodeWait(out, pending, 0xBF);
    out.push(0xB0, 0xB1, 0xB2);
    if (o.loop) {
      // ismétlés előtt a szólamok a kezdő hullámformára (a dal eleje a 0. helyet feltételezi)
      for (let v = 0; v < POLY_VOICES; v++) if (vslot[v] !== 0) out.push(0xBB + v, 0);
      if (o.loopPause) {
        const n = pyRound(o.loopPause * tickRate);
        encodeWait(out, n, 0xBF);     // beállított szünet az ismétlés előtt
        total += n;
        pause = n;
      }
    }
    out.push(0xFF);
    return { body: out, total, stats, slots, pause, fill, envIds };
  }

  const DEFAULTS = {
    mode: 'arp', prio: 'high', maxNotes: 3, arpBass: false, arpSpeed: 1, polyVolume: 9, polyKnee: 10, polyMix: 'clean',
    channels: null, drums: 'synth', transpose: 0, tuning: 440.0, speed: 1.0, rate: FRAME_RATE,
    decay: 0, decayFloor: 6, curve: 0.7, minVolume: 6, maxVolume: 15, loop: false, loopPause: 0, drumVolume: 100, gain: 100, envelopes: null, envPlayer: false, quiet: false, fastIrq: false, bend: false, cards: [], compress: 'auto', background: false, from: null, to: null, trim: false,
    polyDiv: 19, wave: 'square', channelWave: null,     // channelWave: {csatorna (1..16): hullámforma}
  };

  // midi: Uint8Array vagy parseMidi() eredménye; opts: mint a parancssor.
  // -> {song: Uint8Array (song.bin), mode, total, rate, stats, notes, warnings}
  function convertMidi(midi, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const parsed = midi instanceof Uint8Array ? parseMidi(midi) : midi;
    const { division, events } = parsed;
    const channels = new Set(o.channels ? o.channels.map((c) => c - 1) : [...Array(16).keys()]);
    const useDrums = o.drums === 'synth' && channels.has(DRUM_CHANNEL);
    if (o.drums !== 'pitched') channels.delete(DRUM_CHANNEL);
    if (!(o.arpSpeed >= 1 && o.arpSpeed <= 255)) throw new Error('arpeggio sebesség: 1..255');
    if (!(o.decay >= 0 && o.decay <= 255)) throw new Error('lecsengés: 0..255');
    if (!(1 <= o.minVolume && o.minVolume <= o.maxVolume && o.maxVolume <= 15))
      throw new Error('1 <= min. hangerő <= max. hangerő <= 15');
    if (o.from !== null && o.to !== null && o.to <= o.from) throw new Error('a rész vége legyen az eleje után');
    let notes = collectNotes(division, events, channels, o.transpose, o.speed);
    let drumNotes = useDrums ? collectNotes(division, events, new Set([DRUM_CHANNEL]), 0, o.speed) : [];
    let shift;
    [notes, drumNotes, shift, o.minLen] = selectRange(notes, drumNotes, o.from, o.to, o.speed, o.trim);
    const bendRaw = o.bend ? collectControls(division, events, channels, o.speed) : null;
    const drums = useDrums ? drumHits(drumNotes, o.rate, o.curve) : new Map();
    if (!notes.length && !drums.size) throw new Error('a kiválasztott csatornákon (és részben) nincs hang');
    const floor = clamp(o.decayFloor, 0, 15);
    let song, total, stats, pause = 0, rate, sr = null, polyInfo = null, gainMax = 100, features = [], tooBig = null;
    // gain: globális hangerő (%); 'max' = a legnagyobb, ami még nem torzít
    const gainAuto = o.gain === 'max';
    if (gainAuto) o.gain = 100;
    o.gain = Number(o.gain);
    if (!(o.gain >= 1 && o.gain <= 1000)) throw new Error('globális hangerő: 1..1000%');
    o.envelopeData = o.mode === 'poly' && o.envelopes ? compileEnvelopes(envelopeSource(o.envelopes)) : null;
    if (o.mode === 'poly') {
      if (!(o.polyDiv >= POLY_DIV_MIN && o.polyDiv <= POLY_DIV_MAX))
        throw new Error('mintaóra-osztó: ' + POLY_DIV_MIN + '..' + POLY_DIV_MAX);
      let tickRate, tickn;
      [sr, tickn, tickRate] = polyRates(o.polyDiv);
      const pd = new Map();
      for (const [t, hit] of drums) {
        const tt = pyRound(t / o.rate * tickRate);
        const old = pd.get(tt);
        if (old === undefined || DRUM_PRIORITY.indexOf(hit[0]) < DRUM_PRIORITY.indexOf(old[0])) pd.set(tt, hit);
      }
      const ftab = polyFreqTable(o.tuning, sr);
      o.bendCtl = bendRaw ? [controlTicks(bendRaw[0], shift, tickRate), controlTicks(bendRaw[1], shift, tickRate)] : null;
      const chWaves = {};
      for (const [ch, w] of Object.entries(o.channelWave || {})) {
        if (!TONE_WAVES.includes(w)) throw new Error('ismeretlen hullámforma: ' + w);
        chWaves[ch - 1] = w;
      }
      if (!TONE_WAVES.includes(o.wave)) throw new Error('ismeretlen hullámforma: ' + o.wave);
      const r = convertPoly(notes, pd, o, sr, tickRate, ftab, chWaves);
      gainMax = o.polyMix === 'fast' ? 100 : maxGain(3 * polyPeak(o.polyVolume), r.stats.peak_sum);
      if (gainAuto) o.gain = gainMax;
      const sl = r.slots.concat(new Array(MAX_SLOTS - r.slots.length).fill(0));
      const envplay = r.envIds.size > 0;
      var hdecay = envplay || !o.envelopeData ? o.decay : 0;
      const envOff = envplay ? 16 + 64 + 2 * ftab.length + r.body.length : 0;
      const data = [(o.loop ? 1 : 0) | (o.polyMix === 'fast' ? 2 : 0), hdecay, floor, o.polyDiv, 0, 0, tickn, r.slots.length, ...sl, o.polyVolume, envOff & 0xFF, envOff >> 8,
        ...polyMixTable(o.polyKnee, 15, o.polyMix, o.polyVolume, o.gain)];
      for (const f of ftab) data.push(f & 0xFF, f >> 8);
      song = Uint8Array.from(data.concat(r.body, envplay ? envTable(o.envelopeData, r.envIds, envOff) : []));
      ({ total, stats, pause } = r);
      polyInfo = { div: o.polyDiv, tickn, slots: r.slots, cpu: polyCpuLoad(o.polyDiv, o.fastIrq, o.polyMix === 'fast'), tableBytes: 256 * (2 + 8 * r.slots.length) };
      const used = new Set(r.slots.map((w) => WAVES[w]));
      features = [['FEAT_DRUMS', (r.stats.slides || 0) > 0], ['FEAT_WAVE_PULSE', used.has('pulse')], ['FEAT_WAVE_TRI', used.has('triangle')],
        ['FEAT_WAVE_SAW', used.has('saw')], ['FEAT_WAVE_NOISE', used.has('noise')], ['FEAT_WAVE_SINE', used.has('sine')],
        ['FEAT_IRQ0038', !!o.fastIrq], ['FEAT_PITCH', (r.stats.bends || 0) > 0],
        ['FEAT_CARDS', (o.cards || []).length > 0], ['FEAT_SN', (o.cards || []).includes('sn')],
        ['FEAT_SID', (o.cards || []).includes('sid')], ['FEAT_SAA', (o.cards || []).includes('saa')],
        ['FEAT_OPL', (o.cards || []).includes('opl')], ['FEAT_FASTMIX', o.polyMix === 'fast'],
        ['FEAT_WAVE_PULSE12', used.has('pulse12')],
        ['FEAT_DECAY', hdecay > 0 || (r.stats.slides || 0) > 0],
        ['FEAT_WAVECHG', r.slots.length > 1], ['FEAT_LOOP', !!o.loop],
        ['FEAT_BIGMEM', polyTablesEnd(PLAYER_EST, song.length, r.slots.length) > BIG_LIMIT], ['FEAT_ENVPLAY', envplay], ['FEAT_SHOWOUT', !o.quiet]]
        .filter((x) => x[1]).map((x) => x[0]);
      // túl nagy: nem hiba, hogy az előnézet és a kijelölés működjön (a .cas nem készül)
      if (polyTablesEnd(PLAYER_MIN, song.length, r.slots.length) > BIG_TOP) {
        const room = BIG_TOP - 256 * (2 + 8 * r.slots.length) - 256 - BASIC_START - PLAYER_MIN;
        // az utolsó tick, amíg (a fejléccel és a lejátszó becsült méretével) elfér; a
        // kijelölés az eredeti MIDI idejében van (a --speed előtt), és a rész elejétől
        const head = song.length - r.body.length + (PLAYER_EST - PLAYER_MIN);
        let k = 0;
        while (k < r.fill.length && head + r.fill[k] <= room) k++;
        tooBig = { bytes: song.length, room, seconds: Math.max(0, k - 1) / tickRate * o.speed };
      }
      rate = tickRate;
    } else {
      let r = convert(notes, o, drums);
      gainMax = maxGain(15, r.stats.max_vol);
      if (gainAuto) { o.gain = gainMax; r = convert(notes, o, drums); }
      const kitOffset = drums.size ? 8 + 256 + r.body.length : 0;
      const data = [(o.loop ? 1 : 0) | (o.background ? 2 : 0), o.arpSpeed, o.decay, floor, 0, 0, kitOffset & 0xFF, kitOffset >> 8];
      for (const p of pitchTable(o.tuning)) data.push(p & 0xFF, p >> 8);
      let all = data.concat(r.body);
      if (drums.size) all = all.concat(buildKit(kitOffset, o.drumVolume * o.gain / 100.0));
      features = [['FEAT_DRUMS', drums.size > 0], ['FEAT_BG', !!o.background]].filter((x) => x[1]).map((x) => x[0]);
      song = Uint8Array.from(all);
      ({ total, stats, pause } = r);
      rate = o.rate;
    }
    const warnings = [];
    if (o.mode !== 'poly' && o.envelopes)
      warnings.push('a burkológörbék csak a többszólamú lejátszóval működnek');
    if (o.mode !== 'poly' && song.length + 1500 > LOAD_LIMIT)
      warnings.push('az egycsatornás lejátszóval a program legfeljebb ' + LOAD_LIMIT + ' bájt lehet (a ROM-ot használja, így az U3 nem kapcsolható be); a többszólamú mód nagyobb dalt is lejátszik');
    if (o.mode === 'poly' && o.background)
      warnings.push('a háttér-mód csak az egycsatornás lejátszóval működik (a poly a teljes CPU-t használja)');
    const used = [...new Set(notes.map((n) => n[2]))].sort((a, b) => a - b);
    if (used.length && o.mode !== 'poly' && noteFreq(used[0], o.tuning) < TVC_CLOCK / 4096)
      warnings.push('a 47,7 Hz alatti hangok egy oktávval feljebb szólnak');
    // range: a mentett rész helye a teljes dal lejátszási idejében (másodperc),
    // a hossza az ismétlés előtti szünet nélkül
    return { song, mode: o.mode, total, rate, sampleRate: sr, stats, notes, used, warnings, options: o, poly: polyInfo,
      range: { start: shift, length: (total - pause) / rate }, pause: pause / rate, gain: o.gain, gainMax, features, tooBig };
  }

  // ---- .cas összeállítása ---------------------------------------------------------
  // players: a players.js objektuma ({mono: {code, title_offset}, poly: {...}})
  // a TVC karakterkészlete: Á É Í Ó Ö Ő Ú Ü Ű = 80h..88h, á .. ű = 90h..98h
  const TVC_ACCENTS = {};
  [...'ÁÉÍÓÖŐÚÜŰ'].forEach((c, i) => { TVC_ACCENTS[c] = 0x80 + i; });
  [...'áéíóöőúüű'].forEach((c, i) => { TVC_ACCENTS[c] = 0x90 + i; });
  Object.assign(TVC_ACCENTS, { 'Õ': 0x85, 'Û': 0x88, 'õ': 0x95, 'û': 0x98 });     // gyakori elírások
  for (const c of '–—‐‑') TVC_ACCENTS[c] = 0x2D;                                    // gondolatjelek
  for (const c of '‘’‚“”„«»') TVC_ACCENTS[c] = 0x27;                                // idézőjelek
  // a cím 32 bájton: ASCII, a magyar ékezetesek TVC-kóddal, más ékezetes
  // betű ékezet nélkül, a többi '_'
  function titleBytes(title) {
    const out = new Uint8Array(32).fill(32);
    let i = 0;
    for (let ch of String(title)) {
      if (i >= 32) break;
      if (ch in TVC_ACCENTS) { out[i++] = TVC_ACCENTS[ch]; continue; }
      let c = ch.charCodeAt(0);
      if (!(c >= 32 && c < 127)) { ch = ch.normalize('NFKD')[0]; c = ch.charCodeAt(0); }
      out[i++] = (c >= 32 && c < 127 && ch !== '"') ? c : 0x5F;
    }
    return out;
  }
  // ékezet nélküli fájlnév: Árvíztűrő -> Arvizturo
  const asciiName = (name) => String(name).normalize('NFKD').replace(/[^A-Za-z0-9_-]/g, '');
  // ---- a lejátszók kapcsolható részei (build/features.inc) -------------------------
  // a .cas-ba csak a dalhoz kellő kód kerül; ugyanaz, mint a midi2tvc.py
  // POLY_FEATURES / MONO_FEATURES / features_inc
  const POLY_FEATURES = ['FEAT_DRUMS', 'FEAT_WAVE_PULSE', 'FEAT_WAVE_TRI', 'FEAT_WAVE_SAW', 'FEAT_WAVE_NOISE', 'FEAT_WAVE_SINE', 'FEAT_IRQ0038', 'FEAT_PITCH',
    'FEAT_CARDS', 'FEAT_SN', 'FEAT_SID', 'FEAT_SAA', 'FEAT_OPL', 'FEAT_FASTMIX', 'FEAT_WAVE_PULSE12',
    'FEAT_DECAY', 'FEAT_WAVECHG', 'FEAT_LOOP', 'FEAT_BIGMEM', 'FEAT_ENVPLAY', 'FEAT_SHOWOUT'];
  // memória (midi2tvc.py BASIC_START .. poly_memory): a BASIC-nek BIG_LIMIT-ig; fölötte
  // a többszólamú lejátszó az U3 RAM-ot kapcsolja be (FEAT_BIGMEM, 64k-s gép)
  const BASIC_START = 0x19EF, PLAYER_EST = 3300, PLAYER_MIN = 850, BIG_LIMIT = 0xBC00, BIG_TOP = 0xFD00, LOAD_LIMIT = 42155;
  const polyTablesEnd = (codeLen, songLen, nslots) => ((BASIC_START + codeLen + songLen + 255) & ~255) + 256 * (2 + 8 * nslots);
  const MONO_FEATURES = ['FEAT_DRUMS', 'FEAT_BG'];
  const featureNames = (mode) => (mode === 'poly' ? POLY_FEATURES : MONO_FEATURES);
  const featuresInc = (result) => featureNames(result.mode).map((n) => n + ' equ ' + (result.features.includes(n) ? 1 : 0) + '\n').join('') +
    (result.mode === 'poly' ? 'SONG_BYTES equ ' + result.song.length + '\n' : '');
  // a lejátszó fordítása a dalhoz (böngészős sjasmplus: assembler.js run) -> {cas, codeLen}
  async function assembleCas(run, players, result, title) {
    const asm = result.mode === 'poly' ? 'player_poly.asm' : 'player.asm';
    const files = {
      [asm]: players.sources[asm], 'cas.inc': players.sources['cas.inc'], 'chips.inc': players.sources['chips.inc'],
      'build/features.inc': featuresInc(result), 'build/song.bin': result.song, 'build/title.bin': titleBytes(title),
    };
    const r = await run(files, asm, { raw: 'build/out.cas', sym: 'build/out.sym' });
    const m = /^song: EQU 0x([0-9A-F]+)/m.exec(r.sym || '');
    // cas: a kész fájl; codeLen: a BASIC programtól a dal elejéig (a lejátszó kódja)
    return { cas: r.raw, codeLen: m ? parseInt(m[1], 16) - 0x19EF : null };
  }

  // tartalék: az előre fordított, minden funkciót tartalmazó lejátszó (players.js)
  function buildCas(player, song, title) {
    const code = Uint8Array.from(player.code);
    const suffix = Uint8Array.from(player.suffix || []);
    code.set(titleBytes(title), player.title_offset);
    if (player.song_len_offset !== null && player.song_len_offset !== undefined) {
      code[player.song_len_offset] = song.length & 0xFF;
      code[player.song_len_offset + 1] = song.length >> 8;
    }
    const progLen = code.length + song.length + suffix.length;
    const total = 16 + progLen;
    const blocks = Math.ceil(total / 128);
    const cas = new Uint8Array(128 + total);
    cas[0] = 0x11;
    cas[2] = blocks & 0xFF; cas[3] = blocks >> 8;
    const last = total - (blocks - 1) * 128;
    cas[4] = last & 0xFF; cas[5] = last >> 8;
    cas[129] = 0x01;                        // programfájl
    cas[130] = progLen & 0xFF; cas[131] = progLen >> 8;
    cas[132] = 0xFF;                        // autorun
    cas.set(code, 144);
    cas.set(song, 144 + code.length);
    cas.set(suffix, 144 + code.length + song.length);
    return cas;
  }

  // ---- forráscsomag -----------------------------------------------------------
  // a beállításokkal egyenértékű build.sh / midi2tvc.py kapcsolók
  const CLI = [
    ['mode', '--mode'], ['prio', '--prio'], ['maxNotes', '--max-notes'], ['arpBass', '--arp-bass'],
    ['arpSpeed', '--arp-speed'], ['polyVolume', '--poly-volume'], ['polyKnee', '--poly-knee'], ['polyMix', '--poly-mix'],
    ['channels', '--channels'], ['drums', '--drums'], ['transpose', '--transpose'], ['tuning', '--tuning'],
    ['speed', '--speed'], ['decay', '--decay'], ['decayFloor', '--decay-floor'], ['curve', '--curve'],
    ['minVolume', '--min-volume'], ['maxVolume', '--max-volume'], ['loop', '--loop'], ['loopPause', '--loop-pause'], ['drumVolume', '--drum-volume'], ['gain', '--gain'], ['fastIrq', '--fast-irq'], ['bend', '--bend'], ['cards', '--cards'], ['compress', '--compress'], ['envelopes', '--envelopes'], ['envPlayer', '--env-player'], ['quiet', '--quiet'],
    ['background', '--background'], ['from', '--from'], ['to', '--to'], ['trim', '--trim'], ['polyDiv', '--poly-div'], ['wave', '--wave'], ['channelWave', '--channel-wave'],
  ];
  function cliArgs(opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const out = [];
    for (const [k, flag] of CLI) {
      const v = o[k];
      if (k === 'channels') { if (v && v.length) out.push(flag, v.join(',')); continue; }
      if (k === 'cards') { if (v && v.length) out.push(flag, v.join(',')); continue; }
      if (k === 'channelWave') {
        const items = Object.entries(v || {}).sort((x, y) => x[0] - y[0]).map(([ch, w]) => ch + '=' + w);
        if (items.length) out.push(flag, items.join(','));
        continue;
      }
      if (k === 'envelopes') { if (v) out.push(flag, typeof v === 'string' ? v : (v.name || 'envelope.txt')); continue; }
      if (typeof v === 'boolean') { if (v) out.push(flag); continue; }
      if (v !== DEFAULTS[k]) out.push(flag, String(v));
    }
    return out;
  }
  const shQuote = (s) => /^[A-Za-z0-9_.,\/:=+-]+$/.test(s) ? s : "'" + String(s).replace(/'/g, "'\\''") + "'";
  const enc = (s) => new TextEncoder().encode(s);

  // -> [[útvonal, Uint8Array]]: a lejátszó forrása, a dal adatai, a MIDI, a
  // kész .cas, build.sh és README.txt; a build.sh-val bájtra ugyanez a .cas
  // fordul újra (sjasmplus)
  function sourcePackage(p) {
    const { players, result, midiBytes, midiName, title, casBytes, name, compressed } = p;
    const asm = result.mode === 'poly' ? 'player_poly.asm' : 'player.asm';
    const args = cliArgs(result.options);
    const tb = titleBytes(title);
    const cmd = ['./build.sh', midiName].concat(args, ['--title', String.fromCharCode(...tb).trimEnd()]).map(shQuote).join(' ');
    const build = '#!/bin/sh\n' +
      '# a ' + name + '.cas újrafordítása a forrásból (kell: sjasmplus)\n' +
      'set -e\ncd "$(dirname "$0")"\nmkdir -p build\n' +
      'sjasmplus --nologo --msg=war --raw=build/' + name + '.cas --sym=build/' + name + '.sym ' + asm + '\n' +
      (compressed ? '# önkicsomagoló .cas (auTVC, kell: node)\n' +
        'node -e "const c = require(\'./autvc-core.js\'), fs = require(\'fs\'), f = process.argv[1]; ' +
        'fs.writeFileSync(f, c.build({ input: fs.readFileSync(f), autorun: true, lineNumber: 1 }).bytes)" build/' + name + '.cas\n' : '') +
      'if cmp -s build/' + name + '.cas ' + name + '.cas; then echo "kész: build/' + name + '.cas (azonos a csomagban lévővel)"; ' +
      'else echo "kész: build/' + name + '.cas (ELTÉR a csomagban lévőtől)"; fi\n';
    const pad = (t) => t + ' '.repeat(Math.max(1, 20 - t.length));
    const mode = { poly: 'többszólamú (player_poly.asm)', arp: 'egycsatornás, arpeggio (player.asm)', mono: 'egycsatornás, egyszólamú (player.asm)' }[result.mode];
    const readme = [
      name + ' - TVC MIDI-lejátszó forráscsomag',
      '',
      'Forrás:    ' + midiName,
      'Lejátszó:  ' + mode,
      'Hossz:     ' + (result.total / result.rate).toFixed(1) + ' s, ' + result.song.length + ' bájt dal, ' + casBytes.length + ' bájt .cas',
      '',
      'Fájlok',
      '  ' + pad(name + '.cas') + 'a kész program (TVC: LOAD, magától indul)',
      '  ' + pad(midiName) + 'az eredeti MIDI',
      '  ' + pad(asm) + 'a lejátszó assembly forrása (sjasmplus)',
      '  cas.inc             a .cas fejléc és a BASIC indító sorok',
      '  build/song.bin      a dal adatai (formátum: a ' + asm + ' eleje)',
      '  build/title.bin     a cím (32 bájt, a BASIC PRINT sorban)',
      '  build/features.inc  a lejátszóba kerülő részek (a dalhoz kellők)',
      '  build.sh            újrafordítás: ./build.sh -> build/' + name + '.cas',
    ].concat(compressed ? ['  autvc-core.js       a tömörítő (auTVC: önkicsomagoló .cas; node kell)'] : [], [
      '',
      'A dal adatai a tvc-midi-player repó midi2tvc.py konverterével, ugyanezekkel',
      'a beállításokkal így készíthetők el a MIDI-ből (a repó gyökeréből):',
      '',
      '  ' + cmd,
      '',
    ]).join('\n');
    return [
      [name + '/' + name + '.cas', casBytes],
      [name + '/' + midiName, midiBytes],
      [name + '/' + asm, enc(players.sources[asm])],
      [name + '/cas.inc', enc(players.sources['cas.inc'])],
      [name + '/chips.inc', enc(players.sources['chips.inc'])],
      [name + '/build/song.bin', result.song],
      [name + '/build/title.bin', tb],
      [name + '/build/features.inc', enc(featuresInc(result))],
      [name + '/build.sh', enc(build)],
      [name + '/README.txt', enc(readme)],
    ].concat(compressed && players.sources['autvc-core.js'] ? [[name + '/autvc-core.js', enc(players.sources['autvc-core.js'])]] : [],
      result.options.envelopes && typeof result.options.envelopes !== 'string'
      ? [[name + '/' + (result.options.envelopes.name || 'envelope.txt'), enc(result.options.envelopes.text)]] : []);
  }

  // tömörítetlen (stored) ZIP; files: [[útvonal, Uint8Array], ...]
  function crc32(u8) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) {
      let c = (crc ^ u8[i]) & 0xFF;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1;
      crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function zipFiles(files, unixExec) {
    const parts = [], central = [];
    let off = 0;
    const date = ((2026 - 1980) << 9) | (1 << 5) | 1;      // rögzített dátum: azonos csomag
    for (const [path, data] of files) {
      const nm = enc(path), crc = crc32(data), n = data.length;
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
      lh.setUint16(12, date, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, n, true); lh.setUint32(22, n, true); lh.setUint16(26, nm.length, true);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, (3 << 8) | 20, true); ch.setUint16(6, 20, true);
      ch.setUint16(8, 0x0800, true); ch.setUint16(14, date, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, n, true); ch.setUint32(24, n, true); ch.setUint16(28, nm.length, true);
      const mode = (unixExec && unixExec.test(path)) ? 0o100755 : 0o100644;
      ch.setUint32(38, (mode << 16) >>> 0, true);
      ch.setUint32(42, off, true);
      parts.push(new Uint8Array(lh.buffer), nm, data);
      central.push(new Uint8Array(ch.buffer), nm);
      off += 30 + nm.length + n;
    }
    let cdLen = 0;
    for (const c of central) cdLen += c.length;
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdLen, true); end.setUint32(16, off, true);
    const all = parts.concat(central, [new Uint8Array(end.buffer)]);
    let n = 0;
    for (const a of all) n += a.length;
    const out = new Uint8Array(n);
    let p2 = 0;
    for (const a of all) { out.set(a, p2); p2 += a.length; }
    return out;
  }

  const api = {
    TVC_CLOCK, FRAME_RATE, CPU_CLOCK, POLY_VOICES, WAVES, WAVE_NAMES, DRUM_CHANNEL, DRUM_KIT, POLY_KIT, DEFAULTS,
    compileEnvelopes, envelopeLevels, envelopeFrames, featuresInc, featureNames, assembleCas, pyRound, parseMidi, collectNotes, pitchTable, polyFreqTable, polyMixTable, polyRates, noteFreq,
    convertMidi, buildCas, titleBytes, songFromParsed, writeMidi, tickToSeconds, LOAD_LIMIT, BIG_TOP, BIG_LIMIT, polyTablesEnd, asciiName, selectRange, cliArgs, sourcePackage, zipFiles,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Midi2Tvc = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
