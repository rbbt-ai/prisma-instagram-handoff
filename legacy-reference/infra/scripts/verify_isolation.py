#!/usr/bin/env python3
"""
Multi-tenant Instagram account isolation verifier.

Ported from ``rbbt_social_thiago/tools/verify_account_isolation.py``.
Generalizes the single-tenant @thiago_freire whitelist into a data-driven
whitelist/blacklist loaded from ``config/ALLOWED_IG_IDS.json``.

Usage:
    # Validate a specific tenant's tenant.json against the whitelist/blacklist
    python infra/scripts/verify_isolation.py --tenant <slug>

    # Validate every tenant under tenants/
    python infra/scripts/verify_isolation.py --all

    # Backward-compat: validate the current process env vars
    # (INSTAGRAM_USER_ID / INSTAGRAM_BUSINESS_ID / FACEBOOK_PAGE_ID)
    python infra/scripts/verify_isolation.py --env

Exit codes:
    0 — all checks passed
    2 — at least one violation
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

# Make `config.tenant_loader` importable regardless of cwd.
_THIS_FILE = Path(__file__).resolve()
REPO_ROOT = _THIS_FILE.parent.parent.parent  # infra/scripts/ -> infra/ -> repo
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from config.tenant_loader import (  # noqa: E402
    Tenant,
    TenantConfigError,
    TenantNotFoundError,
    list_tenants,
    load_tenant,
)

ALLOWED_IDS_PATH = REPO_ROOT / "config" / "ALLOWED_IG_IDS.json"


# --------------------------------------------------------------------------- #
# Whitelist / blacklist loading
# --------------------------------------------------------------------------- #


class IsolationConfigError(RuntimeError):
    pass


class IsolationViolation(RuntimeError):
    pass


def _load_allowed() -> dict[str, Any]:
    if not ALLOWED_IDS_PATH.is_file():
        raise IsolationConfigError(
            f"ALLOWED_IG_IDS.json not found at {ALLOWED_IDS_PATH}"
        )
    try:
        with ALLOWED_IDS_PATH.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
    except json.JSONDecodeError as exc:
        raise IsolationConfigError(
            f"ALLOWED_IG_IDS.json is not valid JSON: {exc}"
        ) from exc

    if not isinstance(data, dict):
        raise IsolationConfigError(
            "ALLOWED_IG_IDS.json must be an object with 'whitelist' and 'blacklist'"
        )
    if "whitelist" not in data or not isinstance(data["whitelist"], list):
        raise IsolationConfigError(
            "ALLOWED_IG_IDS.json is missing a list field 'whitelist'"
        )
    if "blacklist" not in data or not isinstance(data["blacklist"], list):
        raise IsolationConfigError(
            "ALLOWED_IG_IDS.json is missing a list field 'blacklist'"
        )
    return data


def _whitelist_ig_ids(allowed: dict[str, Any]) -> set[str]:
    """Return the set of non-empty ig_user_ids in the whitelist."""
    ids: set[str] = set()
    for entry in allowed["whitelist"]:
        if not isinstance(entry, dict):
            continue
        value = entry.get("ig_user_id")
        if isinstance(value, str) and value:
            ids.add(value)
    return ids


def _blacklist_ids(allowed: dict[str, Any]) -> set[str]:
    return {str(x) for x in allowed["blacklist"] if isinstance(x, (str, int))}


# --------------------------------------------------------------------------- #
# Core checks
# --------------------------------------------------------------------------- #


def _check_id(
    *,
    label: str,
    value: str | None,
    whitelist: set[str],
    blacklist: set[str],
    allow_empty: bool,
    errors: list[str],
) -> None:
    if value is None or value == "":
        if allow_empty:
            return
        errors.append(f"[MISSING] {label} is not set")
        return
    if value in blacklist:
        errors.append(
            f"[FORBIDDEN] {label}={value} is explicitly blacklisted in "
            "config/ALLOWED_IG_IDS.json"
        )
        return
    if whitelist and value not in whitelist:
        errors.append(
            f"[NOT WHITELISTED] {label}={value} is not in the whitelist "
            "(config/ALLOWED_IG_IDS.json)"
        )


def assert_tenant_allowed(tenant: Tenant) -> None:
    """Raise IsolationViolation if the tenant violates whitelist/blacklist.

    The _template slug (and any tenant with empty IG fields) is intentionally
    skipped for IG id checks so the template survives verification; however
    any *non-empty* id is still checked against the blacklist.
    """
    allowed = _load_allowed()
    whitelist = _whitelist_ig_ids(allowed)
    blacklist = _blacklist_ids(allowed)
    is_placeholder = tenant.slug == "_template"

    errors: list[str] = []
    _check_id(
        label=f"tenant[{tenant.slug}].ig_user_id",
        value=tenant.ig_user_id,
        whitelist=whitelist,
        blacklist=blacklist,
        allow_empty=is_placeholder,
        errors=errors,
    )
    # Page ID and ad account ID are only checked against the blacklist: the
    # whitelist is keyed by IG user id (one per tenant) and cross-checking FB
    # pages there would require a different structure.
    _check_id(
        label=f"tenant[{tenant.slug}].fb_page_id",
        value=tenant.fb_page_id,
        whitelist=set(),  # blacklist-only
        blacklist=blacklist,
        allow_empty=is_placeholder,
        errors=errors,
    )
    _check_id(
        label=f"tenant[{tenant.slug}].ad_account_id",
        value=tenant.ad_account_id,
        whitelist=set(),  # blacklist-only
        blacklist=blacklist,
        allow_empty=is_placeholder,
        errors=errors,
    )

    if errors:
        raise IsolationViolation(
            "Isolation violation for tenant '"
            + tenant.slug
            + "':\n"
            + "\n".join(f"  - {e}" for e in errors)
        )


def verify_env_isolation(env: dict[str, str] | None = None) -> list[str]:
    """Verify that INSTAGRAM_* env vars are in the whitelist and not blacklisted.

    Returns a list of error messages (empty on success). This is the
    backward-compat path mimicking the old single-tenant thiago guard.
    """
    env = dict(env if env is not None else os.environ)
    allowed = _load_allowed()
    whitelist = _whitelist_ig_ids(allowed)
    blacklist = _blacklist_ids(allowed)

    errors: list[str] = []
    for var in ("INSTAGRAM_USER_ID", "INSTAGRAM_BUSINESS_ID"):
        _check_id(
            label=var,
            value=env.get(var),
            whitelist=whitelist,
            blacklist=blacklist,
            allow_empty=False,
            errors=errors,
        )
    # FACEBOOK_PAGE_ID only blacklist-checked (whitelist is indexed by IG id).
    _check_id(
        label="FACEBOOK_PAGE_ID",
        value=env.get("FACEBOOK_PAGE_ID"),
        whitelist=set(),
        blacklist=blacklist,
        allow_empty=True,
        errors=errors,
    )
    return errors


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #


def _banner(title: str, *, stream=sys.stderr) -> None:
    print("=" * 60, file=stream)
    print(title, file=stream)
    print("=" * 60, file=stream)


def _run_tenant(slug: str) -> int:
    try:
        tenant = load_tenant(slug)
    except TenantNotFoundError as exc:
        _banner("ACCOUNT ISOLATION VIOLATION")
        print(f"[NOT FOUND] {exc}", file=sys.stderr)
        return 2
    except TenantConfigError as exc:
        _banner("ACCOUNT ISOLATION VIOLATION")
        print(f"[INVALID TENANT CONFIG]\n{exc}", file=sys.stderr)
        return 2

    try:
        assert_tenant_allowed(tenant)
    except IsolationViolation as exc:
        _banner("ACCOUNT ISOLATION VIOLATION")
        print(str(exc), file=sys.stderr)
        print(
            "\nFix config/ALLOWED_IG_IDS.json or the tenant's tenant.json "
            "and run again.",
            file=sys.stderr,
        )
        return 2

    print(
        f"[OK] Tenant '{tenant.slug}' isolation verified"
        + (
            f" (ig_user_id={tenant.ig_user_id})"
            if tenant.ig_user_id
            else " (placeholder tenant, IG ids skipped)"
        )
    )
    return 0


def _run_all() -> int:
    slugs = list_tenants()
    if not slugs:
        print(
            "[WARN] No tenants found under tenants/ (ignoring _template).",
            file=sys.stderr,
        )
        return 0
    failed = 0
    for slug in slugs:
        rc = _run_tenant(slug)
        if rc != 0:
            failed += 1
    if failed:
        print(
            f"\n[FAIL] {failed}/{len(slugs)} tenant(s) failed isolation checks.",
            file=sys.stderr,
        )
        return 2
    print(f"\n[OK] All {len(slugs)} tenant(s) passed isolation checks.")
    return 0


def _run_env() -> int:
    # Try loading a .env file if python-dotenv is available (optional).
    try:
        from dotenv import load_dotenv  # type: ignore

        for candidate in (REPO_ROOT / ".env", REPO_ROOT / "backend" / ".env"):
            if candidate.exists():
                load_dotenv(candidate, override=False)
    except ImportError:
        pass

    errors = verify_env_isolation()
    if errors:
        _banner("ACCOUNT ISOLATION VIOLATION")
        print(
            "The current environment's Instagram IDs failed the whitelist check:\n",
            file=sys.stderr,
        )
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        print(
            "\nFix the .env file(s) and run again. Allowed IDs are declared in "
            "config/ALLOWED_IG_IDS.json.",
            file=sys.stderr,
        )
        return 2

    print("[OK] Process environment isolation verified")
    for var in ("INSTAGRAM_USER_ID", "INSTAGRAM_BUSINESS_ID", "FACEBOOK_PAGE_ID"):
        val = os.getenv(var)
        if val:
            print(f"     {var}={val}")
    return 0


def _main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify Instagram account isolation for rbbt.social tenants.",
    )
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--tenant", help="Validate a single tenant by slug.")
    group.add_argument(
        "--all",
        action="store_true",
        help="Validate every tenant under tenants/ (skipping _template).",
    )
    group.add_argument(
        "--env",
        action="store_true",
        help="Validate the current process environment variables.",
    )
    args = parser.parse_args(argv)

    try:
        if args.tenant:
            return _run_tenant(args.tenant)
        if args.all:
            return _run_all()
        if args.env:
            return _run_env()
    except IsolationConfigError as exc:
        _banner("ISOLATION CONFIG ERROR")
        print(str(exc), file=sys.stderr)
        return 2
    return 2  # unreachable


if __name__ == "__main__":
    raise SystemExit(_main())
