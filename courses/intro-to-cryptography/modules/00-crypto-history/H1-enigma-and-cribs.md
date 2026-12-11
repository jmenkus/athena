+++
id = "H1"
slug = "enigma-rotors-known-plaintext-cribs"
title = "Rotor Machines, Enigma Self-Reciprocity & Known-Plaintext Bombe Cribs"
status = "ready"
xp = 14
optional = true
summary = "How polyalphabetic stepping rotors flattened single-letter frequencies—and how Enigma's reflector invariant (E(x) ≠ x) enabled Bletchley Park's electromechanical crib elimination."
+++

## KP 1: Stepping Rotors & The Reflector Flaw ($E_t(x) \ne x$) {#kp1}

{#exp-enigma-reflector}
Electromechanical rotor machines cascaded three or more stepping wiring wheels plus a front **plugboard (`Steckerbrett`)**, advancing the permutation after every single keystroke ($26^3 = 17{,}576$ rotor positions before repeating) to flatten monoalphabetic frequency spikes:
- **Convenient Engineering, Fatal Algebraic Flaw:** To let operators encrypt and decrypt with the exact same machine setting ($E_t(E_t(x)) = x$, an **involution**), a fixed back **Reflector (`Umkehrwalze`)** routed current back through the rotors without fixed points.
- **Zero Fixed Points:** Because the reflector wired 13 disjoint letter pairs, **no letter could ever encrypt to itself** ($E_t(x) \ne x$ for all $t, x$)!

### Worked Example

An analyst guesses a stereotyped 13-letter weather-report header `WETTERBERICHT` (**crib**) inside a 40-letter intercept:
1. Sliding `WETTERBERICHT` across positions $0..27$, any alignment where even *one* plaintext letter matches the intercepted ciphertext letter directly above it is **mathematically impossible** and discarded instantly!
2. Surviving alignments form closed electrical loops tested in parallel by Turing–Welchman **Bombe** drums to eliminate wrong rotor settings without brute-forcing the $1.5 \times 10^{14}$ plugboard space.

```toml exercises
[[exercises]]
id = "H1.kp1.ex1"
type = "scenario"
difficulty_tier = "competent"
prompt = '''Why did Enigma's fixed back reflector (`Umkehrwalze`)—added so encryption and decryption used identical settings—hand Bletchley Park cryptanalysts a decisive structural weakness?'''
options = [
  "The fixed-point-free reflector guaranteed no letter could ever encrypt to itself (E(x) ≠ x), allowing known-plaintext cribs to immediately rule out huge swaths of alignments and form closed Bombe loops.",
  "The reflector reduced the total number of alphabet letters from 26 down to 8.",
  "The reflector caused all three rotors to freeze after 10 keystrokes, reverting to a simple Caesar shift.",
  "The reflector transmitted the operator's plugboard wiring in plaintext at the end of every message."
]
answer_index = 0
explanation = "Making the permutation an involution with no fixed points guaranteed E_t(x) ≠ x at every keystroke—leaking immediate contradiction tests for guessed plaintexts (cribs)."
```

## KP 2: Operator Discipline Failures vs. Algorithmic Strength {#kp2}

{#exp-operator-failures}
Even mathematically huge keyspaces collapse when **key-management protocols** leak structured relationships:
- Early procedures had operators encrypt a 3-letter message key **twice** (`ABCABC` $\to$ `XHTPMQ`) at the day's ground setting, allowing Rejewski's **cycle catalog** to factor out the entire plugboard permutation!
- Predictable daily headers (`6 AM` weather forecasts, `"KEINE BESONDEREN EREIGNISSE"`) turned a hard **Ciphertext-Only** problem into a devastating **Known-Plaintext Attack (KPA)**—why modern cryptography demands security even under **Chosen-Plaintext (`IND-CPA`)** and **Chosen-Ciphertext (`IND-CCA2`)** models!

### Worked Example

If a cipher is secure *only* when operators never send predictable headers (`HTTP/1.1 200 OK`, TLS record headers, JSON keys), it fails immediately on real networks where $>30\%$ of packet bytes are public protocol framing.

```toml exercises
[[exercises]]
id = "H1.kp2.ex1"
type = "parametric"
difficulty_tier = "competent"
prompt = '''Suppose an analyst slides a **{{crib_len}}-letter** guessed plaintext crib against a single candidate alignment of a fixed-point-free reflector cipher ($E_t(x) \ne x$). Assuming non-matching positions appear roughly uniform over the $26$-letter alphabet, each character position has probability $25/26$ of **not** colliding with itself. What is the probability (in **percent**, to 1 decimal place) that a purely random wrong alignment survives all **{{crib_len}}** positions without a single letter matching itself?'''
solution = '''Survival probability across ${{crib_len}}$ independent positions is $(25/26)^{{{crib_len}}} \times 100 = {{ans_preview}}\%$.'''

[exercises.generator]
mode = "declarative"

[exercises.generator.params]
crib_len = { dist = "choice", values = [12, 16, 20, 25] }

[exercises.generator.derived]
ans_preview = "round(pow(25.0 / 26.0, crib_len) * 100.0, 2)"

[exercises.answer]
expr = "pow(25.0 / 26.0, crib_len) * 100.0"
unit = "%"
abs_tol = 0.25
```
