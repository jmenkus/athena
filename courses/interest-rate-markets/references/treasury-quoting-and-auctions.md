# Treasury Quoting & Dutch Auction Reference Primer

## Fractional 32nds, 64ths (`+`) & Eighths
US Treasury notes and bonds quote Clean Price per \$100 par as `Handle-Ticks`:
- `1 tick` = $\frac{1}{32} = \$0.03125$ per \$100 par = $\$312.50$ per \$1,000,000 par.
- Trailing `+` = $\frac{1}{2}$ tick = $\frac{1}{64} = \$0.015625$ per \$100 par (`101-16+` = $101 + 16.5/32 = 101.515625$).
- Fine third digit after hyphen denotes eighths of a 32nd: `2` = $2/8$ ($1/4$ tick), `4` or `+` = $4/8$ ($1/2$ tick), `6` = $6/8$ ($3/4$ tick).

## Single-Price (Dutch) Treasury Auctions
- **Non-competitive bids** (households/small accounts, capped per auction) are filled first at the final clearing yield; **SOMA add-ons** roll maturing Federal Reserve holdings proportionally outside competitive bidding.
- **Competitive bids** are ranked from **lowest yield (highest price)** to **highest yield (lowest price)** until the remaining public offering size is filled. The highest accepted yield is the **Stop-Out (High) Yield**, and *all* winning bidders receive that single clearing yield.
- **Tail vs. Stop-Through:** Comparing Stop-Out Yield against the 1:00 PM When-Issued (`WI`) market yield:
  - `Stop-Out > WI` $\implies$ **Tail** (weak demand; auction cleared cheaper in price / higher in yield than expected).
  - `Stop-Out < WI` $\implies$ **Stop-Through** (strong demand; auction cleared richer in price / lower in yield than WI).
