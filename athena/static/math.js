/* Zero-CDN Markdown + LaTeX-to-W3C-MathML Core renderer */
(function () {
  "use strict";

  const SYMBOLS = {
    alpha: "\u03b1", beta: "\u03b2", gamma: "\u03b3", delta: "\u03b4",
    Delta: "\u0394", sigma: "\u03c3", Sigma: "\u03a3", lambda: "\u03bb",
    tau: "\u03c4", rho: "\u03c1", nu: "\u03bd", pi: "\u03c0",
    phi: "\u03c6", varphi: "\u03c6", epsilon: "\u03b5", varepsilon: "\u03b5", mu: "\u03bc",
    partial: "\u2202", infty: "\u221e", cdot: "\u00b7", times: "\u00d7",
    oplus: "\u2295", equiv: "\u2261", perp: "\u22a5", parallel: "\u2225",
    dots: "\u2026", ldots: "\u2026", cdots: "\u22ef",
    pm: "\u00b1", mp: "\u2213", approx: "\u2248", le: "\u2264", leq: "\u2264",
    ge: "\u2265", geq: "\u2265", neq: "\u2260", ne: "\u2260",
    to: "\u2192", rightarrow: "\u2192", leftarrow: "\u2190", gets: "\u2190",
    implies: "\u21d2", iff: "\u27fa", leadsto: "\u21dd",
    sum: "\u2211", prod: "\u220f", int: "\u222b", in: "\u2208",
    subset: "\u2282", forall: "\u2200", lfloor: "\u230a", rfloor: "\u230b"
  };

  const BLACKBOARD = {
    Z: "\u2124", F: "\ud835\udd3d", R: "\u211d", N: "\u2115", Q: "\u211a", E: "\ud835\udd3c"
  };

  function esc(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function readGroup(src, idx) {
    while (idx < src.length && src[idx] === " ") idx++;
    if (src[idx] !== "{") {
      if (src[idx] === "\\") {
        let end = idx + 1;
        while (end < src.length && /[a-zA-Z]/.test(src[end])) end++;
        return [src.slice(idx, Math.max(idx + 2, end)), Math.max(idx + 2, end)];
      }
      return [src[idx] || "", idx + 1];
    }
    let depth = 0;
    let i = idx;
    for (; i < src.length; i++) {
      if (src[i] === "\\" && i + 1 < src.length) {
        i++;
        continue;
      }
      if (src[i] === "{") depth++;
      else if (src[i] === "}") {
        depth--;
        if (depth === 0) return [src.slice(idx + 1, i), i + 1];
      }
    }
    return [src.slice(idx + 1), src.length];
  }

  function parseLatexNodes(src) {
    const nodes = [];
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch === " " || ch === "\n" || ch === "\t") {
        i++;
        continue;
      }
      let atom = "";
      if (ch === "{") {
        const [grp, next] = readGroup(src, i);
        atom = `<mrow>${parseLatexNodes(grp)}</mrow>`;
        i = next;
      } else if (ch === "\\") {
        let j = i + 1;
        if (j < src.length && !/[a-zA-Z]/.test(src[j])) {
          const sym = src[j];
          if (sym === ";" || sym === "," || sym === "!") {
            atom = "<mspace width='0.18em'/>";
          } else {
            atom = `<mo>${esc(sym)}</mo>`;
          }
          i = j + 1;
        } else {
          while (j < src.length && /[a-zA-Z]/.test(src[j])) j++;
          const cmd = src.slice(i + 1, j);
          i = j;
          if (cmd === "left" || cmd === "right" || cmd === "bigl" || cmd === "bigr") {
            continue;
          } else if (cmd === "quad") {
            atom = "<mspace width='1em'/>";
          } else if (cmd === "qquad") {
            atom = "<mspace width='1.8em'/>";
          } else if (cmd === "hat" || cmd === "bar" || cmd === "tilde") {
            const [inner, n1] = readGroup(src, i);
            const mark = cmd === "hat" ? "^" : cmd === "bar" ? "\u00af" : "~";
            atom = `<mover><mrow>${parseLatexNodes(inner)}</mrow><mo>${mark}</mo></mover>`;
            i = n1;
          } else if (cmd === "xrightarrow") {
            const [label, n1] = readGroup(src, i);
            atom = `<mover><mo stretchy="true">\u27f6</mo><mrow>${parseLatexNodes(label)}</mrow></mover>`;
            i = n1;
          } else if (cmd === "overset") {
            const [topExpr, n1] = readGroup(src, i);
            const [baseExpr, n2] = readGroup(src, n1);
            atom = `<mover><mrow>${parseLatexNodes(baseExpr)}</mrow><mrow>${parseLatexNodes(topExpr)}</mrow></mover>`;
            i = n2;
          } else if (cmd === "bmod") {
            atom = "<mspace width='0.26em'/><mo>mod</mo><mspace width='0.26em'/>";
          } else if (cmd === "pmod") {
            const [modArg, n1] = readGroup(src, i);
            atom = `<mspace width='0.45em'/><mrow><mo>(</mo><mo>mod</mo><mspace width='0.22em'/>${parseLatexNodes(modArg)}<mo>)</mo></mrow>`;
            i = n1;
          } else if (cmd === "mathbb") {
            const [bb, n1] = readGroup(src, i);
            const t = bb.trim();
            atom = `<mi>${BLACKBOARD[t] || esc(t)}</mi>`;
            i = n1;
          } else if (cmd === "mathcal" || cmd === "operatorname") {
            const [cal, n1] = readGroup(src, i);
            atom = `<mi>${esc(cal.trim())}</mi>`;
            i = n1;
          } else if (cmd === "gcd" || cmd === "Pr" || cmd === "log" || cmd === "min" || cmd === "max") {
            atom = `<mo>${cmd}</mo>`;
          } else if (cmd === "underbrace") {
            const [ubBase, n1] = readGroup(src, i);
            let n2 = n1;
            while (n2 < src.length && src[n2] === " ") n2++;
            if (src[n2] === "_") {
              const [ubSub, n3] = readGroup(src, n2 + 1);
              atom = `<munder><munder><mrow>${parseLatexNodes(ubBase)}</mrow><mo>\u23df</mo></munder><mrow>${parseLatexNodes(ubSub)}</mrow></munder>`;
              i = n3;
            } else {
              atom = `<munder><mrow>${parseLatexNodes(ubBase)}</mrow><mo>\u23df</mo></munder>`;
              i = n2;
            }
          } else if (cmd === "begin") {
            const [envName, n1] = readGroup(src, i);
            const endTag = `\\end{${envName}}`;
            const endIdx = src.indexOf(endTag, n1);
            if (endIdx !== -1 && envName === "cases") {
              const body = src.slice(n1, endIdx);
              const rows = body
                .split(/\\\\/)
                .map((r) => r.trim())
                .filter(Boolean)
                .map((rowStr) => {
                  const cols = rowStr.split("&").map((c) => `<mtd><mrow>${parseLatexNodes(c.trim())}</mrow></mtd>`).join("");
                  return `<mtr>${cols}</mtr>`;
                })
                .join("");
              atom = `<mrow><mo>{</mo><mtable columnalign="left">${rows}</mtable></mrow>`;
              i = endIdx + endTag.length;
            } else {
              i = n1;
            }
          } else if (cmd === "frac") {
            const [num, n1] = readGroup(src, i);
            const [den, n2] = readGroup(src, n1);
            atom = `<mfrac><mrow>${parseLatexNodes(num)}</mrow><mrow>${parseLatexNodes(den)}</mrow></mfrac>`;
            i = n2;
          } else if (cmd === "sqrt") {
            while (i < src.length && src[i] === " ") i++;
            if (src[i] === "[") {
              const closeBr = src.indexOf("]", i + 1);
              if (closeBr !== -1) {
                const deg = src.slice(i + 1, closeBr);
                const [rad, n1] = readGroup(src, closeBr + 1);
                atom = `<mroot><mrow>${parseLatexNodes(rad)}</mrow><mrow>${parseLatexNodes(deg)}</mrow></mroot>`;
                i = n1;
              } else {
                const [rad, n1] = readGroup(src, i);
                atom = `<msqrt><mrow>${parseLatexNodes(rad)}</mrow></msqrt>`;
                i = n1;
              }
            } else {
              const [rad, n1] = readGroup(src, i);
              atom = `<msqrt><mrow>${parseLatexNodes(rad)}</mrow></msqrt>`;
              i = n1;
            }
          } else if (cmd === "text" || cmd === "mathrm" || cmd === "mathbf") {
            const [txt, n1] = readGroup(src, i);
            atom = `<mtext>${esc(txt)}</mtext>`;
            i = n1;
          } else if (SYMBOLS[cmd]) {
            atom = `<mi>${SYMBOLS[cmd]}</mi>`;
          } else {
            atom = `<mi>${esc(cmd)}</mi>`;
          }
        }
      } else if (/[0-9]/.test(ch)) {
        let j = i;
        while (j < src.length && /[0-9.,]/.test(src[j])) j++;
        atom = `<mn>${esc(src.slice(i, j))}</mn>`;
        i = j;
      } else if (/[a-zA-Z]/.test(ch)) {
        atom = `<mi>${esc(ch)}</mi>`;
        i++;
      } else {
        atom = `<mo>${esc(ch)}</mo>`;
        i++;
      }

      // Attach trailing subscript and/or superscript
      while (i < src.length && src[i] === " ") i++;
      let sub = null;
      let sup = null;
      for (let k = 0; k < 2; k++) {
        if (src[i] === "_") {
          const [g, next] = readGroup(src, i + 1);
          sub = `<mrow>${parseLatexNodes(g)}</mrow>`;
          i = next;
        } else if (src[i] === "^") {
          const [g, next] = readGroup(src, i + 1);
          sup = `<mrow>${parseLatexNodes(g)}</mrow>`;
          i = next;
        }
      }
      if (sub && sup) {
        nodes.push(`<msubsup>${atom}${sub}${sup}</msubsup>`);
      } else if (sub) {
        nodes.push(`<msub>${atom}${sub}</msub>`);
      } else if (sup) {
        nodes.push(`<msup>${atom}${sup}</msup>`);
      } else {
        nodes.push(atom);
      }
    }
    return nodes.join("");
  }

  function texToMathML(tex, display) {
    const inner = parseLatexNodes(tex.trim());
    if (display) {
      return `<div class="math-display"><math display="block"><mrow>${inner}</mrow></math></div>`;
    }
    return `<math display="inline"><mrow>${inner}</mrow></math>`;
  }

  function renderInline(text) {
    const codeTokens = [];
    let s = String(text).replace(/`([^`\n]+)`/g, function (_, code) {
      const idx = codeTokens.push(`<code>${esc(code)}</code>`) - 1;
      return `\u0000CODE${idx}\u0000`;
    });

    // Protect escaped literal dollars \$
    s = s.replace(/\\\$/g, "\u0000USD\u0000");

    const mathTokens = [];
    s = s.replace(/\$\$([\s\S]+?)\$\$/g, function (_, tex) {
      const idx = mathTokens.push(texToMathML(tex, true)) - 1;
      return `\u0000MATH${idx}\u0000`;
    });
    s = s.replace(/\$([^\$\n]+?)\$/g, function (_, tex) {
      const idx = mathTokens.push(texToMathML(tex, false)) - 1;
      return `\u0000MATH${idx}\u0000`;
    });

    s = esc(s);
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    s = s.replace(/\u0000USD\u0000/g, "$");
    s = s.replace(/\u0000MATH(\d+)\u0000/g, function (_, i) {
      return mathTokens[Number(i)];
    });
    s = s.replace(/\u0000CODE(\d+)\u0000/g, function (_, i) {
      return codeTokens[Number(i)];
    });
    return s;
  }

  function renderMarkdown(md) {
    if (!md) return "";
    // Protect display math blocks spanning multiple lines before line-by-line splitting
    const displayBlocks = [];
    const prepared = String(md).replace(/\$\$([\s\S]+?)\$\$/g, function (_, tex) {
      const idx = displayBlocks.push(texToMathML(tex, true)) - 1;
      return `\n\u0000DISP${idx}\u0000\n`;
    });

    const lines = prepared.split(/\r?\n/);
    const out = [];
    let inList = null;

    function closeList() {
      if (inList) {
        out.push(`</${inList}>`);
        inList = null;
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();
      if (!trimmed) {
        closeList();
        continue;
      }
      const dispMatch = trimmed.match(/^\u0000DISP(\d+)\u0000$/);
      if (dispMatch) {
        closeList();
        out.push(displayBlocks[Number(dispMatch[1])]);
        continue;
      }
      if (trimmed.startsWith("#### ")) {
        closeList();
        out.push(`<h4>${renderInline(trimmed.slice(5))}</h4>`);
      } else if (trimmed.startsWith("### ")) {
        closeList();
        out.push(`<h3>${renderInline(trimmed.slice(4))}</h3>`);
      } else if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
        if (inList !== "ul") {
          closeList();
          inList = "ul";
          out.push("<ul>");
        }
        out.push(`<li>${renderInline(trimmed.slice(2))}</li>`);
      } else if (/^\d+\.\s+/.test(trimmed)) {
        if (inList !== "ol") {
          closeList();
          inList = "ol";
          out.push("<ol>");
        }
        out.push(`<li>${renderInline(trimmed.replace(/^\d+\.\s+/, ""))}</li>`);
      } else {
        closeList();
        out.push(`<p>${renderInline(trimmed)}</p>`);
      }
    }
    closeList();
    return out.join("\n");
  }

  window.AthenaMath = { renderMarkdown, renderInline, esc };
})();
