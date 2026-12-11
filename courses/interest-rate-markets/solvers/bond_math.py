"""Pure-stdlib fixed-income solvers for Interest Rate Markets parametric exercises."""


def solve_dirty_bond_settlement(rng, config):
    """Generate a between-coupons $10M block dirty settlement invoice problem with distinct traps."""
    coupon_pct = rng.choice([3.50, 4.00, 4.25, 4.50, 4.75, 5.00])
    period_days = 184
    days_elapsed = rng.choice([72, 92, 115, 138, 160])
    clean_round = rng.choice([98.2500, 99.1250, 99.7500, 100.5000, 101.3750])
    notional_m = 10  # $10,000,000 par => $100,000 per 1.00 par point

    semi_c = coupon_pct / 2.0
    accrued_per_100 = semi_c * (days_elapsed / float(period_days))
    dirty_per_100 = clean_round + accrued_per_100
    expected_usd = dirty_per_100 * 100_000.0

    trap_clean_usd = clean_round * 100_000.0
    trap_360_usd = (clean_round + (coupon_pct * days_elapsed / 360.0)) * 100_000.0
    trap_full_coupon_usd = (clean_round + (coupon_pct * (days_elapsed / float(period_days)))) * 100_000.0

    prompt = (
        f"You purchase **\\${notional_m},000,000** par of a US Treasury note carrying a **{coupon_pct:.2f}%** "
        f"annual coupon (paid semi-annually) at a quoted clean price of **\\${clean_round:.4f}** per \\$100 par. "
        f"Exactly **{days_elapsed} days** have elapsed in the current **{period_days}-day** semi-annual coupon "
        f"period. Compute the total **Dirty (Invoice) Settlement Wire** in **USD** (to 2 decimal places)."
    )
    solution = (
        f"1. Semi-annual coupon per \\$100 par $= {coupon_pct:.2f} / 2 = \\${semi_c:.4f}$.\n"
        f"2. `ACT/ACT` Accrued Interest per \\$100 par $= \\${semi_c:.4f} \\times ({days_elapsed} / {period_days}) = \\${accrued_per_100:.6f}$.\n"
        f"3. Total Dirty Wire on \\$10M ($100{{,}}000 \\times P_{{\\text{{dirty}}}}$) $= \\${expected_usd:,.2f}$."
    )

    return {
        "prompt": prompt,
        "expected_value": round(expected_usd, 2),
        "abs_tol": 5.0,
        "unit": "USD",
        "solution": solution,
        "traps": [
            {
                "value": round(trap_clean_usd, 2),
                "misconception": "clean_vs_dirty_principal",
                "feedback": "That is the Clean Principal wire; add ACT/ACT accrued interest to compute the Dirty Settlement Wire.",
            },
            {
                "value": round(trap_360_usd, 2),
                "misconception": "day_count_365_vs_360",
                "feedback": "US coupon Treasury accrued interest uses ACT/ACT (elapsed / exact period days), not ACT/360.",
            },
            {
                "value": round(trap_full_coupon_usd, 2),
                "misconception": "compounding_frequency_mismatch",
                "feedback": "Divide the annual coupon by 2 first to obtain the semi-annual coupon amount.",
            },
        ],
    }


def solve_repo_breakeven_cushion(rng, config):
    """Compute Net Dollar Carry on a $50,000,000 financed Treasury block with well-separated traps."""
    clean = rng.choice([98.50, 99.75, 100.25, 101.50])
    accrued_0 = rng.choice([1.25, 1.50, 1.75, 2.00])
    coupon_pct = rng.choice([4.50, 4.75, 5.00])
    repo_pct = rng.choice([3.20, 3.50, 5.45, 5.75])
    days = rng.choice([45, 60, 75])
    period_days = 182
    scale = 500_000.0  # $50,000,000 par = 500,000 x $100 par

    dirty_0 = clean + accrued_0
    coupon_accrual = (coupon_pct / 2.0) * (days / float(period_days)) * scale
    repo_cost = dirty_0 * (repo_pct / 100.0) * (days / 360.0) * scale
    net_carry_usd = coupon_accrual - repo_cost

    trap_clean_only = coupon_accrual - (clean * (repo_pct / 100.0) * (days / 360.0) * scale)
    trap_365 = coupon_accrual - (dirty_0 * (repo_pct / 100.0) * (days / 365.0) * scale)
    trap_sign = -net_carry_usd

    prompt = (
        f"You buy **\\$50,000,000** par of a **{coupon_pct:.2f}%** coupon Treasury note at clean price "
        f"**\\${clean:.2f}** with **\\${accrued_0:.2f}** of current accrued interest per \\$100 par (current "
        f"semi-annual coupon period has **182 days**, no coupon cash payout occurs during the window) and "
        f"finance 100% of the dirty settlement cost for **{days} days** in term repo at **{repo_pct:.2f}%** "
        f"(`ACT/360`). Compute your signed **Net Dollar Carry** in **USD** (to 2 decimal places)."
    )
    solution = (
        f"1. Dirty principal financed $= ({clean:.2f} + {accrued_0:.2f}) \\times 500{{,}}000 = \\${dirty_0 * scale:,.2f}$.\n"
        f"2. Coupon accrual earned $= ({coupon_pct:.2f}/2) \\times ({days}/182) \\times 500{{,}}000 = \\${coupon_accrual:,.2f}$.\n"
        f"3. Repo interest paid (`ACT/360`) $= \\${dirty_0 * scale:,.2f} \\times {repo_pct/100.0:.4f} \\times ({days}/360) = \\${repo_cost:,.2f}$.\n"
        f"4. Net Dollar Carry $= \\${coupon_accrual:,.2f} - \\${repo_cost:,.2f} = \\${net_carry_usd:,.2f}$."
    )

    return {
        "prompt": prompt,
        "expected_value": round(net_carry_usd, 2),
        "abs_tol": 10.0,
        "unit": "USD",
        "solution": solution,
        "traps": [
            {
                "value": round(trap_clean_only, 2),
                "misconception": "clean_vs_dirty_principal",
                "feedback": "Repo interest applies to the full Dirty Principal (Clean + Current Accrued), not Clean Price alone.",
            },
            {
                "value": round(trap_365, 2),
                "misconception": "day_count_365_vs_360",
                "feedback": "US Treasury repo financing accrues on an ACT/360 money-market basis, not ACT/365.",
            },
            {
                "value": round(trap_sign, 2),
                "misconception": "carry_sign_reversal",
                "feedback": "Net Carry = Coupon Accrual Earned minus Repo Financing Cost (check the sign).",
            },
        ],
    }
