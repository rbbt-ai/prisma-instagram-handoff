#!/usr/bin/env python3
"""
Tenant configuration loader for the rbbt.social multi-tenant whitelabel.

Reads ``tenants/<slug>/tenant.json``, validates it against
``tenants/_template/tenant.schema.json`` (JSON Schema Draft-07) and returns a
hydrated ``Tenant`` dataclass.

No Flask / Supabase / network imports — this module is the foundation layer and
must be safe to import from any process (ETL, CLI, backend, tests).

Dependencies:
    * Python standard library
    * ``jsonschema`` (install with ``pip install jsonschema``)

CLI smoke test:
    python config/tenant_loader.py --tenant _template
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

# REPO_ROOT = parent of the directory containing this file (config/).
REPO_ROOT: Path = Path(__file__).resolve().parent.parent
TENANTS_DIR: Path = REPO_ROOT / "tenants"
SCHEMA_PATH: Path = TENANTS_DIR / "_template" / "tenant.schema.json"


# --------------------------------------------------------------------------- #
# Exceptions
# --------------------------------------------------------------------------- #


class TenantError(Exception):
    """Base class for tenant configuration errors."""


class TenantNotFoundError(TenantError):
    """Raised when the tenant directory or tenant.json file is missing."""


class TenantConfigError(TenantError):
    """Raised when a tenant.json fails schema validation or cannot be parsed."""


# --------------------------------------------------------------------------- #
# Dataclasses
# --------------------------------------------------------------------------- #


@dataclass
class BrandColors:
    primary: str
    accent: str
    bg: str
    positive: str
    negative: str


@dataclass
class Features:
    sentiment_analysis: bool
    purchase_intent: bool
    pdf_reports: bool
    chat_agent: bool
    ai_replies: bool


@dataclass
class Tenant:
    id: str
    slug: str
    display_name: str
    ig_user_id: str
    ig_username: str
    fb_page_id: str
    ad_account_id: str
    locale: str
    timezone: str
    brand_colors: BrandColors
    logo_path: str
    voice_path: str
    products_path: str
    features: Features

    def to_dict(self) -> dict[str, Any]:
        """Serialize back to a plain dict matching the JSON schema."""
        return asdict(self)


# --------------------------------------------------------------------------- #
# Internal helpers
# --------------------------------------------------------------------------- #


def _load_schema() -> dict[str, Any]:
    if not SCHEMA_PATH.exists():
        raise TenantConfigError(
            f"Tenant JSON schema not found at {SCHEMA_PATH}. "
            "The _template directory must ship a tenant.schema.json."
        )
    try:
        with SCHEMA_PATH.open("r", encoding="utf-8") as fh:
            return json.load(fh)
    except json.JSONDecodeError as exc:
        raise TenantConfigError(
            f"tenant.schema.json at {SCHEMA_PATH} is not valid JSON: {exc}"
        ) from exc


def _validate(payload: dict[str, Any], *, source: Path) -> None:
    try:
        import jsonschema  # type: ignore
        from jsonschema import Draft7Validator
    except ImportError as exc:
        raise TenantConfigError(
            "The 'jsonschema' package is required to validate tenant configs. "
            "Install it with: pip install jsonschema"
        ) from exc

    schema = _load_schema()
    validator = Draft7Validator(schema)
    errors = sorted(validator.iter_errors(payload), key=lambda e: list(e.path))
    if errors:
        lines = [f"Tenant config at {source} failed schema validation:"]
        for err in errors:
            pointer = "/".join(str(p) for p in err.absolute_path) or "<root>"
            lines.append(f"  - [{pointer}] {err.message}")
        raise TenantConfigError("\n".join(lines))


def _hydrate(payload: dict[str, Any]) -> Tenant:
    brand = payload["brand_colors"]
    feats = payload["features"]
    return Tenant(
        id=payload["id"],
        slug=payload["slug"],
        display_name=payload["display_name"],
        ig_user_id=payload["ig_user_id"],
        ig_username=payload["ig_username"],
        fb_page_id=payload["fb_page_id"],
        ad_account_id=payload["ad_account_id"],
        locale=payload["locale"],
        timezone=payload["timezone"],
        brand_colors=BrandColors(
            primary=brand["primary"],
            accent=brand["accent"],
            bg=brand["bg"],
            positive=brand["positive"],
            negative=brand["negative"],
        ),
        logo_path=payload["logo_path"],
        voice_path=payload["voice_path"],
        products_path=payload["products_path"],
        features=Features(
            sentiment_analysis=feats["sentiment_analysis"],
            purchase_intent=feats["purchase_intent"],
            pdf_reports=feats["pdf_reports"],
            chat_agent=feats["chat_agent"],
            ai_replies=feats["ai_replies"],
        ),
    )


# --------------------------------------------------------------------------- #
# Public API
# --------------------------------------------------------------------------- #


def tenant_dir(slug: str) -> Path:
    """Return the absolute path to a tenant directory (no existence check)."""
    return TENANTS_DIR / slug


def load_tenant(slug: str) -> Tenant:
    """Load and validate a tenant config by slug.

    Raises:
        TenantNotFoundError: when the directory or tenant.json is missing.
        TenantConfigError: when the payload fails JSON parsing or schema validation.
    """
    tdir = tenant_dir(slug)
    if not tdir.is_dir():
        raise TenantNotFoundError(
            f"Tenant directory not found for slug '{slug}': expected {tdir}"
        )
    tfile = tdir / "tenant.json"
    if not tfile.is_file():
        raise TenantNotFoundError(
            f"tenant.json not found for slug '{slug}': expected {tfile}"
        )

    try:
        with tfile.open("r", encoding="utf-8") as fh:
            payload = json.load(fh)
    except json.JSONDecodeError as exc:
        raise TenantConfigError(
            f"tenant.json at {tfile} is not valid JSON: {exc}"
        ) from exc

    _validate(payload, source=tfile)
    return _hydrate(payload)


def list_tenants() -> list[str]:
    """Return all tenant slugs that have a valid tenant.json.

    Skips the ``_template`` placeholder. Silently skips directories whose
    tenant.json fails to load so callers can iterate production tenants even
    if a WIP tenant is broken.
    """
    if not TENANTS_DIR.is_dir():
        return []
    slugs: list[str] = []
    for child in sorted(TENANTS_DIR.iterdir()):
        if not child.is_dir():
            continue
        if child.name == "_template":
            continue
        if not (child / "tenant.json").is_file():
            continue
        try:
            load_tenant(child.name)
        except TenantError:
            continue
        slugs.append(child.name)
    return slugs


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #


def _main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Load and print a tenant config (smoke test)."
    )
    parser.add_argument(
        "--tenant",
        required=False,
        help="Tenant slug under tenants/. If omitted, lists all tenants.",
    )
    args = parser.parse_args(argv)

    if args.tenant is None:
        slugs = list_tenants()
        print(f"Found {len(slugs)} tenant(s) under {TENANTS_DIR}:")
        for s in slugs:
            print(f"  - {s}")
        return 0

    try:
        tenant = load_tenant(args.tenant)
    except TenantNotFoundError as exc:
        print(f"[NOT FOUND] {exc}", file=sys.stderr)
        return 1
    except TenantConfigError as exc:
        print(f"[INVALID]\n{exc}", file=sys.stderr)
        return 1

    print(tenant)
    return 0


if __name__ == "__main__":
    raise SystemExit(_main())
