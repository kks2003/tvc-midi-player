// tvc-midi-player - MIDI-lejátszó és konverter Videoton TVC-re
// Copyright (C) 2026 kks2003 és a közreműködők
//
// Ez a program szabad szoftver: terjeszthető és módosítható a Free Software
// Foundation által kiadott GNU General Public License 2. vagy (választás
// szerint) bármely későbbi változata szerint. A programot a hasznosság
// reményében adjuk közre, de MINDENFÉLE GARANCIA NÉLKÜL. Részletek: COPYING.
//
// C64 SID-zene (PSID / RSID) -> Standard MIDI. A fájlban a zene saját 6502-es
// lejátszója van: egy kis 6502-es emulátor lefuttatja (init, majd képkockánként a
// play rutin), a SID-regiszterek írásaiból szólamonként kiolvassuk a frekvenciát,
// a hullámformát, a kaput és az ADSR-t, a burkolót szimuláljuk, és ebből hangok
// lesznek: a 3 szólam a MIDI 1-3. csatornájára, a zajos (dob) hangok a 10.-re; a
// vibrato és a csúszás hajlítás (RPN 0: ±2 félhang). A MIDI-t a midi2tvc.js
// writeMidi-je írja, így a kottaszerkesztőben is szerkeszthető.
(function (root) {
  'use strict';
  const M = root.Midi2Tvc || (typeof require !== 'undefined' ? require('./midi2tvc.js') : null);

  // ---- a fájl --------------------------------------------------------------------
  function parseSid(b) {
    const magic = String.fromCharCode(b[0], b[1], b[2], b[3]);
    if (magic !== 'PSID' && magic !== 'RSID') throw new Error('nem SID-fájl (PSID / RSID)');
    const u16 = (p) => (b[p] << 8) | b[p + 1];
    const str = (p) => { let s = ''; for (let i = 0; i < 32 && b[p + i]; i++) s += String.fromCharCode(b[p + i]); return s.trim(); };
    const version = u16(4), dataOffset = u16(6);
    let load = u16(8);
    let data = b.subarray(dataOffset);
    if (load === 0) { load = data[0] | (data[1] << 8); data = data.subarray(2); }
    const speed = ((b[18] << 24) | (b[19] << 16) | (b[20] << 8) | b[21]) >>> 0;
    const flags = version >= 2 && b.length > 0x77 ? u16(0x76) : 0;
    const clock = (flags >> 2) & 3;                 // 1 = PAL, 2 = NTSC
    return {
      type: magic, version, load, init: u16(10), play: u16(12), songs: Math.max(1, u16(14)), start: Math.max(1, u16(16)),
      speed, name: str(0x16), author: str(0x36), released: str(0x56), data, ntsc: clock === 2,
    };
  }

  // ---- HVSC Songlengths: a dalok hossza ------------------------------------------------
  // MD5 (RFC 1321) bájttömbre -> 32 jegyű hexa
  function md5(bytes) {
    const K = new Int32Array(64), Sh = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
    const n = bytes.length, total = ((n + 8) >> 6) + 1, w = new Int32Array(total * 16);
    for (let i = 0; i < n; i++) w[i >> 2] |= bytes[i] << ((i % 4) * 8);
    w[n >> 2] |= 0x80 << ((n % 4) * 8);
    w[total * 16 - 2] = (n * 8) | 0;
    w[total * 16 - 1] = Math.floor(n / 536870912) | 0;
    let a0 = 0x67452301, b0 = 0xEFCDAB89 | 0, c0 = 0x98BADCFE | 0, d0 = 0x10325476;
    for (let o = 0; o < w.length; o += 16) {
      let a = a0, b = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i++) {
        let f, g;
        if (i < 16) { f = (b & c) | (~b & d); g = i; }
        else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
        else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
        else { f = c ^ (b | ~d); g = (7 * i) % 16; }
        const t = d; d = c; c = b;
        const x = (a + f + K[i] + w[o + g]) | 0, s = Sh[(i >> 4) * 4 + (i % 4)];
        b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
        a = t;
      }
      a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
    }
    let hex = '';
    for (const v of [a0, b0, c0, d0]) for (let i = 0; i < 4; i++) hex += ((v >>> (8 * i)) & 0xFF).toString(16).padStart(2, '0');
    return hex;
  }
  // a régi (sidplay2) Songlengths-lenyomat: a C64-adat, az init, a play, a dalok
  // száma, dalonként a sebesség (VBI 0, CIA 60), NTSC-nél az órajel (2)
  function sidMd5Old(bytes) {
    const s = parseSid(bytes);
    const init = s.init || s.load;
    const parts = [s.data, [init & 0xFF, init >> 8, s.play & 0xFF, s.play >> 8, s.songs & 0xFF, s.songs >> 8]];
    const sp = [];
    for (let k = 1; k <= s.songs; k++) sp.push(s.type === 'RSID' || ((s.speed >>> Math.min(k - 1, 31)) & 1) ? 60 : 0);
    parts.push(sp);
    if (s.ntsc) parts.push([2]);
    const len = parts.reduce((m, p) => m + p.length, 0), all = new Uint8Array(len);
    let o = 0;
    for (const p of parts) { all.set(p, o); o += p.length; }
    return md5(all);
  }
  // a Songlengths szövege (régi .txt vagy új .md5) -> Map(lenyomat -> [mp, ...])
  function parseSongLengths(text) {
    const db = new Map();
    for (const line of text.split(/\r?\n/)) {
      const m = /^([0-9a-fA-F]{32})=(.*)$/.exec(line.trim());
      if (!m) continue;
      const secs = [];
      for (const t of m[2].trim().split(/\s+/)) {
        const q = /^(\d+):(\d+)(?:\.(\d+))?/.exec(t);
        if (q) secs.push(+q[1] * 60 + +q[2] + (q[3] ? +('0.' + q[3]) : 0));
      }
      if (secs.length) db.set(m[1].toLowerCase(), secs);
    }
    return db;
  }
  // a SID hossza a Songlengths-ből (a régi és az új lenyomattal): [mp, ...] vagy null
  function lookupLength(db, bytes) {
    if (!db) return null;
    try { const a = db.get(sidMd5Old(bytes)); if (a) return a; } catch (e) { /* hibás fájl */ }
    return db.get(md5(bytes)) || null;
  }

  // ---- 6502 ----------------------------------------------------------------------
  // mód: imp, acc, imm, zp, zpx, zpy, abs, abx, aby, ind, izx, izy, rel
  const OPS = {};
  const def = (name, list) => { for (const [op, mode] of list) OPS[op] = [name, mode]; };
  def('ADC', [[0x69, 'imm'], [0x65, 'zp'], [0x75, 'zpx'], [0x6D, 'abs'], [0x7D, 'abx'], [0x79, 'aby'], [0x61, 'izx'], [0x71, 'izy']]);
  def('AND', [[0x29, 'imm'], [0x25, 'zp'], [0x35, 'zpx'], [0x2D, 'abs'], [0x3D, 'abx'], [0x39, 'aby'], [0x21, 'izx'], [0x31, 'izy']]);
  def('ASL', [[0x0A, 'acc'], [0x06, 'zp'], [0x16, 'zpx'], [0x0E, 'abs'], [0x1E, 'abx']]);
  def('BIT', [[0x24, 'zp'], [0x2C, 'abs']]);
  def('BPL', [[0x10, 'rel']]); def('BMI', [[0x30, 'rel']]); def('BVC', [[0x50, 'rel']]); def('BVS', [[0x70, 'rel']]);
  def('BCC', [[0x90, 'rel']]); def('BCS', [[0xB0, 'rel']]); def('BNE', [[0xD0, 'rel']]); def('BEQ', [[0xF0, 'rel']]);
  def('BRK', [[0x00, 'imp']]);
  def('CMP', [[0xC9, 'imm'], [0xC5, 'zp'], [0xD5, 'zpx'], [0xCD, 'abs'], [0xDD, 'abx'], [0xD9, 'aby'], [0xC1, 'izx'], [0xD1, 'izy']]);
  def('CPX', [[0xE0, 'imm'], [0xE4, 'zp'], [0xEC, 'abs']]);
  def('CPY', [[0xC0, 'imm'], [0xC4, 'zp'], [0xCC, 'abs']]);
  def('DEC', [[0xC6, 'zp'], [0xD6, 'zpx'], [0xCE, 'abs'], [0xDE, 'abx']]);
  def('EOR', [[0x49, 'imm'], [0x45, 'zp'], [0x55, 'zpx'], [0x4D, 'abs'], [0x5D, 'abx'], [0x59, 'aby'], [0x41, 'izx'], [0x51, 'izy']]);
  def('CLC', [[0x18, 'imp']]); def('SEC', [[0x38, 'imp']]); def('CLI', [[0x58, 'imp']]); def('SEI', [[0x78, 'imp']]);
  def('CLV', [[0xB8, 'imp']]); def('CLD', [[0xD8, 'imp']]); def('SED', [[0xF8, 'imp']]);
  def('INC', [[0xE6, 'zp'], [0xF6, 'zpx'], [0xEE, 'abs'], [0xFE, 'abx']]);
  def('JMP', [[0x4C, 'abs'], [0x6C, 'ind']]);
  def('JSR', [[0x20, 'abs']]);
  def('LDA', [[0xA9, 'imm'], [0xA5, 'zp'], [0xB5, 'zpx'], [0xAD, 'abs'], [0xBD, 'abx'], [0xB9, 'aby'], [0xA1, 'izx'], [0xB1, 'izy']]);
  def('LDX', [[0xA2, 'imm'], [0xA6, 'zp'], [0xB6, 'zpy'], [0xAE, 'abs'], [0xBE, 'aby']]);
  def('LDY', [[0xA0, 'imm'], [0xA4, 'zp'], [0xB4, 'zpx'], [0xAC, 'abs'], [0xBC, 'abx']]);
  def('LSR', [[0x4A, 'acc'], [0x46, 'zp'], [0x56, 'zpx'], [0x4E, 'abs'], [0x5E, 'abx']]);
  def('NOP', [[0xEA, 'imp'], [0x1A, 'imp'], [0x3A, 'imp'], [0x5A, 'imp'], [0x7A, 'imp'], [0xDA, 'imp'], [0xFA, 'imp'],
    [0x80, 'imm'], [0x82, 'imm'], [0x89, 'imm'], [0xC2, 'imm'], [0xE2, 'imm'], [0x04, 'zp'], [0x44, 'zp'], [0x64, 'zp'],
    [0x14, 'zpx'], [0x34, 'zpx'], [0x54, 'zpx'], [0x74, 'zpx'], [0xD4, 'zpx'], [0xF4, 'zpx'], [0x0C, 'abs'],
    [0x1C, 'abx'], [0x3C, 'abx'], [0x5C, 'abx'], [0x7C, 'abx'], [0xDC, 'abx'], [0xFC, 'abx']]);
  def('ORA', [[0x09, 'imm'], [0x05, 'zp'], [0x15, 'zpx'], [0x0D, 'abs'], [0x1D, 'abx'], [0x19, 'aby'], [0x01, 'izx'], [0x11, 'izy']]);
  def('TAX', [[0xAA, 'imp']]); def('TXA', [[0x8A, 'imp']]); def('DEX', [[0xCA, 'imp']]); def('INX', [[0xE8, 'imp']]);
  def('TAY', [[0xA8, 'imp']]); def('TYA', [[0x98, 'imp']]); def('DEY', [[0x88, 'imp']]); def('INY', [[0xC8, 'imp']]);
  def('ROL', [[0x2A, 'acc'], [0x26, 'zp'], [0x36, 'zpx'], [0x2E, 'abs'], [0x3E, 'abx']]);
  def('ROR', [[0x6A, 'acc'], [0x66, 'zp'], [0x76, 'zpx'], [0x6E, 'abs'], [0x7E, 'abx']]);
  def('RTI', [[0x40, 'imp']]); def('RTS', [[0x60, 'imp']]);
  def('SBC', [[0xE9, 'imm'], [0xEB, 'imm'], [0xE5, 'zp'], [0xF5, 'zpx'], [0xED, 'abs'], [0xFD, 'abx'], [0xF9, 'aby'], [0xE1, 'izx'], [0xF1, 'izy']]);
  def('STA', [[0x85, 'zp'], [0x95, 'zpx'], [0x8D, 'abs'], [0x9D, 'abx'], [0x99, 'aby'], [0x81, 'izx'], [0x91, 'izy']]);
  def('TXS', [[0x9A, 'imp']]); def('TSX', [[0xBA, 'imp']]); def('PHA', [[0x48, 'imp']]); def('PLA', [[0x68, 'imp']]);
  def('PHP', [[0x08, 'imp']]); def('PLP', [[0x28, 'imp']]);
  def('STX', [[0x86, 'zp'], [0x96, 'zpy'], [0x8E, 'abs']]);
  def('STY', [[0x84, 'zp'], [0x94, 'zpx'], [0x8C, 'abs']]);
  // nem hivatalos, de lejátszókban előfordul
  def('LAX', [[0xA7, 'zp'], [0xB7, 'zpy'], [0xAF, 'abs'], [0xBF, 'aby'], [0xA3, 'izx'], [0xB3, 'izy'], [0xAB, 'imm']]);
  def('SAX', [[0x87, 'zp'], [0x97, 'zpy'], [0x8F, 'abs'], [0x83, 'izx']]);
  def('DCP', [[0xC7, 'zp'], [0xD7, 'zpx'], [0xCF, 'abs'], [0xDF, 'abx'], [0xDB, 'aby'], [0xC3, 'izx'], [0xD3, 'izy']]);
  def('ISC', [[0xE7, 'zp'], [0xF7, 'zpx'], [0xEF, 'abs'], [0xFF, 'abx'], [0xFB, 'aby'], [0xE3, 'izx'], [0xF3, 'izy']]);
  def('SLO', [[0x07, 'zp'], [0x17, 'zpx'], [0x0F, 'abs'], [0x1F, 'abx'], [0x1B, 'aby'], [0x03, 'izx'], [0x13, 'izy']]);
  def('RLA', [[0x27, 'zp'], [0x37, 'zpx'], [0x2F, 'abs'], [0x3F, 'abx'], [0x3B, 'aby'], [0x23, 'izx'], [0x33, 'izy']]);
  def('SRE', [[0x47, 'zp'], [0x57, 'zpx'], [0x4F, 'abs'], [0x5F, 'abx'], [0x5B, 'aby'], [0x43, 'izx'], [0x53, 'izy']]);
  def('RRA', [[0x67, 'zp'], [0x77, 'zpx'], [0x6F, 'abs'], [0x7F, 'abx'], [0x7B, 'aby'], [0x63, 'izx'], [0x73, 'izy']]);
  def('ANC', [[0x0B, 'imm'], [0x2B, 'imm']]); def('ALR', [[0x4B, 'imm']]); def('ARR', [[0x6B, 'imm']]); def('AXS', [[0xCB, 'imm']]);

  function CPU(read, write) {
    let A = 0, X = 0, Y = 0, S = 0xFF, PC = 0;
    let N = 0, V = 0, D = 0, I = 1, Z = 0, C = 0;
    const getP = (b) => (N << 7) | (V << 6) | 0x20 | (b << 4) | (D << 3) | (I << 2) | (Z << 1) | C;
    const setP = (p) => { N = (p >> 7) & 1; V = (p >> 6) & 1; D = (p >> 3) & 1; I = (p >> 2) & 1; Z = (p >> 1) & 1; C = p & 1; };
    const nz = (v) => { v &= 0xFF; N = v >> 7; Z = v === 0 ? 1 : 0; return v; };
    const push = (v) => { write(0x100 | S, v & 0xFF); S = (S - 1) & 0xFF; };
    const pull = () => { S = (S + 1) & 0xFF; return read(0x100 | S); };
    const rd16 = (a) => read(a) | (read((a + 1) & 0xFFFF) << 8);
    const rd16zp = (a) => read(a & 0xFF) | (read((a + 1) & 0xFF) << 8);
    function adc(v) {
      if (D) {
        let lo = (A & 15) + (v & 15) + C, hi = (A >> 4) + (v >> 4);
        if (lo > 9) { lo += 6; hi++; }
        const bin = A + v + C;
        Z = (bin & 0xFF) === 0 ? 1 : 0;
        N = (hi >> 3) & 1;
        V = (~(A ^ v) & (A ^ (hi << 4)) & 0x80) ? 1 : 0;
        if (hi > 9) hi += 6;
        C = hi > 15 ? 1 : 0;
        A = ((hi << 4) | (lo & 15)) & 0xFF;
      } else {
        const r = A + v + C;
        V = (~(A ^ v) & (A ^ r) & 0x80) ? 1 : 0;
        C = r > 0xFF ? 1 : 0;
        A = nz(r);
      }
    }
    function sbc(v) {
      if (D) {
        const r = A - v - (1 - C);
        let lo = (A & 15) - (v & 15) - (1 - C), hi = (A >> 4) - (v >> 4);
        if (lo < 0) { lo -= 6; hi--; }
        if (hi < 0) hi -= 6;
        V = ((A ^ v) & (A ^ r) & 0x80) ? 1 : 0;
        C = r >= 0 ? 1 : 0;
        nz(r);
        A = ((hi << 4) | (lo & 15)) & 0xFF;
      } else {
        const r = A - v - (1 - C);
        V = ((A ^ v) & (A ^ r) & 0x80) ? 1 : 0;
        C = r >= 0 ? 1 : 0;
        A = nz(r);
      }
    }
    const cmp = (r, v) => { const d = r - v; C = d >= 0 ? 1 : 0; nz(d); };

    // fut, amíg a PC a megállási címre nem ér (vagy elfogy a lépés): true = rendben
    function run(stopAt, maxSteps) {
      for (let step = 0; step < maxSteps; step++) {
        if (stopAt.has(PC)) return true;
        const op = read(PC);
        const e = OPS[op];
        if (!e) return false;                        // ismeretlen (KIL) utasítás
        const [name, mode] = e;
        PC = (PC + 1) & 0xFFFF;
        let addr = -1, val = 0;
        switch (mode) {
          case 'imm': addr = PC; PC = (PC + 1) & 0xFFFF; break;
          case 'zp': addr = read(PC); PC = (PC + 1) & 0xFFFF; break;
          case 'zpx': addr = (read(PC) + X) & 0xFF; PC = (PC + 1) & 0xFFFF; break;
          case 'zpy': addr = (read(PC) + Y) & 0xFF; PC = (PC + 1) & 0xFFFF; break;
          case 'abs': addr = rd16(PC); PC = (PC + 2) & 0xFFFF; break;
          case 'abx': addr = (rd16(PC) + X) & 0xFFFF; PC = (PC + 2) & 0xFFFF; break;
          case 'aby': addr = (rd16(PC) + Y) & 0xFFFF; PC = (PC + 2) & 0xFFFF; break;
          case 'ind': { const p = rd16(PC); addr = read(p) | (read((p & 0xFF00) | ((p + 1) & 0xFF)) << 8); PC = (PC + 2) & 0xFFFF; break; }
          case 'izx': addr = rd16zp(read(PC) + X); PC = (PC + 1) & 0xFFFF; break;
          case 'izy': addr = (rd16zp(read(PC)) + Y) & 0xFFFF; PC = (PC + 1) & 0xFFFF; break;
          case 'rel': { const o = read(PC); PC = (PC + 1) & 0xFFFF; addr = (PC + (o < 128 ? o : o - 256)) & 0xFFFF; break; }
          default: break;
        }
        const ld = () => read(addr);
        const rmw = (f) => { if (mode === 'acc') A = f(A); else { const v = f(read(addr)); write(addr, v); return v; } return A; };
        switch (name) {
          case 'LDA': A = nz(ld()); break;
          case 'LDX': X = nz(ld()); break;
          case 'LDY': Y = nz(ld()); break;
          case 'STA': write(addr, A); break;
          case 'STX': write(addr, X); break;
          case 'STY': write(addr, Y); break;
          case 'ADC': adc(ld()); break;
          case 'SBC': sbc(ld()); break;
          case 'AND': A = nz(A & ld()); break;
          case 'ORA': A = nz(A | ld()); break;
          case 'EOR': A = nz(A ^ ld()); break;
          case 'CMP': cmp(A, ld()); break;
          case 'CPX': cmp(X, ld()); break;
          case 'CPY': cmp(Y, ld()); break;
          case 'BIT': val = ld(); Z = (A & val) === 0 ? 1 : 0; N = (val >> 7) & 1; V = (val >> 6) & 1; break;
          case 'ASL': rmw((v) => { C = v >> 7; return nz(v << 1); }); break;
          case 'LSR': rmw((v) => { C = v & 1; return nz(v >> 1); }); break;
          case 'ROL': rmw((v) => { const c = C; C = v >> 7; return nz((v << 1) | c); }); break;
          case 'ROR': rmw((v) => { const c = C; C = v & 1; return nz((v >> 1) | (c << 7)); }); break;
          case 'INC': rmw((v) => nz(v + 1)); break;
          case 'DEC': rmw((v) => nz(v - 1)); break;
          case 'INX': X = nz(X + 1); break;
          case 'INY': Y = nz(Y + 1); break;
          case 'DEX': X = nz(X - 1); break;
          case 'DEY': Y = nz(Y - 1); break;
          case 'TAX': X = nz(A); break;
          case 'TXA': A = nz(X); break;
          case 'TAY': Y = nz(A); break;
          case 'TYA': A = nz(Y); break;
          case 'TSX': X = nz(S); break;
          case 'TXS': S = X; break;
          case 'PHA': push(A); break;
          case 'PLA': A = nz(pull()); break;
          case 'PHP': push(getP(1)); break;
          case 'PLP': setP(pull()); break;
          case 'CLC': C = 0; break;
          case 'SEC': C = 1; break;
          case 'CLI': I = 0; break;
          case 'SEI': I = 1; break;
          case 'CLV': V = 0; break;
          case 'CLD': D = 0; break;
          case 'SED': D = 1; break;
          case 'BPL': if (!N) PC = addr; break;
          case 'BMI': if (N) PC = addr; break;
          case 'BVC': if (!V) PC = addr; break;
          case 'BVS': if (V) PC = addr; break;
          case 'BCC': if (!C) PC = addr; break;
          case 'BCS': if (C) PC = addr; break;
          case 'BNE': if (!Z) PC = addr; break;
          case 'BEQ': if (Z) PC = addr; break;
          case 'JMP': PC = addr; break;
          case 'JSR': { const r = (PC - 1) & 0xFFFF; push(r >> 8); push(r); PC = addr; break; }
          case 'RTS': { const lo = pull(), hi = pull(); PC = (((hi << 8) | lo) + 1) & 0xFFFF; break; }
          case 'RTI': { setP(pull()); const lo = pull(), hi = pull(); PC = (hi << 8) | lo; break; }
          case 'BRK': return false;                    // a lejátszókban nem fordul elő: hiba
          case 'NOP': break;
          case 'LAX': A = X = nz(ld()); break;
          case 'SAX': write(addr, A & X); break;
          case 'DCP': { const v = (ld() - 1) & 0xFF; write(addr, v); cmp(A, v); break; }
          case 'ISC': { const v = (ld() + 1) & 0xFF; write(addr, v); sbc(v); break; }
          case 'SLO': { let v = ld(); C = v >> 7; v = (v << 1) & 0xFF; write(addr, v); A = nz(A | v); break; }
          case 'RLA': { let v = ld(); const c = C; C = v >> 7; v = ((v << 1) | c) & 0xFF; write(addr, v); A = nz(A & v); break; }
          case 'SRE': { let v = ld(); C = v & 1; v >>= 1; write(addr, v); A = nz(A ^ v); break; }
          case 'RRA': { let v = ld(); const c = C; C = v & 1; v = (v >> 1) | (c << 7); write(addr, v); adc(v); break; }
          case 'ANC': A = nz(A & ld()); C = N; break;
          case 'ALR': A &= ld(); C = A & 1; A = nz(A >> 1); break;
          case 'ARR': A &= ld(); A = nz((A >> 1) | (C << 7)); C = (A >> 6) & 1; V = ((A >> 6) ^ (A >> 5)) & 1; break;
          case 'AXS': { const v = (A & X) - ld(); C = v >= 0 ? 1 : 0; X = nz(v); break; }
          default: return false;
        }
      }
      return false;                                  // túl hosszú (végtelen ciklus?)
    }
    // rutin hívása: JSR-ként (rts) vagy megszakításként (rti), visszatérés a SENTINEL-re
    function call(addr, a, rti, stopAt, maxSteps) {
      const SENT = 0xFFF0;
      if (rti) { push(SENT >> 8); push(SENT & 0xFF); push(getP(0)); I = 1; }
      else { push((SENT - 1) >> 8); push((SENT - 1) & 0xFF); }
      A = a & 0xFF; X = 0; Y = 0;
      PC = addr;
      const stop = new Set(stopAt); stop.add(SENT);
      const ok = run(stop, maxSteps);
      if (ok && PC !== SENT) S = 0xFF;               // a KERNAL IT-végére ugrott: a verem eldobva
      return ok;
    }
    return { call, get S() { return S; }, set S(v) { S = v; } };
  }

  // ---- SID ADSR (közelítés): ms-ban a felfutás, a lecsengés / elengedés 3x ennyi --------
  const ATTACK_MS = [2, 8, 16, 24, 38, 56, 68, 80, 100, 250, 500, 800, 1000, 3000, 5000, 8000];

  // ---- a SID ADSR-je burkológörbeként (a midiplay envelope.txt formátumában) ------------
  // képkocka = 1/50 mp (a többszólamú lejátszó tickje); a lecsengés és az elengedés a SID-en
  // exponenciális jellegű: három szakaszból rakjuk össze (gyorsan indul, lassan fut ki)
  const EXP_SHAPE = [[0.15, 0.5], [0.45, 0.8], [1, 1]];
  function envSegs(from, to, frames, mark) {
    const out = [];
    let prevT = 0, lev = from;
    const pts = frames <= 3 ? [[1, 1]] : EXP_SHAPE;
    for (const [ft, fl] of pts) {
      let len = Math.round(frames * ft) - prevT;
      const target = Math.round(from + (to - from) * fl);
      prevT += len;
      if (len <= 0 && target === lev) continue;
      while (len > 255) { const mid = Math.round(lev + (target - lev) * 255 / len); out.push([255, mid]); lev = mid; len -= 255; }
      out.push([Math.max(0, len), target]); lev = target;
    }
    if (!out.length) out.push([0, to]);
    if (mark) { out[0][0] = Math.max(1, out[0][0]); out[0].push(mark); }    // (a jelölt szakasz nem lehet 0 hosszú)
    return out;
  }
  const ms2f = (ms) => Math.round(ms / 20);
  // adsr = (AD << 8) | SR
  function adsrEnvelope(prog, adsr, legato, comment) {
    const a = (adsr >> 12) & 15, d = (adsr >> 8) & 15, s = (adsr >> 4) & 15, r = adsr & 15;
    const sus = Math.round(s * 63 / 15), rel = Math.min(250, ms2f(3 * ATTACK_MS[r])), dec = ms2f(3 * ATTACK_MS[d]);
    let lines = [];
    if (legato) lines.push([0, 63]);               // kötött (kapu nélküli) hangváltás: a már szóló szinten folytatódik
    else {
      const att = ms2f(ATTACK_MS[a]);
      lines.push([0, att ? 0 : 63]);
      if (att) lines.push(...envSegs(0, 63, att));
      if (sus < 63) lines.push(...envSegs(63, sus, dec));
    }
    // a kapu a kitartás előtt is elengedhető: ha az elengedés hosszabb, mint a lecsengés,
    // a görbe végigfut (R jel), különben elhallgat (S jel)
    const top = legato ? 63 : sus;
    lines.push(...envSegs(top, 0, rel, !legato && sus < 63 && rel >= dec ? 'R' : 'S'));
    const flag = '';
    const txt = lines.map(([n, v, m]) => (m || ' ') + ' ' + String(n).padStart(3) + ', ' + String(v).padStart(2) + ', ' + String(v).padStart(2) + ', 0, 0;');
    return prog + flag + ' {' + ' '.repeat(Math.max(1, 38 - String(prog).length - flag.length)) + '# ' + comment + '\n' + txt.join('\n') + '\n}\n';
  }
  const adsrName = (x) => 'A=' + ((x >> 12) & 15) + ' D=' + ((x >> 8) & 15) + ' S=' + ((x >> 4) & 15) + ' R=' + (x & 15);

  // fő függvény: bytes (SID) -> {midi: Uint8Array, info, waves: {csatorna (1-based): hullámforma}, warnings}
  function sidToMidi(bytes, opts) {
    opts = opts || {};
    const sid = parseSid(bytes);
    const song = Math.min(sid.songs, Math.max(1, opts.song || sid.start));
    const seconds = Math.max(5, Math.min(900, opts.seconds || 180));
    const useEnv = opts.envelopes !== false;           // a SID ADSR-je burkológörbeként (hangszerenként)
    const envProgs = new Map();                        // kulcs ('A' + adsr, 'L' + R) -> program
    const POOL = [...Array(48).keys()].map((i) => 80 + i).concat([...Array(80).keys()]);
    const progFor = (key) => { if (!envProgs.has(key)) envProgs.set(key, POOL[envProgs.size % 128]); return envProgs.get(key); };
    const chProg = [-1, -1, -1];
    const setProg = (k, pg, f) => { if (chProg[k] !== pg) { ctrl.push([f, 'prog', k, pg, 0]); chProg[k] = pg; } };
    // burkolóval egy kapunyitás = egy hang, a szólamon belüli hangmagasság-váltás (arpeggio,
    // vibrato, csúszás, az elengedés alatt is) hajlítás ±24 félhangon belül: így a görbe nem indul újra
    const BEND_RANGE = useEnv ? 24 : 2;
    const warnings = [];
    const clockHz = sid.ntsc ? 1022727 : 985248;
    const ram = new Uint8Array(65536);
    if (sid.load + sid.data.length > 0x10000) throw new Error('hibás SID: a program túllóg a memórián');
    ram.set(sid.data, sid.load);
    ram[0] = 0x2F; ram[1] = 0x37;                     // a C64 bekapcsolás utáni lapozása (BASIC, KERNAL, I/O)
    const sidRegs = new Uint8Array(32);
    let log = [];                                     // a képkocka SID-írásai: [reg, érték]
    let raster = 0, rnd = 0x1234, cia = [0, 0], env3 = 0;
    const cia2 = { lo: 0xFF, hi: 0xFF, icr: 0, cra: 0 };   // a 2. CIA A időzítője: NMI (digi, gyors lejátszók)
    const read = (a) => {
      if (a >= 0xD400 && a < 0xD800) {
        const r = a & 0x1F;
        if (r === 0x1B) { rnd = (rnd * 1103515245 + 12345) & 0x7FFFFFFF; return (rnd >> 16) & 0xFF; }   // 3. oszcillátor
        if (r === 0x1C) return env3 | 0;
        return sidRegs[r];
      }
      if (a === 0xD012) { raster = (raster + 7) % 312; return raster & 0xFF; }
      if (a === 0xD011) return (raster >> 1) & 0x80 | 0x1B;
      if (a === 0xD019) return 0x81;                // a VIC-megszakítás jött (raszter): a kezelő ne hagyja ki
      if (a === 0xDC0D || a === 0xDD0D) return 0x81; // a CIA A időzítője jött
      if (a === 0xDC04) return cia[0];
      if (a === 0xDC05) return cia[1];
      return ram[a];
    };
    const write = (a, v) => {
      v &= 0xFF;
      if (a >= 0xD400 && a < 0xD800) { const r = a & 0x1F; sidRegs[r] = v; log.push([r, v]); return; }
      if (a === 0xDC04) cia[0] = v; else if (a === 0xDC05) cia[1] = v;
      else if (a === 0xDD04) cia2.lo = v; else if (a === 0xDD05) cia2.hi = v;
      else if (a === 0xDD0D) { if (v & 0x80) cia2.icr |= v & 0x7F; else cia2.icr &= ~v; }
      else if (a === 0xDD0E) cia2.cra = v;
      ram[a] = v;
    };
    const cpu = CPU(read, write);
    // a KERNAL IT-végei (ha a $0314-es kezelő oda ugrik): ott megállunk
    const KERNAL_EXIT = [0xEA31, 0xEA81, 0xEA7E, 0xFEBC];
    const MAX = 2000000;
    // (RSID: az init a megszakítás beállítása után gyakran nem tér vissza, végtelen ciklusban vár)
    if (!cpu.call(sid.init || sid.load, song - 1, false, KERNAL_EXIT, sid.type === 'RSID' ? MAX : 20 * MAX) && sid.type !== 'RSID')
      warnings.push('az init rutin nem tért vissza rendben');
    // a lejátszás üteme: 50 Hz (PAL VBI), vagy a CIA időzítője
    let rate = sid.ntsc ? 60 : 50;
    const ciaSpeed = sid.type === 'PSID' && song <= 32 && ((sid.speed >>> (song - 1)) & 1);
    if (ciaSpeed) {
      const t = cia[0] | (cia[1] << 8);
      rate = t > 0 ? clockHz / (t + 1) : 60;
    }
    let playAddr = sid.play, viaIrq = false;
    if (!playAddr) {                                  // a lejátszó saját IT-kezelőt telepített
      viaIrq = true;
      const kernalOn = (ram[1] & 3) >= 2;
      playAddr = kernalOn ? (ram[0x314] | (ram[0x315] << 8)) : (ram[0xFFFE] | (ram[0xFFFF] << 8));
      if (!playAddr) throw new Error(sid.type === 'RSID' ? 'ez az RSID-zene nem állít be lejátszó megszakítást, amit az egyszerűsített C64-emuláció követni tud (teljes C64-emuláció kellene)' : 'nincs lejátszó rutin (a play cím 0, és a zene nem állít be megszakítást)');
      if (sid.type === 'RSID') warnings.push('RSID: a lejátszó a saját megszakításával fut, közelítve (egyes zenék hibásan szólnak)');
      if (cia[0] | cia[1]) rate = clockHz / (((cia[1] << 8) | cia[0]) + 1);
    }
    rate = Math.max(10, Math.min(400, rate));
    // NMI a 2. CIA időzítőjéről (ha az init bekapcsolta): képkockánként annyi hívás, ahány a C64-en
    let nmiAddr = 0, nmiPerFrame = 0;
    if ((cia2.icr & 1) && (cia2.cra & 1)) {
      const kernalOn = (ram[1] & 3) >= 2;
      nmiAddr = kernalOn ? (ram[0x318] | (ram[0x319] << 8)) : (ram[0xFFFA] | (ram[0xFFFB] << 8));
      const period = ((cia2.hi << 8) | cia2.lo) + 1;
      nmiPerFrame = nmiAddr ? Math.min(600, Math.round(clockHz / rate / period)) : 0;
      if (nmiPerFrame) warnings.push('a zene ' + Math.round(clockHz / period) + ' Hz-es NMI-megszakítást is használ: közelítve emulálva');
    }
    const frames = Math.round(seconds * rate);

    // MIDI: 120 BPM, a negyed = rate / 2 tick, így 1 képkocka = 1 tick
    const division = Math.max(1, Math.round(rate / 2));
    const tempo = Math.round(division / rate * 1e6);
    const notes = [], ctrl = [[0, 'tempo', 0, tempo, 0]];
    const names = {};
    for (let ch = 0; ch < 3; ch++) {
      ctrl.push([0, 'cc', ch, 101, 0], [0, 'cc', ch, 100, 0], [0, 'cc', ch, 6, BEND_RANGE], [0, 'cc', ch, 38, 0]);   // hajlítás: ±2 (±24) félhang
    }
    // szólamállapot
    const V = [0, 1, 2].map(() => ({ gate: 0, phase: 'R', cur: null, drum: false, drumAt: -99, lastBend: 8192, waves: {}, pws: [], adsrUse: {} }));
    const level = (v) => v.envv / 255;
    for (const v of V) v.envv = 0;
    let silentFrames = 0, everSound = false, lastFrame = frames, volWrites = 0, playedFrames = 0;
    const dt = 1000 / rate;
    const endNote = (v, t) => { if (v.cur) { v.cur.d = Math.max(1, t - v.cur.t); v.cur = null; } };
    const bendTo = (v, k, f, dev) => {
      const pb = Math.max(0, Math.min(16383, Math.round(8192 + dev * 8192 / BEND_RANGE)));
      if (Math.abs(pb - v.lastBend) > 40) { ctrl.push([f, 'pb', k, pb & 0x7F, pb >> 7]); v.lastBend = pb; }
    };
    const vel127 = (x) => Math.max(1, Math.min(127, Math.round(127 * x)));
    // egy szólam egy képkockája burkolós módban
    function envVoice(k, v, f, s) {
      const noise = (s.wave & 8) !== 0;
      const sounding = s.wave && !s.test && s.freqReg > 0 && (s.gate && v.phase === 'A' || s.amp > 0.03);
      const cur = v.cur;
      if (cur && cur.isDrum) {                       // dob: a zaj és a közvetlenül utána jövő söprés, legfeljebb 0,3 mp
        if (sounding && !(s.rising && f > cur.t) && (noise || f - v.drumAt <= 6) && f - cur.t < Math.round(rate * 0.3)) {
          if (noise) v.drumAt = f;
          return;
        }
        endNote(v, f);
      }
      if (!sounding) { endNote(v, f); v.trk = null; return; }
      // zaj a kapu indításakor (vagy hang nélkül): dob; egy szóló hang közbeni zaja (pl. a hang eleje) nem
      if (noise && (s.rising || !v.trk)) {
        endNote(v, f);
        v.trk = null; v.drumAt = f;
        v.cur = { ch: 9, n: s.hz < 250 ? 36 : (s.hz < 1600 ? 38 : 42), t: f, d: 1, v: vel127(s.amp), isDrum: true };
        notes.push(v.cur);
        return;
      }
      if (!s.gate && v.cur) endNote(v, f);           // a hang a kapuig tart, az elengedés a görbéé
      if (noise) return;                             // (a zaj frekvenciája nem hangmagasság)
      const mf = 69 + 12 * Math.log2(s.hz / 440);
      if (!(mf > 0 && mf < 128)) { endNote(v, f); v.trk = null; return; }
      const wname = (s.wave & 4) ? 'pulse' : (s.wave & 2) ? 'saw' : 'triangle';
      v.waves[wname] = (v.waves[wname] || 0) + 1;
      if (s.wave & 4) v.pws.push(s.pw / 4096);
      const legato = v.trk && s.gate && Math.abs(mf - v.trk.base) > BEND_RANGE - 0.5;
      if (s.gate && (s.rising || !v.trk || legato)) {
        endNote(v, f);
        const n = Math.round(mf);
        let vel = s.amp;
        if (s.rising) {                              // a kapu indítja: a teljes ADSR-görbe, a hangerő a fő hangerő
          const adsr = (s.ad << 8) | s.sr;
          setProg(k, progFor('A' + adsr), f);
          vel = s.vol || 1;
          v.adsrUse[adsr] = (v.adsrUse[adsr] || 0) + 1;
        } else setProg(k, progFor('L' + (s.sr & 15)), f);   // kötött hangváltás: onnan, ahol a burkoló tart
        v.cur = { ch: k, n, t: f, d: 1, v: vel127(vel) };
        notes.push(v.cur);
        v.trk = { base: n };
      }
      if (v.trk && Math.abs(mf - v.trk.base) <= BEND_RANGE - 0.5) bendTo(v, k, f, mf - v.trk.base);
    }
    for (let f = 0; f < frames; f++) {
      log = [];
      let ok = viaIrq ? cpu.call(playAddr, 0, true, KERNAL_EXIT, MAX) : cpu.call(playAddr, 0, false, KERNAL_EXIT, MAX);
      for (let k = 0; ok && k < nmiPerFrame; k++) ok = cpu.call(nmiAddr, 0, true, KERNAL_EXIT, MAX / 10);
      if (!ok) { warnings.push('a lejátszó rutin a ' + (f + 1) + '. képkockánál elakadt: itt a dal vége'); lastFrame = f; break; }
      // a kapu változásai a képkocka írásai szerint (a gyors ki-be kapcsolás is újraindít)
      const rising = [false, false, false], gateNow = V.map((v) => v.gate);
      for (const [r, val] of log) {
        if (r < 21 && r % 7 === 4) {
          const k = (r / 7) | 0, g = val & 1;
          if (g && !gateNow[k]) rising[k] = true;
          gateNow[k] = g;
        }
      }
      for (const [r] of log) if (r === 0x18) volWrites++;
      playedFrames++;
      const vol = (sidRegs[0x18] & 15) / 15;
      let anySound = false;
      for (let k = 0; k < 3; k++) {
        const v = V[k], b = k * 7;
        const ctl = sidRegs[b + 4], ad = sidRegs[b + 5], sr = sidRegs[b + 6];
        const freqReg = sidRegs[b] | (sidRegs[b + 1] << 8);
        const pw = (sidRegs[b + 2] | (sidRegs[b + 3] << 8)) & 0xFFF;
        // burkoló
        if (rising[k]) v.phase = 'A';
        if (!gateNow[k] && v.gate) v.phase = 'R';
        if (!gateNow[k] && !v.gate && v.phase !== 'R') v.phase = 'R';
        v.gate = gateNow[k];
        const sus = (sr >> 4) * 17;
        if (v.phase === 'A') { v.envv += 255 * dt / ATTACK_MS[ad >> 4]; if (v.envv >= 255) { v.envv = 255; v.phase = 'D'; } }
        else if (v.phase === 'D') { v.envv -= 255 * dt / (3 * ATTACK_MS[ad & 15]); if (v.envv <= sus) { v.envv = sus; v.phase = 'S'; } }
        else if (v.phase === 'S') { if (v.envv > sus) v.envv = sus; }
        else { v.envv -= 255 * dt / (3 * ATTACK_MS[sr & 15]); if (v.envv < 0) v.envv = 0; }
        const wave = ctl >> 4, test = ctl & 8;
        const amp = (wave && !test) ? level(v) * (vol || 1) : 0;
        const audible = amp > 0.06 && freqReg > 0;
        const hz = freqReg * clockHz / 16777216;
        if (audible) anySound = true;
        if (useEnv) {
          envVoice(k, v, f, { wave, test, freqReg, hz, amp, pw, ad, sr, vol, rising: rising[k], gate: gateNow[k] });
          continue;
        }
        // dob: hallható zaj (akár a lecsengésben, kapu nélkül is); a közvetlenül utána
        // jövő néhány képkocka (a dobok hangmagasság-söprése) is a dobhoz tartozik
        if ((wave & 8) && audible) {
          if (!v.drum || (v.cur && !v.cur.isDrum) || f - v.drumAt > 1) endNote(v, f);
          v.drum = true; v.drumAt = f;
        } else if (v.drum && (f - v.drumAt > 6 || (rising[k] && f - v.drumAt > 1))) {
          v.drum = false;
          if (v.cur && v.cur.isDrum) endNote(v, f);
        }
        if (v.drum) {
          if (v.cur && !v.cur.isDrum) endNote(v, f);
          if (audible && !v.cur) {
            const dn = hz < 250 ? 36 : (hz < 1600 ? 38 : 42);    // a zaj magassága szerint: lábdob, pergő, cin
            v.cur = { ch: 9, n: dn, t: f, d: 1, v: Math.max(1, Math.min(127, Math.round(127 * amp))), isDrum: true };
            notes.push(v.cur);
          }
          if (v.cur && (!audible || f - v.cur.t >= Math.round(rate * 0.3))) endNote(v, f);
          continue;
        }
        if (!audible) { endNote(v, f); continue; }
        const mf = 69 + 12 * Math.log2(hz / 440);
        if (!(mf > 0 && mf < 128)) { endNote(v, f); continue; }
        // statisztika a hullámformához
        const wname = (wave & 4) ? 'pulse' : (wave & 2) ? 'saw' : (wave & 1) ? 'triangle' : 'noise';
        v.waves[wname] = (v.waves[wname] || 0) + 1;
        if (wave & 4) v.pws.push(pw / 4096);
        const cur = v.cur;
        if (!cur || rising[k] || Math.abs(mf - cur.center) > 0.6 || cur.isDrum) {
          endNote(v, f);
          const n = Math.round(mf);
          v.cur = { ch: k, n, t: f, d: 1, v: Math.max(1, Math.min(127, Math.round(127 * amp))), center: n, peak: amp };
          notes.push(v.cur);
          if (v.lastBend !== 8192) { ctrl.push([f, 'pb', k, 0, 64]); v.lastBend = 8192; }
        } else if (f - cur.t < 4 && amp > cur.peak) {   // a felfutás csúcsa: az erősség
          cur.peak = amp;
          cur.v = Math.max(1, Math.min(127, Math.round(127 * amp)));
        }
        // finom eltérés (vibrato, csúszás): hajlítás, ±2 félhang = ±8192
        bendTo(v, k, f, mf - v.cur.center);
      }
      env3 = V[2].envv;
      if (anySound) { everSound = true; silentFrames = 0; }
      else if (everSound && ++silentFrames > rate * 5) { lastFrame = f; break; }    // 5 mp csend: vége
    }
    for (const v of V) endNote(v, lastFrame);
    // digi: a hangerő-regiszterbe (D418) írt minták; ezt hangjegyként nem lehet átvenni
    if (playedFrames && volWrites / playedFrames > 8)
      warnings.push('a zene mintavételezett hangot (digi) is játszik a SID hangerő-regiszterén, ez a MIDI-ből és a TVC-n kimarad; az átalakítás csak a hangjegyes részt adja');
    if (everSound && lastFrame < frames && silentFrames > rate * 5)
      warnings.push('a zene ' + Math.round(lastFrame / rate) + ' mp-nél véget ért (utána 5 mp csend), ezért nem lett hosszabb');
    for (const nt of notes) { delete nt.center; delete nt.peak; delete nt.isDrum; }
    // hangszerek a hullámformából; a csatornák javasolt TVC-hullámformája
    const waves = {};
    const GMP = { triangle: 79, saw: 81, pulse: 80, square: 80, pulse12: 80, noise: 0 };
    for (let k = 0; k < 3; k++) {
      const v = V[k];
      const top = Object.entries(v.waves).sort((a, b) => b[1] - a[1])[0];
      let w = top ? top[0] : 'square';
      if (w === 'pulse') {
        const pws = v.pws.sort((a, b) => a - b);
        const med = pws.length ? pws[pws.length >> 1] : 0.5;
        const duty = Math.min(med, 1 - med);
        w = duty > 0.37 ? 'square' : (duty > 0.18 ? 'pulse' : 'pulse12');
      }
      if (w === 'noise') w = 'square';
      waves[k + 1] = w;
      names[k] = 'SID ' + (k + 1) + '. szólam';
      if (!useEnv) ctrl.push([0, 'prog', k, GMP[w] || 80, 0]);
    }
    // a burkológörbék (a használt ADSR-ek), és szólamonként a leggyakoribb
    let envelopes = null;
    const chEnv = {};
    if (useEnv && envProgs.size) {
      const parts = ['# a SID-zene ADSR-burkolói (' + [sid.name, sid.author].filter(Boolean).join(' / ') + '), a sid2midi.js közelítése;',
        '# kötött = kapu nélküli hangváltás (pl. arpeggio): a már szóló szinten folytatódik', ''];
      for (const [key, pg] of [...envProgs].sort((a, b) => a[1] - b[1])) {
        const legato = key[0] === 'L', x = +key.slice(1);
        parts.push(adsrEnvelope(pg, legato ? x : x, legato, legato ? 'kötött, R=' + x : 'SID ' + adsrName(x)));
      }
      envelopes = { name: 'sid-adsr.txt', text: parts.join('\n') };
      for (let k = 0; k < 3; k++) {
        const top = Object.entries(V[k].adsrUse).sort((a, b) => b[1] - a[1])[0];
        if (top) chEnv[k + 1] = adsrName(+top[0]) + (Object.keys(V[k].adsrUse).length > 1 ? ' (+' + (Object.keys(V[k].adsrUse).length - 1) + ' más)' : '');
      }
    }
    if (notes.some((n) => n.ch === 9)) names[9] = 'SID dob (zaj)';
    const midi = M.writeMidi({ division, notes, ctrl, names });
    return {
      midi, warnings, waves, envelopes, chEnv,
      info: { name: sid.name, author: sid.author, released: sid.released, songs: sid.songs, song, start: sid.start,
        rate, seconds: lastFrame / rate, type: sid.type, notes: notes.length },
    };
  }

  const api = { parseSid, sidToMidi, CPU, md5, sidMd5Old, parseSongLengths, lookupLength };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TvcSid = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
