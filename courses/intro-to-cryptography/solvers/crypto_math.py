"""Pure deterministic cryptographic math solvers (stdlib `math` only, zero I/O)."""

import math


def solve_two_time_pad_byte(rng, ctx):
    """Recover M2 byte (in decimal 0..255) given C1, C2, and known M1 under a reused stream-cipher key."""
    while True:
        m1 = rng.choice([65, 68, 72, 77, 80, 83, 84, 90])
        m2 = rng.choice([49, 50, 53, 57, 66, 75, 88, 95])
        key = rng.randint(25, 230)
        c1 = m1 ^ key
        c2 = m2 ^ key
        xor_diff = c1 ^ c2
        add_trap = (c2 + m1 - c1) % 256
        # Guarantee all trap values sit well outside tolerance from m2.
        if abs(xor_diff - m2) >= 6 and abs(add_trap - m2) >= 6 and c1 != c2:
            break

    prompt = (
        f"An operator mistakenly encrypts two messages under the **exact same stream-cipher key byte** $K$. "
        f"At byte index $0$, you intercept ciphertext bytes $C_1 = {c1}$ (`0x{c1:02X}`) and $C_2 = {c2}$ (`0x{c2:02X}`), "
        f"and you know from header formatting that the first message's plaintext byte is $M_1 = {m1}$ (`0x{m1:02X}`). "
        f"Compute the second message's plaintext byte **$M_2$ as a decimal integer (`0`–`255`)**."
    )
    solution = (
        f"Because $C_1 \\oplus C_2 = (M_1 \\oplus K) \\oplus (M_2 \\oplus K) = M_1 \\oplus M_2 = {c1} \\oplus {c2} = {xor_diff}$, "
        f"XORing with known $M_1 = {m1}$ recovers $M_2 = {xor_diff} \\oplus {m1} = {m2}$ (`0x{m2:02X}`)."
    )
    return {
        "prompt": prompt,
        "expected_value": float(m2),
        "unit": "decimal byte",
        "abs_tol": 0.1,
        "traps": [
            {
                "value": float(xor_diff),
                "misconception": "xor_or_addition_confusion",
                "feedback": "C1 ⊕ C2 gives M1 ⊕ M2; you still must XOR that result with known M1 to isolate M2.",
            },
            {
                "value": float(add_trap),
                "misconception": "xor_or_addition_confusion",
                "feedback": "Stream ciphers combine bits with carry-free bitwise XOR (⊕), not integer addition/subtraction mod 256.",
            },
        ],
        "solution": solution,
    }


def solve_modular_inverse(rng, ctx):
    """Compute multiplicative inverse a^-1 mod m using exact coprime modulus."""
    moduli = [26, 29, 31, 37, 40, 43]
    while True:
        m = rng.choice(moduli)
        a = rng.randint(3, m - 3)
        if math.gcd(a, m) != 1:
            continue
        inv = pow(a, -1, m)
        complement_trap = m - a
        if inv not in (1, a) and abs(inv - complement_trap) >= 3:
            break

    prompt = (
        f"Find the unique **modular multiplicative inverse** $x \\in \\{{1, \\dots, {m - 1}\\}}$ satisfying "
        f"$${a} \\cdot x \\equiv 1 \\pmod{{{m}}}$$"
    )
    solution = (
        f"By the Extended Euclidean Algorithm, ${a} \\times {inv} = {a * inv} = {(a * inv) // m} \\times {m} + 1 \\equiv 1 \\pmod{{{m}}}$, "
        f"so ${a}^{{-1}} \\bmod {m} = {inv}$."
    )
    return {
        "prompt": prompt,
        "expected_value": float(inv),
        "unit": f"mod {m}",
        "abs_tol": 0.1,
        "traps": [
            {
                "value": float(complement_trap),
                "misconception": "xor_or_addition_confusion",
                "feedback": f"{m} - {a} = {complement_trap} is the additive inverse (-{a} mod {m}), not the multiplicative inverse satisfying a·x ≡ 1.",
            }
        ],
        "solution": solution,
    }


def solve_diffie_hellman_shared(rng, ctx):
    """Compute Diffie-Hellman shared secret s = B^a mod p and catch A*B mod p trap."""
    prime_gens = [(23, 5), (29, 2), (31, 3), (37, 2)]
    while True:
        p, g = rng.choice(prime_gens)
        a = rng.randint(3, 9)
        b = rng.randint(3, 9)
        pub_a = pow(g, a, p)
        pub_b = pow(g, b, p)
        shared = pow(pub_b, a, p)
        prod_trap = (pub_a * pub_b) % p
        raw_mul_trap = (pub_b * a) % p
        if abs(shared - prod_trap) >= 2 and abs(shared - raw_mul_trap) >= 2 and pub_a != pub_b:
            break

    prompt = (
        f"Alice and Bob agree on public Diffie–Hellman parameters $p = {p}$ and generator $g = {g}$. "
        f"Alice chooses private secret $a = {a}$ (sending public share $A = {g}^{{{a}}} \\bmod {p} = {pub_a}$) "
        f"and receives Bob's public share **$B = {pub_b}$**. Compute their **shared Diffie–Hellman secret $s \\in \\{{1, \\dots, {p - 1}\\}}$**."
    )
    solution = (
        f"Alice raises Bob's public share $B = {pub_b}$ to her private exponent $a = {a}$ modulo ${p}$: "
        f"$s = {pub_b}^{{{a}}} \\bmod {p} = {shared}$."
    )
    return {
        "prompt": prompt,
        "expected_value": float(shared),
        "unit": f"mod {p}",
        "abs_tol": 0.1,
        "traps": [
            {
                "value": float(prod_trap),
                "misconception": "dh_exponent_sum_vs_product",
                "feedback": "Multiplying public shares A·B mod p gives g^(a+b) mod p (which any eavesdropper can compute!); raise B^a mod p instead.",
            }
        ],
        "solution": solution,
    }


def solve_rsa_private_key(rng, ctx):
    """Compute RSA private exponent d = e^-1 mod (p-1)(q-1) and catch (p*q - 1) totient trap."""
    prime_pairs = [(5, 11), (7, 11), (7, 13), (11, 13), (11, 17)]
    exponents = [3, 5, 7, 11, 17]
    while True:
        p, q = rng.choice(prime_pairs)
        n = p * q
        phi = (p - 1) * (q - 1)
        wrong_phi = n - 1
        e = rng.choice(exponents)
        if e >= phi or math.gcd(e, phi) != 1:
            continue
        d = pow(e, -1, phi)
        traps = []
        if math.gcd(e, wrong_phi) == 1:
            d_wrong = pow(e, -1, wrong_phi)
            if abs(d - d_wrong) >= 3:
                traps.append(
                    {
                        "value": float(d_wrong),
                        "misconception": "totient_prime_product_error",
                        "feedback": f"For composite n = p·q = {n}, Euler's totient is (p-1)(q-1) = {phi}, NOT n - 1 = {wrong_phi}.",
                    }
                )
        if abs(d - phi) >= 3 and d > 2 and traps:
            break

    prompt = (
        f"In a toy RSA key generation with distinct primes **$p = {p}$** and **$q = {q}$** ($n = {n}$) "
        f"and public encryption exponent **$e = {e}$**, compute the canonical **private decryption exponent "
        f"$d \\in \\{{1, \\dots, \\varphi(n)-1\\}}$** satisfying $e \\cdot d \\equiv 1 \\pmod{{\\varphi(n)}}$."
    )
    solution = (
        f"First compute Euler's totient $\\varphi({n}) = ({p}-1)({q}-1) = {phi}$. "
        f"Inverting $e = {e}$ modulo ${phi}$ yields $d = {d}$ (since ${e} \\times {d} = {e * d} \\equiv 1 \\pmod{{{phi}}}$)."
    )
    return {
        "prompt": prompt,
        "expected_value": float(d),
        "unit": "exponent",
        "abs_tol": 0.1,
        "traps": traps,
        "solution": solution,
    }
