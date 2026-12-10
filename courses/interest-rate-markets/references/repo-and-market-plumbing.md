# Repo Financing, Carry & Rate Corridor Reference Primer

## Repo & Specialness
- **Classic Repo:** Selling a Treasury today for cash equal to Dirty Price minus Haircut, while agreeing to repurchase it after $d$ days paying `ACT/360` repo interest: $\text{Repo Interest} = \text{Cash Borrowed} \times r_{\text{repo}} \times \frac{d}{360}$.
- **General Collateral (GC) vs. Special:** GC is the baseline overnight secured rate for any interchangeable Treasury collateral (closely tracked by SOFR). When a specific CUSIP (often the on-the-run 10-year note) is heavily shorted into hedges or pre-auction WI books, lenders of that specific CUSIP can demand ultra-low financing rates ("trading special"), floored near the `-300 bps` TMPG fail charge.

## Net Carry & Roll-Down
- **Net Carry:** $\text{Coupon Accrual} - \text{Repo Financing Cost}$. Divided by forward DV01, dollar carry converts into **bps of breakeven yield cushion** (how far yields can sell off over the holding horizon before losing money).
- **Roll-Down:** Pure capital gain/loss from aging $\Delta t$ down an unchanged spot curve (`Current Yield - Aged Tenor Yield`, multiplied by aged DV01).

## Federal Reserve Ample-Reserves Corridor
- **IORB (Interest on Reserve Balances):** Paid to depository banks holding reserves at the Fed.
- **ON RRP (Overnight Reverse Repo Facility):** Floor available to non-bank counterparties (especially Government Money Market Funds) who lack access to IORB.
- **SRF (Standing Repo Facility):** Backstop ceiling where primary dealers and eligible banks can borrow cash overnight against Treasuries if market repo spikes.
