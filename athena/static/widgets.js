/* Zero-CDN Declarative Interactive Widgets & Animations for Athena Course Packs */
(function () {
  "use strict";

  const { esc } = window.AthenaMath;

  function mod(n, m) {
    return ((n % m) + m) % m;
  }

  function modPow(base, exp, modulus) {
    if (modulus === 1) return 0;
    let res = 1;
    let b = mod(base, modulus);
    let e = Math.max(0, Math.trunc(exp));
    while (e > 0) {
      if (e & 1) res = (res * b) % modulus;
      b = (b * b) % modulus;
      e = Math.floor(e / 2);
    }
    return res;
  }

  function egcd(a, b) {
    const steps = [];
    let oldR = a, r = b;
    let oldS = 1, s = 0;
    let oldT = 0, t = 1;
    while (r !== 0) {
      const q = Math.floor(oldR / r);
      steps.push({ dividend: oldR, divisor: r, q, rem: oldR - q * r });
      [oldR, r] = [r, oldR - q * r];
      [oldS, s] = [s, oldS - q * s];
      [oldT, t] = [t, oldT - q * t];
    }
    return { gcd: oldR, x: oldS, y: oldT, steps };
  }

  // Pure-JS synchronous SHA-256 (FIPS 180-4) for instant offline bit-avalanche & Merkle trees
  const SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
  }

  function sha256Bytes(str) {
    const utf8 = new TextEncoder().encode(str);
    const bitLen = utf8.length * 8;
    const padLen = ((utf8.length + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(padLen);
    buf.set(utf8);
    buf[utf8.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(padLen - 4, bitLen >>> 0, false);
    view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let off = 0; off < padLen; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    [h0, h1, h2, h3, h4, h5, h6, h7].forEach((word, idx) => outView.setUint32(idx * 4, word, false));
    return out;
  }

  function bytesToHex(bytes) {
    return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  // -------------------------------------------------------------------------
  // 1. Classical Shift Wheel & Live Frequency-Analysis Histogram
  // -------------------------------------------------------------------------
  const ENG_FREQ = [
    8.2, 1.5, 2.8, 4.3, 12.7, 2.2, 2.0, 6.1, 7.0, 0.15, 0.77, 4.0, 2.4,
    6.7, 7.5, 1.9, 0.1, 6.0, 6.3, 9.1, 2.8, 0.98, 2.4, 0.15, 2.0, 0.07,
  ];

  function mountCaesarFrequency(el) {
    let shift = 3;
    let timer = null;
    const defaultText = "ATTACK AT DAWN SEND REINFORCEMENTS TO THE NORTHERN RIDGE IMMEDIATELY";

    el.innerHTML = `
      <div class="widget-shell">
        <div class="widget-top">
          <div>
            <div class="kicker">Interactive Lab · Monoalphabetic Shift &amp; Statistical Leakage</div>
            <strong>Rotating &#8484;<sub>26</sub> Cipher Ring &amp; Live Frequency Histogram</strong>
          </div>
          <div style="display:flex;gap:0.4rem">
            <button type="button" class="btn secondary small" data-act="scan">Animate Brute-Force Scan &#9654;</button>
          </div>
        </div>
        <div class="widget-cols">
          <div style="text-align:center">
            <svg viewBox="0 0 220 220" width="205" height="205" class="cipher-wheel-svg" aria-label="Caesar cipher wheel"></svg>
            <div class="mono-meta" style="margin-top:0.35rem">
              Key Shift k = <strong data-lbl="k">3</strong> (A &rarr; <strong data-lbl="map">D</strong>)
            </div>
            <input type="range" min="0" max="25" value="3" data-inp="k" style="width:190px;margin-top:0.25rem" />
          </div>
          <div style="flex:1;min-width:250px">
            <label class="mono-meta">Plaintext Sample (A–Z)</label>
            <input type="text" data-inp="pt" value="${defaultText}" style="margin:0.2rem 0 0.5rem;font-family:var(--font-mono);font-size:0.8rem" />
            <div class="mono-meta">Ciphertext: <code data-lbl="ct" style="word-break:break-all;color:var(--accent-primary)"></code></div>
            <div class="mono-meta" style="margin:0.35rem 0">Index of Coincidence: <strong data-lbl="ic">0.066</strong> (English &approx; 0.067 vs. Uniform Random &approx; 0.038)</div>
            <svg viewBox="0 0 340 105" class="svg-chart" data-svg="hist" aria-label="Letter frequency histogram"></svg>
          </div>
        </div>
      </div>`;

    const wheelSvg = el.querySelector(".cipher-wheel-svg");
    const histSvg = el.querySelector('[data-svg="hist"]');
    const kSlider = el.querySelector('[data-inp="k"]');
    const ptInput = el.querySelector('[data-inp="pt"]');

    // Build wheel rings once, rotate inner group smoothly via SVG transform
    let outerLetters = "";
    let innerLetters = "";
    for (let i = 0; i < 26; i++) {
      const ang = (i * 360) / 26 - 90;
      const rad = (ang * Math.PI) / 180;
      const ox = 110 + 88 * Math.cos(rad);
      const oy = 110 + 88 * Math.sin(rad);
      const ix = 110 + 58 * Math.cos(rad);
      const iy = 110 + 58 * Math.sin(rad);
      const ch = String.fromCharCode(65 + i);
      outerLetters += `<text x="${ox.toFixed(1)}" y="${(oy + 3.5).toFixed(1)}" text-anchor="middle" font-size="10" font-family="monospace" fill="#1e1e1c">${ch}</text>`;
      innerLetters += `<text x="${ix.toFixed(1)}" y="${(iy + 3.5).toFixed(1)}" text-anchor="middle" font-size="9.5" font-family="monospace" font-weight="700" fill="#223d66">${ch}</text>`;
    }
    wheelSvg.innerHTML = `
      <circle cx="110" cy="110" r="102" fill="#f6f3ec" stroke="#b8b1a2" stroke-width="1.2" />
      <circle cx="110" cy="110" r="73" fill="#ebe6da" stroke="#223d66" stroke-width="1.4" />
      <circle cx="110" cy="110" r="42" fill="#faf8f3" stroke="#d5cfc2" stroke-width="1" />
      ${outerLetters}
      <g class="wheel-inner-ring" style="transition:transform 0.24s ease;transform-origin:110px 110px">${innerLetters}</g>
      <text x="110" y="113" text-anchor="middle" font-size="10" font-family="monospace" fill="#57544c" class="wheel-center-lbl">+3</text>`;

    function update() {
      const cleanPt = ptInput.value.toUpperCase();
      let ct = "";
      const counts = new Array(26).fill(0);
      let total = 0;
      for (const ch of cleanPt) {
        const code = ch.charCodeAt(0) - 65;
        if (code >= 0 && code < 26) {
          const enc = mod(code + shift, 26);
          ct += String.fromCharCode(65 + enc);
          counts[enc]++;
          total++;
        } else if (ch === " ") {
          ct += " ";
        }
      }
      el.querySelector('[data-lbl="k"]').textContent = String(shift);
      el.querySelector('[data-lbl="map"]').textContent = String.fromCharCode(65 + shift);
      el.querySelector('[data-lbl="ct"]').textContent = ct.slice(0, 74) + (ct.length > 74 ? "…" : "");

      const ic =
        total > 1
          ? counts.reduce((acc, n) => acc + n * (n - 1), 0) / (total * (total - 1))
          : 0;
      el.querySelector('[data-lbl="ic"]').textContent = ic.toFixed(4);

      const deg = (-shift * 360) / 26;
      wheelSvg.querySelector(".wheel-inner-ring").style.transform = `rotate(${deg.toFixed(2)}deg)`;
      wheelSvg.querySelector(".wheel-center-lbl").textContent = `k=${shift}`;

      let bars = "";
      for (let i = 0; i < 26; i++) {
        const x = 10 + i * 12.5;
        const pct = total ? (counts[i] / total) * 100 : 0;
        const hCipher = Math.min(72, pct * 3.8);
        const hEng = Math.min(72, ENG_FREQ[i] * 3.8);
        bars += `
          <rect x="${x}" y="${84 - hEng}" width="4.5" height="${hEng}" fill="#cfc9ba" />
          <rect x="${x + 4.5}" y="${84 - hCipher}" width="4.8" height="${hCipher}" fill="#223d66" />
          <text x="${x + 4.5}" y="97" text-anchor="middle" font-size="7.5" font-family="monospace" fill="#57544c">${String.fromCharCode(65 + i)}</text>`;
      }
      histSvg.innerHTML = `
        <line x1="8" y1="84" x2="336" y2="84" stroke="#9e9788" stroke-width="1" />
        <text x="10" y="11" font-size="8.5" font-family="monospace" fill="#57544c">Grey: Standard English · Navy: Active Ciphertext (shifted peaks!)</text>
        ${bars}`;
    }

    kSlider.addEventListener("input", () => {
      shift = Number(kSlider.value);
      update();
    });
    ptInput.addEventListener("input", update);
    el.querySelector('[data-act="scan"]').addEventListener("click", (ev) => {
      if (timer) {
        clearInterval(timer);
        timer = null;
        ev.currentTarget.textContent = "Animate Brute-Force Scan ▶";
        return;
      }
      ev.currentTarget.textContent = "Pause Scan ❚❚";
      timer = setInterval(() => {
        shift = (shift + 1) % 26;
        kSlider.value = String(shift);
        update();
      }, 210);
    });
    update();
  }

  // -------------------------------------------------------------------------
  // 2. XOR One-Time Pad & Animated Two-Time-Pad Key Cancellation / Crib Drag
  // -------------------------------------------------------------------------
  function mountXorTwoTimePad(el) {
    const m1 = "SEND$10M";
    const m2 = "HOLD$99M";
    const key = [0xa7, 0x3c, 0x91, 0x5e, 0xd2, 0x18, 0x6b, 0x44];
    let stage = 0; // 0: M1^K, 1: M2^K, 2: C1^C2 = M1^M2 (Key Cancelled!)
    let cribOffset = 0;
    let crib = "SEND";

    el.innerHTML = `
      <div class="widget-shell">
        <div class="widget-top">
          <div>
            <div class="kicker">Interactive Attack Animator · C₁ &oplus; C₂ = M₁ &oplus; M₂</div>
            <strong>Two-Time Pad Key Cancellation &amp; Live Crib-Dragging</strong>
          </div>
          <div style="display:flex;gap:0.4rem;flex-wrap:wrap">
            <button type="button" class="btn secondary small" data-stage="0">1. Encrypt M₁</button>
            <button type="button" class="btn secondary small" data-stage="1">2. Reuse Key on M₂</button>
            <button type="button" class="btn small" data-stage="2">3. XOR C₁ &oplus; C₂ (Cancel Key!)</button>
          </div>
        </div>
        <div data-slot="matrix" style="margin-top:0.75rem;overflow-x:auto"></div>
        <div class="deep-dive-box" style="margin-top:0.75rem">
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:0.75rem">
            <label class="mono-meta">Guessed 4-Byte Crib:
              <input type="text" maxlength="4" value="SEND" data-inp="crib" style="width:76px;display:inline-block;font-family:var(--font-mono);margin-left:0.3rem" />
            </label>
            <label class="mono-meta">Slide Offset (0–4):
              <input type="range" min="0" max="4" value="0" data-inp="offset" style="width:120px;vertical-align:middle" />
              <strong data-lbl="off">0</strong>
            </label>
            <span class="mono-meta">Candidate Recovery on Other Message: <strong data-lbl="leak" style="color:var(--status-mastered);font-size:0.9rem"></strong></span>
          </div>
        </div>
      </div>`;

    const b1 = Array.from(m1).map((c) => c.charCodeAt(0));
    const b2 = Array.from(m2).map((c) => c.charCodeAt(0));
    const c1 = b1.map((x, i) => x ^ key[i]);
    const c2 = b2.map((x, i) => x ^ key[i]);
    const xored = c1.map((x, i) => x ^ c2[i]);

    function hexRow(label, arr, ascii, highlightKeyCancel) {
      const cells = arr
        .map(
          (v, idx) =>
            `<td style="text-align:center;font-family:var(--font-mono);font-size:0.77rem;padding:0.28rem 0.42rem;border:1px solid var(--border-hairline);background:${
              idx >= cribOffset && idx < cribOffset + 4 ? "var(--accent-soft)" : "var(--bg-canvas)"
            }"><div>${v.toString(16).toUpperCase().padStart(2, "0")}</div>${
              ascii ? `<div style="font-size:0.7rem;color:var(--ink-muted)">'${esc(String.fromCharCode(v))}'</div>` : ""
            }</td>`
        )
        .join("");
      return `<tr style="${highlightKeyCancel ? "opacity:0.35;text-decoration:line-through" : ""}"><th style="text-align:left;font-family:var(--font-mono);font-size:0.76rem;padding:0.25rem 0.5rem">${label}</th>${cells}</tr>`;
    }

    function render() {
      const slot = el.querySelector('[data-slot="matrix"]');
      let rows = "";
      if (stage === 0) {
        rows = hexRow("Plaintext M₁", b1, true, false) + hexRow("Pad Key K", key, false, false) + hexRow("Cipher C₁ = M₁⊕K", c1, false, false);
      } else if (stage === 1) {
        rows = hexRow("Plaintext M₂", b2, true, false) + hexRow("Reused Key K (!)", key, false, false) + hexRow("Cipher C₂ = M₂⊕K", c2, false, false);
      } else {
        rows =
          hexRow("Ciphertext C₁", c1, false, false) +
          hexRow("Ciphertext C₂", c2, false, false) +
          hexRow("Key K ⊕ K = 00", key, false, true) +
          hexRow("C₁⊕C₂ = M₁⊕M₂", xored, false, false);
      }
      slot.innerHTML = `<table style="border-collapse:collapse;width:100%">${rows}</table>`;

      const cribPad = crib.padEnd(4, " ");
      let rec = "";
      for (let i = 0; i < 4; i++) {
        const code = xored[cribOffset + i] ^ cribPad.charCodeAt(i);
        rec += code >= 32 && code <= 126 ? String.fromCharCode(code) : "·";
      }
      el.querySelector('[data-lbl="off"]').textContent = String(cribOffset);
      el.querySelector('[data-lbl="leak"]').textContent = `"${rec}" (at bytes ${cribOffset}..${cribOffset + 3})`;
    }

    el.querySelectorAll("[data-stage]").forEach((btn) => {
      btn.addEventListener("click", () => {
        stage = Number(btn.getAttribute("data-stage"));
        render();
      });
    });
    el.querySelector('[data-inp="offset"]').addEventListener("input", (ev) => {
      cribOffset = Number(ev.target.value);
      stage = 2;
      render();
    });
    el.querySelector('[data-inp="crib"]').addEventListener("input", (ev) => {
      crib = ev.target.value || " ";
      stage = 2;
      render();
    });
    render();
  }

  // -------------------------------------------------------------------------
  // 3. Animated Feistel Network & 64-Bit Avalanche Effect Simulator
  // -------------------------------------------------------------------------
  function feistelF(r32, roundIdx) {
    let x = (r32 ^ ((0x9e3779b9 * (roundIdx + 1)) >>> 0)) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
    return (x ^ (x >>> 16)) >>> 0;
  }

  function runFeistelRounds(L0, R0, maxRounds) {
    const trace = [{ L: L0 >>> 0, R: R0 >>> 0 }];
    let L = L0 >>> 0;
    let R = R0 >>> 0;
    for (let r = 0; r < maxRounds; r++) {
      const nextL = R;
      const nextR = (L ^ feistelF(R, r)) >>> 0;
      L = nextL;
      R = nextR;
      trace.push({ L, R });
    }
    return trace;
  }

  function popcount32(x) {
    let v = x >>> 0;
    let c = 0;
    while (v) {
      v &= v - 1;
      c++;
    }
    return c;
  }

  function mountAvalancheFeistel(el) {
    let flippedBit = 0; // 0..63
    let curRound = 4;
    let animTimer = null;
    const baseL = 0x41544845; // "ATHE"
    const baseR = 0x4e413031; // "NA01"

    el.innerHTML = `
      <div class="widget-shell">
        <div class="widget-top">
          <div>
            <div class="kicker">Animated Block-Cipher Diffusion · Strict Avalanche Criterion</div>
            <strong>8-Round Feistel Stepper &amp; 1-Bit Flip Avalanche Heatmap</strong>
          </div>
          <div style="display:flex;gap:0.4rem;flex-wrap:wrap">
            <button type="button" class="btn secondary small" data-act="step">Step Round &rarr;</button>
            <button type="button" class="btn small" data-act="play">Animate Rounds 0&rarr;8 &#9654;</button>
          </div>
        </div>
        <div class="mono-meta" style="margin:0.45rem 0">
          Click any bit in the 64-bit block below to change which single input bit is flipped (&Delta; = 1 bit at Round 0), then step rounds to watch diffusion hit ~50% (32/64 bits):
        </div>
        <div style="display:flex;align-items:center;gap:0.75rem;margin-bottom:0.5rem;flex-wrap:wrap">
          <label class="mono-meta">Inspecting Round: <strong data-lbl="rnd">4</strong> / 8
            <input type="range" min="0" max="8" value="4" data-inp="rnd" style="width:140px;vertical-align:middle;margin-left:0.35rem" />
          </label>
          <span class="metric-chip" data-lbl="hamming"></span>
        </div>
        <div data-slot="bitgrid" class="bit-avalanche-grid"></div>
        <svg viewBox="0 0 500 92" class="svg-chart" data-svg="curve" style="margin-top:0.65rem"></svg>
      </div>`;

    function render() {
      const modL = flippedBit < 32 ? (baseL ^ (1 << (31 - flippedBit))) >>> 0 : baseL;
      const modR = flippedBit >= 32 ? (baseR ^ (1 << (63 - flippedBit))) >>> 0 : baseR;
      const tA = runFeistelRounds(baseL, baseR, 8);
      const tB = runFeistelRounds(modL, modR, 8);

      const dL = (tA[curRound].L ^ tB[curRound].L) >>> 0;
      const dR = (tA[curRound].R ^ tB[curRound].R) >>> 0;
      const flippedCnt = popcount32(dL) + popcount32(dR);

      el.querySelector('[data-lbl="rnd"]').textContent = String(curRound);
      el.querySelector('[data-lbl="hamming"]').innerHTML =
        `Bits Flipped at Round ${curRound}: <strong>${flippedCnt} / 64 (${((flippedCnt / 64) * 100).toFixed(1)}%)</strong>`;

      let cells = "";
      for (let b = 0; b < 64; b++) {
        const diff = b < 32 ? (dL >>> (31 - b)) & 1 : (dR >>> (63 - b)) & 1;
        const val = b < 32 ? (tB[curRound].L >>> (31 - b)) & 1 : (tB[curRound].R >>> (63 - b)) & 1;
        const isSeed = b === flippedBit;
        cells += `<button type="button" class="bit-cell ${diff ? "flipped" : ""} ${isSeed ? "seed" : ""}" data-bit="${b}" title="Bit ${b} (click to make this the 1 flipped plaintext bit)">${val}</button>`;
      }
      const grid = el.querySelector('[data-slot="bitgrid"]');
      grid.innerHTML = cells;
      grid.querySelectorAll("[data-bit]").forEach((btn) => {
        btn.addEventListener("click", () => {
          flippedBit = Number(btn.getAttribute("data-bit"));
          render();
        });
      });

      const pts = [];
      for (let r = 0; r <= 8; r++) {
        const cnt = popcount32(tA[r].L ^ tB[r].L) + popcount32(tA[r].R ^ tB[r].R);
        const x = 35 + (r / 8) * 440;
        const y = 76 - (cnt / 64) * 60;
        pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
      const curX = 35 + (curRound / 8) * 440;
      const curY = 76 - (flippedCnt / 64) * 60;
      el.querySelector('[data-svg="curve"]').innerHTML = `
        <line x1="35" y1="46" x2="475" y2="46" stroke="#9e4718" stroke-width="1" stroke-dasharray="4 3" />
        <text x="38" y="42" font-size="9" font-family="monospace" fill="#9e4718">Ideal 50% Avalanche (32/64 bits)</text>
        <line x1="35" y1="76" x2="475" y2="76" stroke="#9e9788" stroke-width="1" />
        <polyline fill="none" stroke="#223d66" stroke-width="2.2" points="${pts.join(" ")}" />
        <circle cx="${curX.toFixed(1)}" cy="${curY.toFixed(1)}" r="4.5" fill="#9e4718" />
        <text x="35" y="88" font-size="8.5" font-family="monospace" fill="#57544c">R0 (1 bit) &rarr; R1 (half-block) &rarr; R3..R8 (~32 bits diffused)</text>`;
    }

    const slider = el.querySelector('[data-inp="rnd"]');
    slider.addEventListener("input", () => {
      curRound = Number(slider.value);
      render();
    });
    el.querySelector('[data-act="step"]').addEventListener("click", () => {
      curRound = (curRound + 1) % 9;
      slider.value = String(curRound);
      render();
    });
    el.querySelector('[data-act="play"]').addEventListener("click", (ev) => {
      if (animTimer) {
        clearInterval(animTimer);
        animTimer = null;
        ev.currentTarget.textContent = "Animate Rounds 0→8 ▶";
        return;
      }
      curRound = 0;
      slider.value = "0";
      render();
      ev.currentTarget.textContent = "Stop ❚❚";
      animTimer = setInterval(() => {
        if (curRound >= 8) {
          clearInterval(animTimer);
          animTimer = null;
          ev.currentTarget.textContent = "Animate Rounds 0→8 ▶";
          return;
        }
        curRound++;
        slider.value = String(curRound);
        render();
      }, 360);
    });
    render();
  }

  // -------------------------------------------------------------------------
  // 4. Interactive 16x16 Block-Cipher Mode Visualizer (ECB Pattern Leak vs CTR)
  // -------------------------------------------------------------------------
  const SHIELD_BITMAP = [
    "0000000000000000",
    "0011111111111100",
    "0012222222222100",
    "0012221111222100",
    "0012211001122100",
    "0012210000122100",
    "0012211111122100",
    "0012211111122100",
    "0012211001122100",
    "0001221111221000",
    "0001222222221000",
    "0000122222210000",
    "0000012222100000",
    "0000001221000000",
    "0000000110000000",
    "0000000000000000",
  ];

  function mountEcbVsCtr(el) {
    let mode = "ecb"; // "ecb" | "cbc" | "ctr"
    let nonceSeed = 0x51f2;
    const pixels = [];
    for (let r = 0; r < 16; r++) {
      for (let c = 0; c < 16; c++) {
        pixels.push(Number(SHIELD_BITMAP[r][c]));
      }
    }

    el.innerHTML = `
      <div class="widget-shell">
        <div class="widget-top">
          <div>
            <div class="kicker">Visual IND-CPA Failure Demo · Identical Blocks &rarr; Identical Ciphertexts</div>
            <strong>16&times;16 Block Grid: Electronic Codebook (ECB) Leakage vs. CBC &amp; CTR</strong>
          </div>
          <div style="display:flex;gap:0.35rem;flex-wrap:wrap">
            <button type="button" class="seg-btn active" data-mode="ecb">ECB (Broken)</button>
            <button type="button" class="seg-btn" data-mode="cbc">CBC (Random IV)</button>
            <button type="button" class="seg-btn" data-mode="ctr">CTR (Nonce+Counter)</button>
            <button type="button" class="btn secondary small" data-act="iv">New IV/Nonce &#8635;</button>
          </div>
        </div>
        <div class="widget-cols" style="align-items:center;margin-top:0.75rem">
          <div style="text-align:center">
            <div class="mono-meta" style="margin-bottom:0.3rem">Plaintext Blocks (click tiles to paint!)</div>
            <div class="pixel-grid" data-slot="pt"></div>
          </div>
          <div class="mono-meta" style="font-size:1.2rem">&rarr;</div>
          <div style="text-align:center">
            <div class="mono-meta" style="margin-bottom:0.3rem" data-lbl="ct-title">ECB Ciphertext Blocks</div>
            <div class="pixel-grid" data-slot="ct"></div>
          </div>
          <div style="flex:1;min-width:210px">
            <p class="topic-summary" data-lbl="note" style="margin:0"></p>
          </div>
        </div>
      </div>`;

    const palettePt = ["#f3f0e8", "#223d66", "#d9822b"];
    function blockPrp(val, key) {
      return feistelF(val * 0x45d9f3b + key, 3) & 0xffffff;
    }

    function render() {
      el.querySelectorAll("[data-mode]").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-mode") === mode);
      });
      const ptSlot = el.querySelector('[data-slot="pt"]');
      const ctSlot = el.querySelector('[data-slot="ct"]');

      ptSlot.innerHTML = pixels
        .map(
          (v, idx) =>
            `<button type="button" class="px-tile" data-px="${idx}" style="background:${palettePt[v]}" aria-label="Tile ${idx}"></button>`
        )
        .join("");
      ptSlot.querySelectorAll("[data-px]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.getAttribute("data-px"));
          pixels[idx] = (pixels[idx] + 1) % 3;
          render();
        });
      });

      let prevC = nonceSeed;
      const ctColors = pixels.map((v, idx) => {
        let out24;
        if (mode === "ecb") {
          // Deterministic PRP on block value alone -> identical plaintext blocks map to identical color!
          out24 = blockPrp(v + 17, 0x1234);
        } else if (mode === "cbc") {
          out24 = blockPrp((v + 17) ^ prevC, 0x1234);
          prevC = out24;
        } else {
          const ks = blockPrp(nonceSeed * 1024 + idx, 0x1234);
          out24 = ks ^ (v * 0x555555);
        }
        const hue = out24 % 360;
        const light = 36 + ((out24 >>> 9) % 34);
        return `hsl(${hue}, 44%, ${light}%)`;
      });

      ctSlot.innerHTML = ctColors.map((col) => `<span class="px-tile" style="background:${col}"></span>`).join("");
      el.querySelector('[data-lbl="ct-title"]').textContent = `${mode.toUpperCase()} Ciphertext Output`;
      el.querySelector('[data-lbl="note"]').textContent =
        mode === "ecb"
          ? "ECB encrypts each 128-bit block independently with the same key: every background block produces the exact same ciphertext block, leaking the shield silhouette immediately!"
          : mode === "cbc"
            ? "CBC XORs each plaintext block with the prior ciphertext block (seeded by a fresh random IV): identical plaintext blocks encrypt to uncorrelated pseudorandom blocks."
            : "CTR XORs each block with E_K(Nonce || Counter_i): fully parallelizable and semantically secure under CPA—as long as (Key, Nonce) is never reused!";
    }

    el.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        mode = btn.getAttribute("data-mode");
        render();
      });
    });
    el.querySelector('[data-act="iv"]').addEventListener("click", () => {
      nonceSeed = (nonceSeed * 1664525 + 1013904223) & 0xffff;
      render();
    });
    render();
  }

  // -------------------------------------------------------------------------
  // 5. Live SHA-256 Avalanche & Animated 4-Leaf Merkle Inclusion Proof Tree
  // -------------------------------------------------------------------------
  function mountHashMerkle(el) {
    const leaves = ["Pay Alice 5 BTC", "Pay Bob 2 BTC", "Mint Cert #409", "Revoke Key #12"];
    let selectedLeaf = 1;

    el.innerHTML = `
      <div class="widget-shell">
        <div class="widget-top">
          <div>
            <div class="kicker">Live FIPS 180-4 SHA-256 &amp; O(log₂ N) Authenticated Data Structure</div>
            <strong>SHA-256 Bit-Diff &amp; Interactive Merkle Inclusion Proof</strong>
          </div>
          <div style="display:flex;gap:0.35rem;flex-wrap:wrap">
            ${[0, 1, 2, 3]
              .map((i) => `<button type="button" class="seg-btn ${i === 1 ? "active" : ""}" data-leaf="${i}">Prove Leaf ${i}</button>`)
              .join("")}
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:0.45rem;margin:0.7rem 0">
          ${leaves
            .map(
              (val, i) => `
            <label class="mono-meta">Leaf ${i} Data
              <input type="text" data-leaf-inp="${i}" value="${esc(val)}" style="font-size:0.78rem;margin-top:0.15rem" />
            </label>`
            )
            .join("")}
        </div>
        <svg viewBox="0 0 600 185" class="svg-chart" data-svg="merkle" aria-label="Merkle proof tree"></svg>
        <div class="mono-meta" style="margin-top:0.45rem" data-lbl="avalanche"></div>
      </div>`;

    const baselineRoot = bytesToHex(
      (() => {
        const h = leaves.map((s) => bytesToHex(sha256Bytes("leaf:" + s)));
        const p0 = bytesToHex(sha256Bytes(h[0] + h[1]));
        const p1 = bytesToHex(sha256Bytes(h[2] + h[3]));
        return sha256Bytes(p0 + p1);
      })()
    );

    function render() {
      el.querySelectorAll("[data-leaf]").forEach((b) => {
        b.classList.toggle("active", Number(b.getAttribute("data-leaf")) === selectedLeaf);
      });

      const hLeaves = leaves.map((s) => bytesToHex(sha256Bytes("leaf:" + s)));
      const h01 = bytesToHex(sha256Bytes(hLeaves[0] + hLeaves[1]));
      const h23 = bytesToHex(sha256Bytes(hLeaves[2] + hLeaves[3]));
      const rootBytes = sha256Bytes(h01 + h23);
      const rootHex = bytesToHex(rootBytes);

      // Determine audit-path sibling nodes (yellow/amber) vs computed path (emerald)
      const sibLeaf = selectedLeaf ^ 1;
      const myParent = selectedLeaf < 2 ? 0 : 1;
      const sibParent = myParent ^ 1;

      const box = (x, y, w, label, hex, role) => {
        const fill =
          role === "target"
            ? "#e4f2ea"
            : role === "sibling"
              ? "#f7ead9"
              : role === "computed"
                ? "#e4ebf5"
                : "#faf8f3";
        const stroke =
          role === "target"
            ? "#1e6b43"
            : role === "sibling"
              ? "#9e4718"
              : role === "computed"
                ? "#223d66"
                : "#c7c0b0";
        return `
          <rect x="${x}" y="${y}" width="${w}" height="38" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="${role ? 2 : 1.1}" />
          <text x="${x + w / 2}" y="${y + 15}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#1e1e1c">${label}</text>
          <text x="${x + w / 2}" y="${y + 29}" text-anchor="middle" font-size="9" font-family="monospace" fill="#57544c">${hex.slice(0, 10)}…</text>`;
      };

      const leafXs = [16, 162, 308, 454];
      const parXs = [89, 381];

      const lines = [
        [leafXs[0] + 65, 134, parXs[0] + 65, 106, selectedLeaf < 2],
        [leafXs[1] + 65, 134, parXs[0] + 65, 106, selectedLeaf < 2],
        [leafXs[2] + 65, 134, parXs[1] + 65, 106, selectedLeaf >= 2],
        [leafXs[3] + 65, 134, parXs[1] + 65, 106, selectedLeaf >= 2],
        [parXs[0] + 65, 68, 300, 44, true],
        [parXs[1] + 65, 68, 300, 44, true],
      ]
        .map(
          ([x1, y1, x2, y2, hi]) =>
            `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${hi ? "#223d66" : "#cfc9ba"}" stroke-width="${hi ? 2 : 1.2}" />`
        )
        .join("");

      const leafBoxes = hLeaves
        .map((hx, idx) =>
          box(
            leafXs[idx],
            134,
            130,
            idx === selectedLeaf ? `★ Target L${idx}` : idx === sibLeaf ? `Proof Sibling L${idx}` : `Leaf L${idx}`,
            hx,
            idx === selectedLeaf ? "target" : idx === sibLeaf ? "sibling" : ""
          )
        )
        .join("");

      const parBoxes = [h01, h23]
        .map((hx, pIdx) =>
          box(
            parXs[pIdx],
            68,
            130,
            pIdx === sibParent ? `Proof Sibling H${pIdx ? "23" : "01"}` : `Computed H${pIdx ? "23" : "01"}`,
            hx,
            pIdx === sibParent ? "sibling" : "computed"
          )
        )
        .join("");

      const rootBox = box(210, 6, 180, "Merkle Root (32 Bytes)", rootHex, "computed");

      el.querySelector('[data-svg="merkle"]').innerHTML = `${lines}${leafBoxes}${parBoxes}${rootBox}`;

      // Compare bit difference against original baseline root if user edits any leaf!
      const baseBytes = [];
      for (let i = 0; i < 64; i += 2) baseBytes.push(parseInt(baselineRoot.slice(i, i + 2), 16));
      let bitDiff = 0;
      for (let i = 0; i < 32; i++) bitDiff += popcount32(baseBytes[i] ^ rootBytes[i]);

      el.querySelector('[data-lbl="avalanche"]').innerHTML =
        bitDiff === 0
          ? `Audit path for <strong>Leaf ${selectedLeaf}</strong> requires only <strong>2 sibling hashes</strong> (amber boxes) instead of downloading all 4 leaves. Edit any leaf text above to test tamper detection!`
          : `<strong style="color:var(--status-remedial)">Tamper Detected!</strong> Root changed to <code>${rootHex.slice(0, 16)}…</code> — <strong>${bitDiff} / 256 bits (${((bitDiff / 256) * 100).toFixed(1)}%)</strong> flipped via SHA-256 avalanche.`;
    }

    el.querySelectorAll("[data-leaf]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedLeaf = Number(btn.getAttribute("data-leaf"));
        render();
      });
    });
    el.querySelectorAll("[data-leaf-inp]").forEach((inp) => {
      inp.addEventListener("input", () => {
        leaves[Number(inp.getAttribute("data-leaf-inp"))] = inp.value;
        render();
      });
    });
    render();
  }

  // -------------------------------------------------------------------------
  // 6. Animated Modular Clock (Z_23*) & Diffie-Hellman Key Exchange
  // -------------------------------------------------------------------------
  function mountDhClock(el) {
    const p = 23;
    const g = 5;
    let a = 6;
    let b = 15;
    let hopStep = 6;
    let timer = null;

    el.innerHTML = `
      <div class="widget-shell">
        <div class="widget-top">
          <div>
            <div class="kicker">Discrete Logarithm Asymmetry in &#8484;<sub>23</sub><sup>*</sup> (p = 23, g = 5)</div>
            <strong>Modular Clock Power Hops &amp; Diffie–Hellman Shared Secret</strong>
          </div>
          <button type="button" class="btn small" data-act="anim">Animate Alice's Hops (5¹ &hellip; 5ᵃ) &#9654;</button>
        </div>
        <div class="widget-cols" style="align-items:center;margin-top:0.65rem">
          <svg viewBox="0 0 230 230" width="215" height="215" data-svg="clock" aria-label="Modular arithmetic clock"></svg>
          <div style="flex:1;min-width:250px">
            <label class="mono-meta">Alice Private Secret a = <strong data-lbl="a">6</strong>
              <input type="range" min="2" max="19" value="6" data-inp="a" style="width:100%" />
            </label>
            <label class="mono-meta" style="display:block;margin-top:0.45rem">Bob Private Secret b = <strong data-lbl="b">15</strong>
              <input type="range" min="2" max="19" value="15" data-inp="b" style="width:100%" />
            </label>
            <div class="deep-dive-box" style="margin-top:0.65rem;font-size:0.86rem" data-slot="transcript"></div>
          </div>
        </div>
      </div>`;

    function clockCoord(val) {
      // Arrange 1..22 clockwise around circle
      const idx = val - 1;
      const ang = (idx * 360) / (p - 1) - 90;
      const rad = (ang * Math.PI) / 180;
      return [115 + 88 * Math.cos(rad), 115 + 88 * Math.sin(rad)];
    }

    function render() {
      const A = modPow(g, a, p);
      const B = modPow(g, b, p);
      const sharedA = modPow(B, a, p);
      const sharedB = modPow(A, b, p);

      el.querySelector('[data-lbl="a"]').textContent = String(a);
      el.querySelector('[data-lbl="b"]').textContent = String(b);

      // Draw hops g^1 -> g^2 -> ... -> g^hopStep
      let hopLines = "";
      let prev = 1;
      for (let s = 1; s <= hopStep; s++) {
        const cur = modPow(g, s, p);
        const [x1, y1] = clockCoord(prev);
        const [x2, y2] = clockCoord(cur);
        hopLines += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#223d66" stroke-width="1.35" stroke-opacity="0.65" />`;
        prev = cur;
      }

      let nodes = "";
      for (let v = 1; v < p; v++) {
        const [cx, cy] = clockCoord(v);
        const isShared = v === sharedA;
        const isA = v === A;
        const isB = v === B;
        const fill = isShared ? "#1e6b43" : isA ? "#223d66" : isB ? "#9e4718" : "#faf8f3";
        const txtCol = isShared || isA || isB ? "#ffffff" : "#1e1e1c";
        nodes += `
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${isShared ? 12 : 9.5}" fill="${fill}" stroke="#b8b1a2" stroke-width="1" />
          <text x="${cx.toFixed(1)}" y="${(cy + 3.3).toFixed(1)}" text-anchor="middle" font-size="9" font-family="monospace" font-weight="600" fill="${txtCol}">${v}</text>`;
      }

      el.querySelector('[data-svg="clock"]').innerHTML = `
        <circle cx="115" cy="115" r="88" fill="none" stroke="#ded8ca" stroke-width="1" />
        ${hopLines}
        ${nodes}
        <text x="115" y="111" text-anchor="middle" font-size="9.5" font-family="monospace" fill="#57544c">Shared Secret</text>
        <text x="115" y="125" text-anchor="middle" font-size="13" font-family="monospace" font-weight="700" fill="#1e6b43">s = ${sharedA}</text>`;

      el.querySelector('[data-slot="transcript"]').innerHTML = `
        <div><span style="color:#223d66;font-weight:600">Alice sends public A</span> = 5<sup>${a}</sup> mod 23 = <strong>${A}</strong> (navy node)</div>
        <div><span style="color:#9e4718;font-weight:600">Bob sends public B</span> = 5<sup>${b}</sup> mod 23 = <strong>${B}</strong> (amber node)</div>
        <div style="margin-top:0.35rem;color:var(--ink-muted)">Eve intercepts (p=23, g=5, A=${A}, B=${B}) on the wire—at 2048-bit / X25519 scale, inverting g<sup>a</sup> &rarr; a is computationally infeasible.</div>
        <div style="margin-top:0.35rem;color:#1e6b43;font-weight:600">&#9733; Alice computes B<sup>a</sup> = ${B}<sup>${a}</sup> mod 23 = ${sharedA} · Bob computes A<sup>b</sup> = ${A}<sup>${b}</sup> mod 23 = ${sharedB}</div>`;
    }

    el.querySelector('[data-inp="a"]').addEventListener("input", (ev) => {
      a = Number(ev.target.value);
      hopStep = a;
      render();
    });
    el.querySelector('[data-inp="b"]').addEventListener("input", (ev) => {
      b = Number(ev.target.value);
      render();
    });
    el.querySelector('[data-act="anim"]').addEventListener("click", () => {
      if (timer) clearInterval(timer);
      hopStep = 0;
      render();
      timer = setInterval(() => {
        if (hopStep >= a) {
          clearInterval(timer);
          timer = null;
          return;
        }
        hopStep++;
        render();
      }, 260);
    });
    render();
  }

  // -------------------------------------------------------------------------
  // 7. Interactive RSA Trapdoor & Homomorphic Malleability Workbench
  // -------------------------------------------------------------------------
  function mountRsaWorkbench(el) {
    let p = 17;
    let q = 23;
    let e = 3;
    let m = 42;
    let attackFactor = 1; // 1 = normal, 2 = attacker multiplies ciphertext by 2^e mod n!

    el.innerHTML = `
      <div class="widget-shell">
        <div class="widget-top">
          <div>
            <div class="kicker">Trapdoor Permutation &amp; Why Unpadded "Textbook RSA" Is Malleable</div>
            <strong>Interactive RSA Keygen, Extended-GCD &amp; Homomorphic Forgery Lab</strong>
          </div>
          <button type="button" class="btn secondary small" data-act="forge">Tamper: Multiply Ciphertext by 2ᵉ mod n</button>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:0.55rem;margin-top:0.65rem">
          <label class="mono-meta">Prime p
            <select data-inp="p">${[11, 13, 17, 19, 23].map((v) => `<option value="${v}" ${v === 17 ? "selected" : ""}>${v}</option>`).join("")}</select>
          </label>
          <label class="mono-meta">Prime q
            <select data-inp="q">${[19, 23, 29, 31, 37].map((v) => `<option value="${v}" ${v === 23 ? "selected" : ""}>${v}</option>`).join("")}</select>
          </label>
          <label class="mono-meta">Public Exponent e
            <select data-inp="e">${[3, 5, 7, 11, 17].map((v) => `<option value="${v}" ${v === 3 ? "selected" : ""}>${v}</option>`).join("")}</select>
          </label>
          <label class="mono-meta">Message m = <strong data-lbl="m">42</strong>
            <input type="range" min="2" max="120" value="42" data-inp="m" />
          </label>
        </div>
        <div class="deep-dive-box" style="margin-top:0.7rem;font-size:0.86rem" data-slot="out"></div>
      </div>`;

    function render() {
      if (p === q) q = 29;
      const n = p * q;
      const phi = (p - 1) * (q - 1);
      const res = egcd(e, phi);
      const outSlot = el.querySelector('[data-slot="out"]');
      el.querySelector('[data-lbl="m"]').textContent = String(m);

      if (res.gcd !== 1) {
        outSlot.innerHTML = `<strong style="color:var(--status-remedial)">Invalid Exponent:</strong> gcd(e=${e}, &phi;(n)=${phi}) = ${res.gcd} &ne; 1, so e has no multiplicative inverse modulo &phi;(n)! Pick another e or prime pair.`;
        return;
      }

      const d = mod(res.x, phi);
      const cOrig = modPow(m, e, n);
      const cWire = attackFactor === 2 ? (cOrig * modPow(2, e, n)) % n : cOrig;
      const mDec = modPow(cWire, d, n);

      outSlot.innerHTML = `
        <div class="metric-strip" style="margin-top:0">
          <span class="metric-chip">Modulus n = p&middot;q = <strong>${n}</strong></span>
          <span class="metric-chip">&phi;(n) = (p&minus;1)(q&minus;1) = <strong>${phi}</strong></span>
          <span class="metric-chip">Private Key d = e<sup>&minus;1</sup> mod &phi;(n) = <strong>${d}</strong> (e&middot;d = ${e * d} &equiv; 1)</span>
        </div>
        <div>1. <strong>Encrypt:</strong> c = m<sup>e</sup> mod n = ${m}<sup>${e}</sup> mod ${n} = <strong>${cOrig}</strong></div>
        ${
          attackFactor === 2
            ? `<div style="color:var(--status-remedial);margin-top:0.3rem">2. <strong>Active Attacker Malleability (No Private Key Needed!):</strong> Attacker replaces c with c' = c &middot; 2<sup>${e}</sup> mod ${n} = <strong>${cWire}</strong>.</div>
               <div style="color:var(--status-remedial)">3. <strong>Victim Decrypts c':</strong> (c')<sup>d</sup> mod ${n} = <strong>${mDec}</strong> (= 2 &times; ${m} mod ${n})! Unpadded textbook RSA allows predictable plaintext manipulation—why real systems require <strong>RSA-OAEP / RSA-KEM</strong>.</div>`
            : `<div style="color:var(--status-mastered);margin-top:0.3rem">2. <strong>Decrypt:</strong> m' = c<sup>d</sup> mod n = ${cOrig}<sup>${d}</sup> mod ${n} = <strong>${mDec}</strong> &#10003;</div>`
        }`;
    }

    ["p", "q", "e"].forEach((k) => {
      el.querySelector(`[data-inp="${k}"]`).addEventListener("change", (ev) => {
        const val = Number(ev.target.value);
        if (k === "p") p = val;
        if (k === "q") q = val;
        if (k === "e") e = val;
        attackFactor = 1;
        render();
      });
    });
    el.querySelector('[data-inp="m"]').addEventListener("input", (ev) => {
      m = Number(ev.target.value);
      render();
    });
    el.querySelector('[data-act="forge"]').addEventListener("click", (ev) => {
      attackFactor = attackFactor === 1 ? 2 : 1;
      ev.currentTarget.textContent =
        attackFactor === 2 ? "Reset Tampering" : "Tamper: Multiply Ciphertext by 2^e mod n";
      render();
    });
    render();
  }

  // -------------------------------------------------------------------------
  // 8. Interactive Time-Exchange-Rate P(0,T) & Compounding Convexity Explorer
  // -------------------------------------------------------------------------
  function mountDiscountCurve(el) {
    let ratePct = 6.0;
    let horizon = 10;

    el.innerHTML = `
      <div class="widget-shell">
        <div class="widget-top">
          <div>
            <div class="kicker">Interactive Intuition Lab · Exchange Rate Across Time &amp; Interest-on-Interest</div>
            <strong>Why Compounding Bends P(0,T) Above Linear Decay &amp; Shrinks Present Value as m &rarr; &infin;</strong>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:0.75rem;margin:0.65rem 0">
          <label class="mono-meta">Quoted Annual Rate y = <strong data-lbl="y">6.0%</strong>
            <input type="range" min="1" max="14" step="0.5" value="6" data-inp="y" style="width:100%" />
          </label>
          <label class="mono-meta">Inspect Maturity T = <strong data-lbl="t">10 yrs</strong>
            <input type="range" min="1" max="30" step="1" value="10" data-inp="t" style="width:100%" />
          </label>
        </div>
        <svg viewBox="0 0 560 175" class="svg-chart" data-svg="df" aria-label="Discount factor curves by compounding frequency"></svg>
        <div class="metric-strip" data-slot="readout" style="margin-bottom:0"></div>
      </div>`;

    function render() {
      const y = ratePct / 100;
      el.querySelector('[data-lbl="y"]').textContent = `${ratePct.toFixed(1)}%`;
      el.querySelector('[data-lbl="t"]').textContent = `${horizon} yr${horizon === 1 ? "" : "s"}`;

      const padL = 42, padR = 18, padT = 18, padB = 26;
      const W = 560, H = 175;
      const xOf = (t) => padL + (t / 30) * (W - padL - padR);
      const yOf = (p) => H - padB - Math.max(0, Math.min(1.02, p)) * (H - padT - padB);

      const poly = (fn) => {
        const pts = [];
        for (let t = 0; t <= 30; t += 0.5) {
          pts.push(`${xOf(t).toFixed(1)},${yOf(fn(t)).toFixed(1)}`);
        }
        return pts.join(" ");
      };

      const pAnn = (t) => Math.pow(1 + y, -t);
      const pSemi = (t) => Math.pow(1 + y / 2, -2 * t);
      const pCont = (t) => Math.exp(-y * t);
      const pLin = (t) => Math.max(0, 1 - y * t);

      const tx = xOf(horizon).toFixed(1);
      el.querySelector('[data-svg="df"]').innerHTML = `
        <line x1="${padL}" y1="${yOf(1)}" x2="${W - padR}" y2="${yOf(1)}" stroke="#d5cfc2" stroke-width="1" stroke-dasharray="3 3" />
        <line x1="${padL}" y1="${yOf(0.5)}" x2="${W - padR}" y2="${yOf(0.5)}" stroke="#d5cfc2" stroke-width="1" stroke-dasharray="3 3" />
        <line x1="${padL}" y1="${yOf(0)}" x2="${W - padR}" y2="${yOf(0)}" stroke="#9e9788" stroke-width="1" />
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#9e9788" stroke-width="1" />
        <text x="6" y="${yOf(1) + 4}" font-size="9.5" font-family="monospace" fill="#57544c">$1.00</text>
        <text x="6" y="${yOf(0.5) + 4}" font-size="9.5" font-family="monospace" fill="#57544c">$0.50</text>
        <text x="6" y="${yOf(0) + 3}" font-size="9.5" font-family="monospace" fill="#57544c">$0.00</text>
        <polyline fill="none" stroke="#b5ada0" stroke-width="1.5" stroke-dasharray="4 4" points="${poly(pLin)}" />
        <polyline fill="none" stroke="#1e6b43" stroke-width="1.9" points="${poly(pAnn)}" />
        <polyline fill="none" stroke="#223d66" stroke-width="2.2" points="${poly(pSemi)}" />
        <polyline fill="none" stroke="#9e4718" stroke-width="2.0" stroke-dasharray="5 3" points="${poly(pCont)}" />
        <line x1="${tx}" y1="${padT}" x2="${tx}" y2="${H - padB}" stroke="#223d66" stroke-width="1" stroke-opacity="0.45" />
        <circle cx="${tx}" cy="${yOf(pAnn(horizon)).toFixed(1)}" r="3.5" fill="#1e6b43" />
        <circle cx="${tx}" cy="${yOf(pSemi(horizon)).toFixed(1)}" r="4" fill="#223d66" />
        <circle cx="${tx}" cy="${yOf(pCont(horizon)).toFixed(1)}" r="3.5" fill="#9e4718" />
        <text x="${padL + 8}" y="13" font-size="9.5" fill="#1e6b43">&#9644; Annual (m=1)</text>
        <text x="${padL + 105}" y="13" font-size="9.5" fill="#223d66">&#9644; Semi-Annual (m=2)</text>
        <text x="${padL + 225}" y="13" font-size="9.5" fill="#9e4718">--- Continuous (e⁻ʸᵀ)</text>
        <text x="${padL + 365}" y="13" font-size="9.5" fill="#7b776d">&middot;&middot;&middot; Linear Tangent (1 &minus; yT)</text>
        <text x="${W - padR - 115}" y="${H - 7}" font-size="9.5" font-family="monospace" fill="#57544c">Maturity T: 0 &rarr; 30 yrs</text>`;

      const vAnn = pAnn(horizon);
      const vSemi = pSemi(horizon);
      const vCont = pCont(horizon);
      const gapCents = ((vAnn - vCont) * 100).toFixed(2);
      el.querySelector('[data-slot="readout"]').innerHTML = `
        <span class="metric-chip">At T=${horizon}y, $100 face costs:</span>
        <span class="metric-chip" style="color:#1e6b43">m=1: <strong>$${(vAnn * 100).toFixed(2)}</strong></span>
        <span class="metric-chip" style="color:#223d66">m=2: <strong>$${(vSemi * 100).toFixed(2)}</strong></span>
        <span class="metric-chip" style="color:#9e4718">Continuous: <strong>$${(vCont * 100).toFixed(2)}</strong></span>
        <span class="metric-chip">Interest-on-interest spread (m=1 &rarr; &infin;): <strong>$${gapCents} / $100</strong></span>`;
    }

    el.querySelector('[data-inp="y"]').addEventListener("input", (ev) => {
      ratePct = Number(ev.target.value);
      render();
    });
    el.querySelector('[data-inp="t"]').addEventListener("input", (ev) => {
      horizon = Number(ev.target.value);
      render();
    });
    render();
  }

  const MOUNT_TABLE = {
    "discount-curve": mountDiscountCurve,
    "caesar-frequency": mountCaesarFrequency,
    "xor-two-time-pad": mountXorTwoTimePad,
    "avalanche-feistel": mountAvalancheFeistel,
    "ecb-vs-ctr": mountEcbVsCtr,
    "hash-merkle": mountHashMerkle,
    "dh-clock": mountDhClock,
    "rsa-workbench": mountRsaWorkbench,
  };

  function hydrateWidgets(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll("[data-athena-widget]").forEach((node) => {
      if (node.getAttribute("data-hydrated") === "1") return;
      const wType = node.getAttribute("data-athena-widget");
      const fn = MOUNT_TABLE[wType];
      if (fn) {
        node.setAttribute("data-hydrated", "1");
        fn(node);
      }
    });
  }

  window.AthenaWidgets = { hydrateWidgets };
})();
