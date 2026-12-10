# Day-Count & Compounding Reference Primer

## Universal Discount Factor Identity
Every risk-free fixed-income cashflow $C_i$ paid at time $t_i$ has present value $C_i \cdot P(0, t_i)$, where $P(0, t_i)$ is the zero-coupon discount factor:
- **Discrete compounding ($m$ times/year at nominal annual rate $y_m$):** $P(0, T) = (1 + y_m / m)^{-mT}$.
- **Continuous compounding ($r_c$):** $P(0, T) = e^{-r_c T}$, with $r_c = m \ln(1 + y_m / m)$.
- **Simple money-market accrual ($r_{\text{mm}}$ over $d$ days on basis $B \in \{360, 365\}$):** $P(0, d) = \left(1 + r_{\text{mm}} \cdot \frac{d}{B}\right)^{-1}$.

## Standard Market Day-Count Conventions
- **`ACT/360` (Money Markets):** Exact calendar days elapsed divided by 360. Used for US Treasury Bill discount quotes, classic and tri-party Repo financing, Commercial Paper, and USD overnight index swaps (SOFR OIS).
- **`ACT/ACT (ICMA)` (US Coupon Treasuries):** Exact days elapsed since last coupon date divided by $(2 \times \text{exact days in current semi-annual coupon period})$.
- **`30/360` (US Corporate & Agency Fixed Legs):** Assumes 30-day months and 360-day years for coupon accrual.
