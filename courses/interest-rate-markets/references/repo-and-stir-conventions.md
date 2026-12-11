# Repo Plumbing, Central Bank Corridors & STIR Futures Quick Reference

## 1. Overnight US Money-Market Benchmark Hierarchy (`ACT/360`)

- **IORB (Interest on Reserve Balances):** Administered rate paid by the Federal Reserve strictly to **depository institutions** on reserve balances.
- **ON RRP (Overnight Reverse Repo Award Rate):** Administered sub-floor open to eligible non-banks (**Money Market Funds** and **GSEs** such as Federal Home Loan Banks) who cannot earn IORB.
- **SRF (Standing Repo Facility):** Administered ceiling backstop allowing Primary Dealers and eligible banks to borrow overnight cash against Treasury/Agency collateral.
- **EFFR (Effective Federal Funds Rate):** Volume-weighted median of overnight unsecured Federal Funds transactions (dominated by FHLB cash lending to foreign bank branches arbitraging into IORB).
- **TGCR $\subset$ BGCR $\subset$ SOFR (Secured Repo Family):**
  - **TGCR (Tri-Party General Collateral Rate):** Specific-counterparty tri-party Treasury GC repo only (excludes specials).
  - **BGCR (Broad General Collateral Rate):** TGCR plus FICC GCF blind-brokered GC repo.
  - **SOFR (Secured Overnight Financing Rate):** Volume-weighted median across TGCR, GCF, **plus FICC DVP bilateral cleared repo** (trimmed of the lowest 25% of DVP rates to filter extreme specials, though widespread specialness still pulls SOFR slightly below TGCR when many CUSIPs trade rich).

## 2. Listed STIR Futures Contract Comparison

| Contract | Ticker | Notional | Rate Calculation | Basis-Point Value (`PV01`) |
| :--- | :--- | :--- | :--- | :--- |
| **30-Day Fed Funds** | `ZQ` | \$5,000,000 | Simple **arithmetic average** of daily `EFFR` across all calendar days of the contract month | **\$41.67 / bp** (`$5M × 0.0001 × 30/360`) |
| **1-Month SOFR** | `SR1` | \$5,000,000 | Simple **arithmetic average** of daily `SOFR` across all calendar days of the contract month | **\$41.67 / bp** (`$5M × 0.0001 × 30/360`) |
| **3-Month SOFR** | `SR3` | \$1,000,000 | Daily **compounded-in-arrears** `SOFR` across the IMM reference quarter (3rd Wed to next 3rd Wed) | **\$25.00 / bp** (`$1M × 0.0001 × 90/360`) |

## 3. IMM Strip Color Codes & Futures–Forward Convexity

- **Strip Colors (Quarterly `SR3` IMM Contracts, 4 per Year):**
  - **Whites:** Year 1 (front 4 quarterly contracts)
  - **Reds:** Year 2 (contracts 5–8)
  - **Greens:** Year 3 (contracts 9–12)
  - **Blues:** Year 4 (contracts 13–16)
  - **Packs:** Simultaneous equal-sized purchase/sale of all 4 contracts in a single color year (e.g., *Red Pack*).
  - **Bundles:** Simultaneous equal-sized purchase/sale of all consecutive quarterly contracts from Front out through $N$ years (e.g., *2-Year Bundle* = Whites + Reds = 8 contracts).
- **Futures–Forward Convexity Adjustment:**
  $$R_{\text{futures}}(T_1, T_2) \approx R_{\text{forward}}(T_1, T_2) + \frac{1}{2}\sigma^2 T_1 T_2$$
  Because a short STIR futures position pays daily cash variation margin immediately as rates rise (forcing borrowing at higher short rates) while an OTC FRA settles only at maturity discounted back, futures clear at a higher implied rate than the arbitrage-free forward rate.
