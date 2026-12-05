/* Lightweight offline QR Code (ISO/IEC 18004 Model 2, ECC-M, Versions 1-10) + UTF-8 Store ZIP Builder.
 * Zero external dependencies — works over file:// offline without CORS or CDN issues. */
(function (root) {
  'use strict';

  // =========================================================================
  // 1. PURE-JS QR CODE ENCODER (Model 2, Byte mode, ECC Level M, Ver 1..10)
  // =========================================================================
  const QR_SPEC_M = [
    null,
    // [totalCodewords, eccPerBlock, numBlocks, alignCenters]
    [26, 10, 1, []],                 // v1  (21x21) cap 14B
    [44, 16, 1, [6, 18]],            // v2  (25x25) cap 26B
    [70, 26, 1, [6, 22]],            // v3  (29x29) cap 42B
    [100, 18, 2, [6, 26]],           // v4  (33x33) cap 62B
    [134, 24, 2, [6, 30]],           // v5  (37x37) cap 84B
    [172, 16, 4, [6, 34]],           // v6  (41x41) cap 106B
    [196, 18, 4, [6, 22, 38]],       // v7  (45x45) cap 122B
    [242, 22, 4, [6, 24, 42]],       // v8  (49x49) cap 152B
    [292, 22, 5, [6, 26, 46]],       // v9  (53x53) cap 180B
    [346, 26, 5, [6, 28, 50]],       // v10 (57x57) cap 213B
  ];

  // GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
  function gfMul(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11D);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }

  function rsGenerator(degree) {
    let poly = new Uint8Array(degree);
    poly[degree - 1] = 1;
    let rootVal = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < degree; j++) {
        poly[j] = gfMul(poly[j], rootVal);
        if (j + 1 < degree) poly[j] ^= poly[j + 1];
      }
      rootVal = gfMul(rootVal, 0x02);
    }
    return poly;
  }

  function rsRemainder(data, gen) {
    const deg = gen.length;
    const rem = new Uint8Array(deg);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < deg - 1; j++) rem[j] = rem[j + 1];
      rem[deg - 1] = 0;
      for (let j = 0; j < deg; j++) rem[j] ^= gfMul(gen[j], factor);
    }
    return rem;
  }

  function toUtf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
      else out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
    }
    return new Uint8Array(out);
  }

  function encodeQr(text) {
    const bytes = toUtf8Bytes(String(text || 'https://hackathon.sparko.cn'));
    let ver = 0;
    for (let v = 1; v < QR_SPEC_M.length; v++) {
      const [totalCw, eccPerBlk, numBlks] = QR_SPEC_M[v];
      const dataCapBytes = totalCw - eccPerBlk * numBlks;
      const ccBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + ccBits + bytes.length * 8;
      if (neededBits <= dataCapBytes * 8) {
        ver = v;
        break;
      }
    }
    if (!ver) throw new Error('QR payload too long (>213 UTF-8 bytes)');

    const [totalCw, eccPerBlk, numBlks, alignPos] = QR_SPEC_M[ver];
    const dataCwCount = totalCw - eccPerBlk * numBlks;

    // 1. Pack bit buffer (Mode 0100 Byte + char count + payload + terminator + pad bytes)
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };
    pushBits(0b0100, 4);
    pushBits(bytes.length, ver <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);
    const capBits = dataCwCount * 8;
    pushBits(0, Math.min(4, capBits - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);
    const dataCw = new Uint8Array(dataCwCount);
    let bi = 0;
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
      dataCw[bi++] = b;
    }
    let padToggle = 0;
    while (bi < dataCwCount) {
      dataCw[bi++] = padToggle === 0 ? 0xEC : 0x11;
      padToggle ^= 1;
    }

    // 2. Split into blocks + compute Reed-Solomon ECC + interleave
    const numShortBlks = numBlks - (totalCw % numBlks);
    const shortBlkLen = Math.floor(totalCw / numBlks);
    const gen = rsGenerator(eccPerBlk);
    const blocks = [];
    const eccBlocks = [];
    let offset = 0;
    for (let i = 0; i < numBlks; i++) {
      const datLen = shortBlkLen - eccPerBlk + (i < numShortBlks ? 0 : 1);
      const blk = dataCw.subarray(offset, offset + datLen);
      offset += datLen;
      blocks.push(blk);
      eccBlocks.push(rsRemainder(blk, gen));
    }
    const finalCw = [];
    const maxDataLen = shortBlkLen - eccPerBlk + (numShortBlks < numBlks ? 1 : 0);
    for (let i = 0; i < maxDataLen; i++) {
      for (let j = 0; j < numBlks; j++) {
        if (i < blocks[j].length) finalCw.push(blocks[j][i]);
      }
    }
    for (let i = 0; i < eccPerBlk; i++) {
      for (let j = 0; j < numBlks; j++) finalCw.push(eccBlocks[j][i]);
    }

    // 3. Build module grid & function patterns
    const size = ver * 4 + 17;
    const mods = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
    const setFunc = (x, y, dark) => {
      if (x >= 0 && x < size && y >= 0 && y < size) {
        mods[y][x] = dark ? 1 : 0;
        isFunc[y][x] = 1;
      }
    };

    // Timing patterns
    for (let i = 0; i < size; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Finder patterns + separators
    const drawFinder = (cx, cy) => {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFunc(cx + dx, cy + dy, dist !== 2 && dist !== 4);
        }
      }
    };
    drawFinder(3, 3);
    drawFinder(size - 4, 3);
    drawFinder(3, size - 4);

    // Alignment patterns
    for (let i = 0; i < alignPos.length; i++) {
      for (let j = 0; j < alignPos.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === alignPos.length - 1) || (i === alignPos.length - 1 && j === 0)) continue;
        const cx = alignPos[i], cy = alignPos[j];
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            setFunc(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      }
    }

    // Reserve format info + dark module
    for (let i = 0; i <= 5; i++) setFunc(8, i, false);
    setFunc(8, 7, false); setFunc(8, 8, false); setFunc(7, 8, false);
    for (let i = 9; i < 15; i++) setFunc(14 - i, 8, false);
    for (let i = 0; i < 8; i++) setFunc(size - 1 - i, 8, false);
    for (let i = 8; i < 15; i++) setFunc(8, size - 15 + i, false);
    setFunc(8, size - 8, true);

    // Version info for ver >= 7
    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
      const vbits = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = ((vbits >>> i) & 1) !== 0;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    // 4. Zigzag place codewords
    let bitIdx = 0;
    const totalBits = finalCw.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!isFunc[y][x] && bitIdx < totalBits) {
            mods[y][x] = (finalCw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
        }
      }
    }

    // 5. Try all 8 masks and pick lowest penalty score
    const maskCond = (m, x, y) => {
      switch (m) {
        case 0: return (x + y) % 2 === 0;
        case 1: return y % 2 === 0;
        case 2: return x % 3 === 0;
        case 3: return (x + y) % 3 === 0;
        case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
        case 5: return ((x * y) % 2 + (x * y) % 3) === 0;
        case 6: return (((x * y) % 2 + (x * y) % 3) % 2) === 0;
        case 7: return (((x + y) % 2 + (x * y) % 3) % 2) === 0;
      }
      return false;
    };

    const writeFormat = (grid, mask) => {
      // ECC Level M format indicator bits = 00
      const data = (0b00 << 3) | mask;
      let rem = data;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const bits15 = ((data << 10) | rem) ^ 0x5412;
      for (let i = 0; i <= 5; i++) grid[i][8] = (bits15 >>> i) & 1;
      grid[7][8] = (bits15 >>> 6) & 1;
      grid[8][8] = (bits15 >>> 7) & 1;
      grid[8][7] = (bits15 >>> 8) & 1;
      for (let i = 9; i < 15; i++) grid[8][14 - i] = (bits15 >>> i) & 1;
      for (let i = 0; i < 8; i++) grid[8][size - 1 - i] = (bits15 >>> i) & 1;
      for (let i = 8; i < 15; i++) grid[size - 15 + i][8] = (bits15 >>> i) & 1;
      grid[size - 8][8] = 1;
    };

    const penalty = (grid) => {
      let score = 0;
      // Rule 1: runs of 5+
      for (let y = 0; y < size; y++) {
        let runColor = grid[y][0], runLen = 1;
        for (let x = 1; x < size; x++) {
          if (grid[y][x] === runColor) { runLen++; if (runLen === 5) score += 3; else if (runLen > 5) score += 1; }
          else { runColor = grid[y][x]; runLen = 1; }
        }
      }
      for (let x = 0; x < size; x++) {
        let runColor = grid[0][x], runLen = 1;
        for (let y = 1; y < size; y++) {
          if (grid[y][x] === runColor) { runLen++; if (runLen === 5) score += 3; else if (runLen > 5) score += 1; }
          else { runColor = grid[y][x]; runLen = 1; }
        }
      }
      // Rule 2: 2x2 blocks
      for (let y = 0; y < size - 1; y++) {
        for (let x = 0; x < size - 1; x++) {
          const c = grid[y][x];
          if (c === grid[y][x + 1] && c === grid[y + 1][x] && c === grid[y + 1][x + 1]) score += 3;
        }
      }
      // Rule 4: balance
      let dark = 0;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) dark += grid[y][x];
      const total = size * size;
      const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
      score += Math.max(0, k) * 10;
      return score;
    };

    let bestGrid = null;
    let bestPenalty = Infinity;
    for (let m = 0; m < 8; m++) {
      const g = mods.map((row, y) => {
        const nr = new Uint8Array(size);
        for (let x = 0; x < size; x++) {
          nr[x] = isFunc[y][x] ? row[x] : (row[x] ^ (maskCond(m, x, y) ? 1 : 0));
        }
        return nr;
      });
      writeFormat(g, m);
      const p = penalty(g);
      if (p < bestPenalty) {
        bestPenalty = p;
        bestGrid = g;
      }
    }
    return { size, grid: bestGrid };
  }

  function drawQrToCanvas(ctx, text, x, y, boxSize, opts) {
    const o = Object.assign({ fg: '#0B0D14', bg: '#FFFFFF', quiet: 2 }, opts || {});
    const { size, grid } = encodeQr(text);
    const totalMods = size + o.quiet * 2;
    const cell = boxSize / totalMods;
    ctx.save();
    ctx.fillStyle = o.bg;
    ctx.fillRect(x, y, boxSize, boxSize);
    ctx.fillStyle = o.fg;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (grid[r][c]) {
          const px = x + (c + o.quiet) * cell;
          const py = y + (r + o.quiet) * cell;
          // Slight 0.35px overlap avoids subpixel hairline gaps on high-DPI export
          ctx.fillRect(px, py, cell + 0.35, cell + 0.35);
        }
      }
    }
    ctx.restore();
  }

  // =========================================================================
  // 2. PURE-JS STORE ZIP BUILDER (UTF-8 filenames, valid CRC32, instant)
  // =========================================================================
  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function buildZip(entries) {
    // entries: [{ name: string, data: Uint8Array }]
    const locals = [];
    const centrals = [];
    let offset = 0;
    const now = new Date();
    const dosTime = ((now.getHours() & 0x1F) << 11) | ((now.getMinutes() & 0x3F) << 5) | ((now.getSeconds() >> 1) & 0x1F);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7F) << 9) | (((now.getMonth() + 1) & 0x0F) << 5) | (now.getDate() & 0x1F);

    for (const entry of entries) {
      const nameBytes = toUtf8Bytes(entry.name);
      const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
      const crc = crc32(data);
      const sz = data.length;

      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034B50, true);
      lv.setUint16(4, 20, true);         // version needed
      lv.setUint16(6, 0x0800, true);     // UTF-8 flag
      lv.setUint16(8, 0, true);          // method: STORE (PNG already compressed)
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, sz, true);
      lv.setUint32(22, sz, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014B50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, sz, true);
      cv.setUint32(24, sz, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);

      locals.push(lh, data);
      centrals.push(ch);
      offset += lh.length + data.length;
    }

    const centralSize = centrals.reduce((s, a) => s + a.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054B50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const totalLen = offset + centralSize + 22;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const part of locals) { out.set(part, pos); pos += part.length; }
    for (const part of centrals) { out.set(part, pos); pos += part.length; }
    out.set(eocd, pos);
    return out;
  }

  root.GuanOuLib = { encodeQr, drawQrToCanvas, buildZip };
})(typeof window !== 'undefined' ? window : globalThis);
