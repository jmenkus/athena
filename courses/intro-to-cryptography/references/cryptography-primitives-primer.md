# Modern Cryptography Quick Reference & Security Bounds

## 1. Security Notions & Adversarial Capabilities

- **Ciphertext-Only Attack (COA):** Attacker sees only ciphertexts $C_1, \dots, C_q$ (breaks shift, Vigenère, and reused stream pads via frequency analysis / cribbing).
- **Chosen-Plaintext Attack (`IND-CPA`):** Attacker can request encryptions of arbitrary chosen plaintexts and still cannot tell which of two equal-length challenge messages $m_0, m_1$ was encrypted. **Requires randomized or stateful nonce encryption** (any deterministic stateless scheme like `ECB` or unpadded textbook RSA fails `IND-CPA` immediately!).
- **Adaptive Chosen-Ciphertext Attack (`IND-CCA2`):** Attacker also gets a decryption oracle on any ciphertext $C \ne C^*$ (models real-world padding-oracle and active packet-injection servers). Achieved in practice via **AEAD (`AES-GCM`, `ChaCha20-Poly1305`)** for symmetric crypto and **`KEM + DEM` / `RSA-OAEP`** for public-key crypto.

## 2. Core Bit-Security Scaling Laws

| Primitive | Parameter Size | Classical Attack Cost | Governing Mechanism |
| :--- | :--- | :--- | :--- |
| **Symmetric Key (`AES-128`)** | $k = 128$-bit key | $2^{128}$ ops | Exhaustive key search |
| **Double Encryption (`2-Key`)** | $2 \times k$-bit keys | $2^{k+1}$ ops, $2^k$ RAM | **Meet-in-the-Middle** table intersection |
| **Hash Preimage (`SHA-256`)** | $n = 256$-bit digest | $2^{256}$ hashes | Exhaustive preimage inversion |
| **Hash Collision (`SHA-256`)** | $n = 256$-bit digest | **$2^{128}$ hashes** | **Birthday Paradox ($2^{n/2}$)** |
| **Random IV / Nonce Collision** | $b = 96$-bit random nonce | **$2^{48}$ messages** | Birthday collision on $(K, \text{Nonce})$ |

## 3. Essential Number-Theory Identities

- **Extended Euclidean Algorithm:** Finds integers $x, y$ with $ax + ny = \gcd(a, n)$. When $\gcd(a, n) = 1$, $a^{-1} \bmod n \equiv x \pmod n$.
- **Euler's Totient $\varphi(n)$:**
  - Prime $p$: $\varphi(p) = p - 1$.
  - Semiprime $n = p \cdot q$ ($p \ne q$ prime): $\varphi(pq) = (p - 1)(q - 1)$.
- **Euler's Theorem:** If $\gcd(a, n) = 1$, then $a^{\varphi(n)} \equiv 1 \pmod n$.
- **Diffie–Hellman Key Exchange:** Public $(p, g)$, Alice sends $A = g^a \bmod p$, Bob sends $B = g^b \bmod p$, shared secret $s = B^a \equiv A^b \equiv g^{ab} \pmod p$ (unauthenticated against active MitM without digital signatures!).
