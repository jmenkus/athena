+++
id = "H1"
slug = "consols-gold-1951-accord"
title = "Sovereign Debt, Perpetual Consols & the 1951 Treasury-Fed Accord"
status = "ready"
xp = 14
optional = true
summary = "Perpetual consol valuation (P = c/y), WWII yield-curve peg monetization, and how the 1951 Accord birthed modern monetary policy."
+++

## KP 1: Perpetual Sovereign Consols & Pure Inverse Price-Yield Math {#kp1}

{#exp-consols}
Eighteenth- and nineteenth-century British **Consols** (Consolidated Annuities, consolidated in 1751) paid a fixed coupon $c$ per \$100 par forever with no maturity date. Because an infinite geometric series of discounted cashflows collapses cleanly, a perpetual bond's price is simply coupon divided by yield:
$$P = \sum_{k=1}^{\infty} \frac{c}{(1 + y)^k} = \frac{c}{y}$$

:::deep-dive{id="dd-consol-convexity" title="Why Perpetual Consols Exhibit Maximum Convexity"}
Taking derivatives of $P(y) = c / y$ gives $\frac{dP}{dy} = -\frac{c}{y^2} = -\frac{P}{y}$ (modified duration $= 1/y$) and $\frac{d^2 P}{dy^2} = \frac{2c}{y^3} = \frac{2P}{y^2}$. At $y = 2.5\%$, a perpetual consol has a modified duration of **40 years**!
:::

### Worked Example

A perpetual consol pays an annual coupon of \$3.00 per \$100 par. If long-term sovereign yields fall from $4.00\%$ to $3.00\%$:
1. Initial price at $4.00\%$: $P_0 = 3.00 / 0.04 = \$75.00$.
2. New price at $3.00\%$: $P_1 = 3.00 / 0.03 = \$100.00$ (+33.3% capital gain from a 100 bps rally).

```toml exercises
[[exercises]]
id = "H1.kp1.ex1"
type = "parametric"
difficulty_tier = "competent"
prompt = '''A perpetual sovereign consol pays an annual coupon of **\${{coupon}}** per \$100 par. If market yields move to **{{yield_pct}}%** (annual compounding), what is the consol's fair clean price per \$100 par?'''
solution = '''Using $P = c / y$: $P = {{coupon}} / ({{yield_pct}} / 100) = \${{ans_preview}}$.'''

[exercises.generator]
mode = "declarative"

[exercises.generator.params]
coupon = { dist = "choice", values = [2.5, 3.0, 3.5, 4.0, 4.5] }
yield_pct = { dist = "choice", values = [2.0, 2.5, 4.0, 5.0, 6.0] }

[exercises.generator.derived]
ans_preview = "round(coupon / (yield_pct / 100.0), 2)"

[exercises.answer]
expr = "coupon / (yield_pct / 100.0)"
unit = "per $100 par"
abs_tol = 0.05
```

## KP 2: WWII Yield-Curve Pegs & the Monetization Trap {#kp2}

{#exp-ww2-peg}
From 1942 to 1951, the Federal Reserve pegged the entire US Treasury curve to finance World War II cheaply—capping 90-day T-Bills at **$0.375\%$** ($3/8\%$) and 25-year long bonds at **$2.50\%$**. Whenever private investors sold bonds as post-war inflation surged past $14\%$ (1947) and again during the Korean War (1950), the central bank was forced to buy unlimited Treasuries with newly created reserves to defend the $2.50\%$ ceiling.

### Worked Example

Why cannot a central bank simultaneously cap nominal bond yields *and* control money supply during an inflationary fiscal expansion?
1. Rising expected inflation pushes fair nominal yields above the $2.50\%$ cap, causing private holders to dump bonds at the pegged floor price.
2. To prevent yields from rising above $2.50\%$, the central bank must purchase every offered bond—expanding bank reserves pro-cyclically and fueling further inflation.

```toml exercises
[[exercises]]
id = "H1.kp2.ex1"
type = "scenario"
difficulty_tier = "competent"
prompt = '''Under a binding central-bank long-bond yield ceiling (such as the 1942–1951 $2.50\%$ peg, or modern Yield Curve Control), what happens to the central bank's balance sheet when inflation expectations jump sharply above the peg?'''
options = [
  "Private holders sell overpriced bonds to the central bank, forcing endogenous reserve creation and debt monetization to defend the yield cap.",
  "Private buyers rush into long bonds for inflation protection, allowing the central bank to shrink its balance sheet passively.",
  "Short-term bill rates automatically rise above the long-bond peg without requiring central-bank purchases.",
  "Primary dealers absorb the supply with zero impact on bank reserves or monetary aggregates."
]
answer_index = 0
explanation = "Capping a bond's yield puts a floor under its price. When inflation erodes real returns, the central bank becomes the sole buyer at that artificial price floor, losing control over reserve creation."
```

## KP 3: The March 1951 Treasury-Fed Accord {#kp3}

{#exp-1951-accord}
The **March 1951 Treasury-Fed Accord** ended the wartime $2.50\%$ yield peg, establishing the institutional separation between **debt management** (US Treasury choosing maturities and auction sizes to fund deficits at market-clearing prices) and **monetary policy** (the Federal Reserve adjusting short-term policy rates to stabilize inflation and employment). To cushion transitional losses on bank portfolios, Treasury offered a one-time swap of marketable $2.50\%$ bonds into non-marketable $2.75\%$ convertible bonds.

### Worked Example

Trace the immediate market consequence of lifting a binding $2.50\%$ long-bond yield cap:
1. Long-end yields became two-sided risk variables driven by inflation expectations and fiscal supply rather than an administrative ceiling.
2. Primary dealer market-making, repo financing markets, and active duration management emerged directly from post-1951 price volatility.

```toml exercises
[[exercises]]
id = "H1.kp3.ex0"
type = "scenario"
difficulty_tier = "competent"
prompt = '''What institutional separation did the March 1951 Treasury-Fed Accord establish?'''
options = [
  "Treasury assumed responsibility for funding deficits at market-clearing auction yields, freeing the Federal Reserve to adjust interest rates independently for macroeconomic stabilization.",
  "The Federal Reserve permanently pegged 30-year Treasury yields at 2.50% while allowing T-Bill rates to float.",
  "Commercial banks were barred from holding marketable US Treasury securities.",
  "Treasury gained direct authority to set the overnight discount rate before each refunding."
]
answer_index = 0
explanation = "Ending the wartime yield peg restored market price discovery for sovereign debt and independent central-bank rate policy."

[[exercises]]
id = "H1.kp3.ex1"
type = "free_response"
difficulty_tier = "expert"
prompt = '''Explain the core macroeconomic conflict that forced the March 1951 Treasury-Fed Accord and state the institutional division of labor it established.'''
model_answer = '''Defending Treasury's 2.50% wartime borrowing ceiling forced the Fed to buy unlimited bonds whenever inflation rose, monetizing deficits and amplifying inflation during the Korean War boom. The 1951 Accord separated fiscal debt management (Treasury issuing at market-clearing yields) from independent monetary policy (the Fed setting short-term liquidity/rates to control inflation).'''

[[exercises.rubric]]
id = "monetization_conflict"
points = 1
criterion = "Explains that defending the fixed yield cap forced automatic bond purchases / reserve expansion whenever inflation rose."

[[exercises.rubric]]
id = "institutional_separation"
points = 1
criterion = "Identifies the post-Accord division: Treasury funds deficits at market-clearing yields while the Fed conducts independent monetary policy."
```
