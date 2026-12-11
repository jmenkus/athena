"""Zero-import safe mathematical expression engine and restricted solver AST auditor."""

from __future__ import annotations

import ast
import importlib.util
import math
from pathlib import Path
import random
import re
from typing import Any, Callable, Dict, List, Mapping, Set

# Pure finance & math helpers exposed inside declarative expressions.


def pv_annuity(rate: float, periods: int) -> float:
    n = int(periods)
    if n <= 0:
        return 0.0
    if abs(rate) < 1e-10:
        return float(n)
    return (1.0 - (1.0 + rate) ** (-n)) / rate


def bond_clean_price(coupon_pct: float, ytm_pct: float, years: float, freq: int = 2) -> float:
    """Price per $100 par on an exact coupon date."""
    m = max(1, int(freq))
    n = max(1, int(round(years * m)))
    c = (coupon_pct / 100.0) * 100.0 / m
    y = (ytm_pct / 100.0) / m
    return c * pv_annuity(y, n) + 100.0 / ((1.0 + y) ** n)


def bond_dv01(coupon_pct: float, ytm_pct: float, years: float, freq: int = 2) -> float:
    """Dollar price change per 1 bp (0.01%) parallel yield shift per $100 par."""
    p_down = bond_clean_price(coupon_pct, ytm_pct - 0.005, years, freq)
    p_up = bond_clean_price(coupon_pct, ytm_pct + 0.005, years, freq)
    return p_down - p_up


def bond_mod_duration(coupon_pct: float, ytm_pct: float, years: float, freq: int = 2) -> float:
    p = bond_clean_price(coupon_pct, ytm_pct, years, freq)
    return (bond_dv01(coupon_pct, ytm_pct, years, freq) * 10000.0) / p


def bond_convexity(coupon_pct: float, ytm_pct: float, years: float, freq: int = 2) -> float:
    dy = 0.0005  # 5 bps in decimal yield
    p0 = bond_clean_price(coupon_pct, ytm_pct, years, freq)
    p_up = bond_clean_price(coupon_pct, ytm_pct + 0.05, years, freq)
    p_dn = bond_clean_price(coupon_pct, ytm_pct - 0.05, years, freq)
    return (p_up + p_dn - 2.0 * p0) / (p0 * (dy ** 2))


def fmt_ticks(ticks: int, half: int = 0, eighths: int = 0) -> str:
    t = int(ticks)
    e = int(eighths) if eighths else (4 if int(half) else 0)
    base = f"{t:02d}"
    if e == 0:
        return base
    if e == 4:
        return f"{base}+"
    return f"{base}{e}"


def ticks_to_decimal(handle: float, ticks: float, eighths: float = 0.0) -> float:
    return float(handle) + (float(ticks) + float(eighths) / 8.0) / 32.0


SAFE_FUNCTIONS: Dict[str, Callable[..., Any]] = {
    "abs": abs,
    "round": round,
    "min": min,
    "max": max,
    "int": int,
    "float": float,
    "exp": math.exp,
    "log": math.log,
    "sqrt": math.sqrt,
    "pow": math.pow,
    "pv_annuity": pv_annuity,
    "bond_clean_price": bond_clean_price,
    "bond_dv01": bond_dv01,
    "bond_mod_duration": bond_mod_duration,
    "bond_convexity": bond_convexity,
    "fmt_ticks": fmt_ticks,
    "ticks_to_decimal": ticks_to_decimal,
}

SAFE_CONSTANTS: Dict[str, Any] = {
    "pi": math.pi,
    "e": math.e,
    "True": True,
    "False": False,
}


class UnsafeExpressionError(ValueError):
    """Raised when an expression or solver violates Athena's sandbox rules."""


def _eval_node(node: ast.AST, env: Mapping[str, Any]) -> Any:
    if isinstance(node, ast.Expression):
        return _eval_node(node.body, env)
    if isinstance(node, ast.Constant):
        if isinstance(node.value, (int, float, str, bool)):
            return node.value
        raise UnsafeExpressionError(f"Unsupported constant type: {type(node.value).__name__}")
    if isinstance(node, ast.Name):
        if node.id.startswith("_"):
            raise UnsafeExpressionError(f"Private identifier forbidden: {node.id}")
        if node.id in env:
            return env[node.id]
        if node.id in SAFE_CONSTANTS:
            return SAFE_CONSTANTS[node.id]
        raise UnsafeExpressionError(f"Unknown variable in expression: {node.id}")
    if isinstance(node, ast.UnaryOp):
        val = _eval_node(node.operand, env)
        if isinstance(node.op, ast.UAdd):
            return +val
        if isinstance(node.op, ast.USub):
            return -val
        if isinstance(node.op, ast.Not):
            return not val
        raise UnsafeExpressionError(f"Unsupported unary operator: {type(node.op).__name__}")
    if isinstance(node, ast.BinOp):
        left = _eval_node(node.left, env)
        right = _eval_node(node.right, env)
        if isinstance(node.op, ast.Add):
            return left + right
        if isinstance(node.op, ast.Sub):
            return left - right
        if isinstance(node.op, ast.Mult):
            return left * right
        if isinstance(node.op, ast.Div):
            return left / right
        if isinstance(node.op, ast.FloorDiv):
            return left // right
        if isinstance(node.op, ast.Mod):
            return left % right
        if isinstance(node.op, ast.BitXor):
            return int(left) ^ int(right)
        if isinstance(node.op, ast.BitAnd):
            return int(left) & int(right)
        if isinstance(node.op, ast.BitOr):
            return int(left) | int(right)
        if isinstance(node.op, ast.Pow):
            if isinstance(right, (int, float)) and abs(right) > 1000:
                raise UnsafeExpressionError("Exponent magnitude exceeds safety bound")
            return left ** right
        raise UnsafeExpressionError(f"Unsupported binary operator: {type(node.op).__name__}")
    if isinstance(node, ast.BoolOp):
        if isinstance(node.op, ast.And):
            return all(_eval_node(v, env) for v in node.values)
        if isinstance(node.op, ast.Or):
            return any(_eval_node(v, env) for v in node.values)
        raise UnsafeExpressionError("Unsupported boolean operator")
    if isinstance(node, ast.Compare):
        left = _eval_node(node.left, env)
        for op, comparator in zip(node.ops, node.comparators):
            right = _eval_node(comparator, env)
            ok = (
                (left == right) if isinstance(op, ast.Eq)
                else (left != right) if isinstance(op, ast.NotEq)
                else (left < right) if isinstance(op, ast.Lt)
                else (left <= right) if isinstance(op, ast.LtE)
                else (left > right) if isinstance(op, ast.Gt)
                else (left >= right) if isinstance(op, ast.GtE)
                else None
            )
            if ok is None:
                raise UnsafeExpressionError(f"Unsupported comparison: {type(op).__name__}")
            if not ok:
                return False
            left = right
        return True
    if isinstance(node, ast.IfExp):
        return _eval_node(node.body, env) if _eval_node(node.test, env) else _eval_node(node.orelse, env)
    if isinstance(node, ast.Call):
        if not isinstance(node.func, ast.Name) or node.keywords:
            raise UnsafeExpressionError("Only direct positional calls to allowlisted functions are permitted")
        fn = SAFE_FUNCTIONS.get(node.func.id)
        if fn is None:
            raise UnsafeExpressionError(f"Function not allowlisted: {node.func.id}")
        args = [_eval_node(arg, env) for arg in node.args]
        return fn(*args)
    raise UnsafeExpressionError(f"Forbidden AST construct in expression: {type(node).__name__}")


def eval_expr(expr: str, env: Mapping[str, Any]) -> Any:
    """Safely evaluate a pure mathematical/formatting expression against `env`."""
    try:
        parsed = ast.parse(expr, mode="eval")
    except SyntaxError as exc:
        raise UnsafeExpressionError(f"Invalid expression syntax {expr!r}: {exc}") from exc
    return _eval_node(parsed, env)


def _sample_one(spec: Mapping[str, Any], rng: random.Random) -> Any:
    dist = spec.get("dist", "choice")
    if dist == "int":
        return rng.randint(int(spec["min"]), int(spec["max"]))
    if dist == "uniform":
        val = rng.uniform(float(spec["min"]), float(spec["max"]))
        decimals = int(spec.get("round", 4))
        return round(val, decimals)
    if dist == "grid":
        low = float(spec["min"])
        high = float(spec["max"])
        step = float(spec["step"])
        steps = max(0, int(round((high - low) / step)))
        pick = low + rng.randint(0, steps) * step
        return round(pick, 6)
    if dist == "choice":
        values = list(spec["values"])
        if not values:
            raise ValueError("Empty choice values")
        return rng.choice(values)
    raise ValueError(f"Unknown parameter distribution: {dist!r}")


def sample_declarative_params(generator: Mapping[str, Any], rng: random.Random) -> Dict[str, Any]:
    """Sample `params`, compute `derived` expressions in order, and enforce optional `where` filter."""
    param_specs = generator.get("params", {})
    derived_specs = generator.get("derived", {})
    where_expr = generator.get("where")

    for _ in range(200):
        env: Dict[str, Any] = {}
        for name, spec in param_specs.items():
            env[name] = _sample_one(spec, rng)
        for name, expr in derived_specs.items():
            val = eval_expr(str(expr), env)
            if isinstance(val, float):
                val = round(val, 6)
            env[name] = val
        if not where_expr or bool(eval_expr(str(where_expr), env)):
            return env
    raise ValueError(f"Generator failed to satisfy 'where' constraint ({where_expr!r}) within 200 tries")


_PLACEHOLDER_RE = re.compile(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}")


def render_template(template: str, env: Mapping[str, Any]) -> str:
    """Substitute `{{var}}` placeholders cleanly from sampled parameters."""
    def _replace(match: re.Match[str]) -> str:
        key = match.group(1)
        if key not in env:
            raise KeyError(f"Missing template variable {{{{{key}}}}}")
        val = env[key]
        if isinstance(val, float):
            # Strip trailing floating-point noise while keeping clean decimals.
            text = f"{val:.6f}".rstrip("0").rstrip(".")
            return text
        return str(val)

    return _PLACEHOLDER_RE.sub(_replace, template)


# ---------------------------------------------------------------------------
# Tier-2 Pure Solver AST Security Auditor
# ---------------------------------------------------------------------------

ALLOWED_SOLVER_IMPORTS: Set[str] = {"math", "decimal", "fractions", "statistics"}
FORBIDDEN_SOLVER_CALLS: Set[str] = {
    "open", "exec", "eval", "compile", "__import__", "getattr", "setattr",
    "delattr", "globals", "locals", "vars", "input", "breakpoint", "memoryview",
}


def audit_solver_source(source: str, filename: str = "<solver>") -> List[str]:
    """Static AST security check ensuring a solver file contains zero I/O or impure imports."""
    try:
        tree = ast.parse(source, filename=filename)
    except SyntaxError as exc:
        return [f"{filename}:{exc.lineno}: syntax error: {exc.msg}"]

    errors: List[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root not in ALLOWED_SOLVER_IMPORTS:
                    errors.append(f"{filename}:{node.lineno}: forbidden import '{alias.name}'")
        elif isinstance(node, ast.ImportFrom):
            mod = (node.module or "").split(".")[0]
            if node.level != 0 or mod not in ALLOWED_SOLVER_IMPORTS:
                errors.append(f"{filename}:{node.lineno}: forbidden import from '{node.module}'")
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("_"):
                errors.append(f"{filename}:{node.lineno}: private/dunder attribute '{node.attr}' forbidden")
        elif isinstance(node, ast.Name):
            if node.id.startswith("__"):
                errors.append(f"{filename}:{node.lineno}: dunder identifier '{node.id}' forbidden")
            if node.id in FORBIDDEN_SOLVER_CALLS:
                errors.append(f"{filename}:{node.lineno}: forbidden builtin '{node.id}'")
    return errors


def load_verified_solver(course_dir: Path, spec: str) -> Callable[..., Dict[str, Any]]:
    """Load `solvers/module.py::fn_name` only after passing static AST audit and path containment."""
    if "::" not in spec:
        raise UnsafeExpressionError(f"Solver reference must have form 'solvers/file.py::function', got {spec!r}")
    rel_path, fn_name = spec.split("::", 1)
    if fn_name.startswith("_"):
        raise UnsafeExpressionError("Solver function name cannot start with '_'")

    course_root = course_dir.resolve()
    solvers_root = (course_root / "solvers").resolve()
    target = (course_root / rel_path).resolve()
    if not str(target).startswith(str(solvers_root) + "/") or not target.is_file() or target.is_symlink():
        raise UnsafeExpressionError(f"Solver path must reside directly inside solvers/: {rel_path!r}")

    source = target.read_text(encoding="utf-8")
    violations = audit_solver_source(source, str(rel_path))
    if violations:
        raise UnsafeExpressionError("Solver failed AST sandbox audit: " + "; ".join(violations))

    mod_spec = importlib.util.spec_from_file_location(f"athena_solver_{target.stem}", target)
    if mod_spec is None or mod_spec.loader is None:
        raise UnsafeExpressionError(f"Unable to load solver module {rel_path!r}")
    module = importlib.util.module_from_spec(mod_spec)
    mod_spec.loader.exec_module(module)
    fn = getattr(module, fn_name, None)
    if not callable(fn):
        raise UnsafeExpressionError(f"Callable {fn_name!r} not found in {rel_path!r}")
    return fn
