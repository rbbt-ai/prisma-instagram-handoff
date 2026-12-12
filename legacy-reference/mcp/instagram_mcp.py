"""
Instagram/Facebook MCP Server — Multi-Tenant Whitelabel Edition
Provides access to Meta's business APIs through MCP protocol.

Ported from rbbt_social_thiago/instagram_mcp.py with tenant-aware config.

Dependencies (do NOT auto-install):
    pip install fastmcp requests python-dotenv jsonschema
"""

import sys
import os
import argparse
import time
import json
import logging
from typing import Dict, Any, Optional, List
from pathlib import Path

import requests
import asyncio
from fastmcp import FastMCP
from dotenv import load_dotenv

# ---------------------------------------------------------------------------
# Repo root on sys.path so config.tenant_loader resolves
# ---------------------------------------------------------------------------
_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _REPO_ROOT not in sys.path:
    sys.path.insert(0, _REPO_ROOT)

logger = logging.getLogger("instagram_mcp")

# ---------------------------------------------------------------------------
# Load shared .env (non-tenant env vars like SUPABASE_URL)
# ---------------------------------------------------------------------------
load_dotenv(os.path.join(_REPO_ROOT, ".env"), override=False)


class InstagramConfig:
    """Configuration for Instagram API access.

    Supports two modes:
    1. **Tenant mode** (tenant_slug provided): loads credentials from
       ``config.tenant_loader.load_tenant(slug)`` and
       ``tenants/<slug>/.env.tenant``.  Runs the generic
       ``infra.scripts.verify_isolation.assert_tenant_allowed()`` guard.
    2. **Env-var mode** (no tenant_slug): reads ``INSTAGRAM_ACCESS_TOKEN``,
       ``INSTAGRAM_USER_ID``, etc. from the process environment.  Still
       validates against the whitelist/blacklist via
       ``verify_isolation.verify_env_isolation()``.
    """

    def __init__(self, tenant_slug: str = None):
        self.graph_api_version = "v22.0"
        self.graph_api_base = f"https://graph.facebook.com/{self.graph_api_version}"

        if tenant_slug:
            self._init_from_tenant(tenant_slug)
        else:
            self._init_from_env()

    # ------------------------------------------------------------------ #
    # Tenant mode
    # ------------------------------------------------------------------ #
    def _init_from_tenant(self, slug: str) -> None:
        from config.tenant_loader import load_tenant, tenant_dir
        from infra.scripts.verify_isolation import assert_tenant_allowed

        tenant = load_tenant(slug)

        # Load .env.tenant (INSTAGRAM_ACCESS_TOKEN, FACEBOOK_PAGE_ID, etc.)
        tenant_env_path = tenant_dir(slug) / ".env.tenant"
        if tenant_env_path.is_file():
            load_dotenv(str(tenant_env_path), override=True)

        self.access_token = os.getenv("INSTAGRAM_ACCESS_TOKEN")
        self.user_id = tenant.ig_user_id or os.getenv("INSTAGRAM_USER_ID")
        self.business_id = tenant.ig_user_id or os.getenv("INSTAGRAM_BUSINESS_ID")
        self.facebook_page_id = tenant.fb_page_id or os.getenv("FACEBOOK_PAGE_ID")
        self.system_user_id = os.getenv("SYSTEM_USER_ID")

        if not self.access_token:
            raise ValueError(
                f"INSTAGRAM_ACCESS_TOKEN must be set in tenants/{slug}/.env.tenant "
                "or in the process environment"
            )
        if not self.user_id:
            raise ValueError(
                f"ig_user_id must be set in tenants/{slug}/tenant.json "
                "or INSTAGRAM_USER_ID in the environment"
            )
        if not self.business_id:
            raise ValueError(
                f"INSTAGRAM_BUSINESS_ID must be set for tenant '{slug}'"
            )

        # Generic multi-tenant isolation guard
        assert_tenant_allowed(tenant)
        logger.info(
            "[tenant=%s] InstagramConfig loaded (ig_user_id=%s)",
            slug, self.user_id,
        )

    # ------------------------------------------------------------------ #
    # Env-var fallback (standalone / backward-compat)
    # ------------------------------------------------------------------ #
    def _init_from_env(self) -> None:
        from infra.scripts.verify_isolation import verify_env_isolation

        self.access_token = os.getenv("INSTAGRAM_ACCESS_TOKEN")
        self.user_id = os.getenv("INSTAGRAM_USER_ID")
        self.business_id = os.getenv("INSTAGRAM_BUSINESS_ID")
        self.facebook_page_id = os.getenv("FACEBOOK_PAGE_ID")
        self.system_user_id = os.getenv("SYSTEM_USER_ID")

        if not self.access_token:
            raise ValueError("INSTAGRAM_ACCESS_TOKEN must be set in .env file")
        if not self.user_id:
            raise ValueError("INSTAGRAM_USER_ID must be set in .env file")
        if not self.business_id:
            raise ValueError("INSTAGRAM_BUSINESS_ID must be set in .env file")

        # Validate env vars against whitelist/blacklist
        errors = verify_env_isolation()
        if errors:
            raise RuntimeError(
                "[ACCOUNT ISOLATION VIOLATION] "
                + "; ".join(errors)
            )
        logger.info(
            "InstagramConfig loaded from env (ig_user_id=%s)", self.user_id
        )


class InstagramMCP:
    """Main Instagram MCP server class"""

    def __init__(self, tenant_slug: str = None):
        self.config = InstagramConfig(tenant_slug=tenant_slug)
        self.last_api_call = 0
        self.min_delay = 0.5  # 500ms mandatory delay between API calls
        self._page_token = None
        self._page_token_expiry = 0

    async def api_request(self, endpoint: str, params: Dict[str, Any] = None, method: str = "GET", retry_count: int = 0) -> Dict[str, Any]:
        """
        Make authenticated request to Facebook Graph API with rate limiting and error handling

        Args:
            endpoint: API endpoint to call
            params: Query parameters
            method: HTTP method (GET, POST, DELETE)
            retry_count: Current retry attempt (used internally)

        Returns:
            API response as dictionary

        Raises:
            Exception: On API errors after retry attempts exhausted
        """
        # Enforce rate limiting - 0.5s mandatory delay between API calls
        current_time = time.time()
        elapsed = current_time - self.last_api_call
        if elapsed < self.min_delay:
            sleep_time = self.min_delay - elapsed
            await asyncio.sleep(sleep_time)

        if params is None:
            params = {}

        params["access_token"] = self.config.access_token
        url = f"{self.config.graph_api_base}/{endpoint}"

        try:
            # Make the API request
            if method == "GET":
                response = requests.get(url, params=params)
            elif method == "POST":
                response = requests.post(url, data=params)
            elif method == "DELETE":
                response = requests.delete(url, params=params)
            else:
                raise ValueError(f"Unsupported HTTP method: {method}")

            # Update last API call time
            self.last_api_call = time.time()

            # Handle rate limiting (HTTP 429) with exponential backoff
            if response.status_code == 429:
                if retry_count < 3:
                    # Exponential backoff: 0.5s, 1s, 2s, 4s
                    backoff_time = (2 ** retry_count) * self.min_delay
                    print(f"Rate limit hit. Retrying after {backoff_time}s (attempt {retry_count + 1}/3)")
                    await asyncio.sleep(backoff_time)
                    return await self.api_request(endpoint, params, method, retry_count + 1)
                else:
                    raise Exception(f"Rate limit exceeded after {retry_count} retries. Response: {response.text}")

            # Handle server errors (5xx) with retry
            elif response.status_code >= 500:
                if retry_count < 2:
                    backoff_time = (2 ** retry_count) * self.min_delay
                    print(f"Server error {response.status_code}. Retrying after {backoff_time}s (attempt {retry_count + 1}/2)")
                    await asyncio.sleep(backoff_time)
                    return await self.api_request(endpoint, params, method, retry_count + 1)
                else:
                    raise Exception(f"Server error after {retry_count} retries: {response.status_code} - {response.text}")

            # Check for success status codes
            if response.status_code not in [200, 201]:
                raise Exception(f"API request failed: {response.status_code} - {response.text}")

            # Parse rate limit headers if available
            self._check_rate_limit_headers(response)

            return response.json()

        except requests.exceptions.RequestException as e:
            # Handle network errors with retry
            if retry_count < 2:
                backoff_time = (2 ** retry_count) * self.min_delay
                print(f"Network error: {str(e)}. Retrying after {backoff_time}s (attempt {retry_count + 1}/2)")
                await asyncio.sleep(backoff_time)
                return await self.api_request(endpoint, params, method, retry_count + 1)
            raise Exception(f"Request failed after retries: {str(e)}")

    def _check_rate_limit_headers(self, response):
        """Monitor Instagram rate limit headers for proactive throttling"""
        usage_header = response.headers.get('X-App-Usage')
        business_usage = response.headers.get('X-Business-Use-Case-Usage')

        if usage_header:
            try:
                usage = json.loads(usage_header)
                # Log high usage warnings
                for metric, value in usage.items():
                    if value > 80:
                        print(f"WARNING: High API usage for {metric}: {value}%")
            except:
                pass

        if business_usage:
            try:
                usage = json.loads(business_usage)
                # Monitor business use case limits
                for use_case, data in usage.items():
                    if isinstance(data, list) and len(data) > 0:
                        for item in data:
                            if item.get('estimated_time_to_regain_access', 0) > 0:
                                print(f"WARNING: Rate limit approaching for {use_case}")
            except:
                pass

    async def get_page_token(self) -> str:
        """Get Facebook Page Access Token from System User Token.
        Uses the System User's /accounts endpoint to retrieve the Page token."""
        if self._page_token and time.time() < self._page_token_expiry:
            return self._page_token

        if not self.config.system_user_id:
            raise Exception("SYSTEM_USER_ID must be set in .env for messaging features")
        if not self.config.facebook_page_id:
            raise Exception("FACEBOOK_PAGE_ID must be set in .env for messaging features")

        result = await self.api_request(
            f"{self.config.system_user_id}/accounts"
        )

        for page in result.get('data', []):
            if page.get('id') == self.config.facebook_page_id:
                self._page_token = page['access_token']
                self._page_token_expiry = time.time() + 3600  # Cache 1 hour
                return self._page_token

        raise Exception(f"Page {self.config.facebook_page_id} not found in system user accounts")

    async def messaging_api_request(self, endpoint: str, data: dict = None, params: dict = None, method: str = "GET", retry_count: int = 0) -> dict:
        """Make authenticated request using Page Token for messaging endpoints.
        POST requests are form-encoded (required by Messaging API).
        Includes retry logic with exponential backoff for 429 and 5xx errors."""
        page_token = await self.get_page_token()

        # Enforce rate limiting
        current_time = time.time()
        elapsed = current_time - self.last_api_call
        if elapsed < self.min_delay:
            await asyncio.sleep(self.min_delay - elapsed)

        url = f"{self.config.graph_api_base}/{endpoint}"

        try:
            if method == "GET":
                if params is None:
                    params = {}
                params["access_token"] = page_token
                response = requests.get(url, params=params)
            elif method == "POST":
                if data is None:
                    data = {}
                data["access_token"] = page_token
                response = requests.post(url, data=data)  # form-encoded, NOT json
            elif method == "DELETE":
                if params is None:
                    params = {}
                params["access_token"] = page_token
                response = requests.delete(url, params=params)
            else:
                raise ValueError(f"Unsupported HTTP method: {method}")

            self.last_api_call = time.time()

            # Monitor rate limit headers
            self._check_rate_limit_headers(response)

            # Handle rate limiting (HTTP 429) with exponential backoff
            if response.status_code == 429:
                if retry_count < 3:
                    backoff_time = (2 ** retry_count) * self.min_delay
                    print(f"Messaging rate limit hit. Retrying after {backoff_time}s (attempt {retry_count + 1}/3)")
                    await asyncio.sleep(backoff_time)
                    return await self.messaging_api_request(endpoint, data, params, method, retry_count + 1)
                else:
                    raise Exception(f"Rate limit exceeded after {retry_count} retries: {response.text}")

            # Handle server errors (5xx) with retry
            elif response.status_code >= 500:
                if retry_count < 2:
                    backoff_time = (2 ** retry_count) * self.min_delay
                    print(f"Messaging server error {response.status_code}. Retrying after {backoff_time}s (attempt {retry_count + 1}/2)")
                    await asyncio.sleep(backoff_time)
                    return await self.messaging_api_request(endpoint, data, params, method, retry_count + 1)
                else:
                    raise Exception(f"Messaging server error after {retry_count} retries: {response.status_code} - {response.text}")

            if response.status_code not in [200, 201]:
                raise Exception(f"Messaging API error: {response.status_code} - {response.text}")

            return response.json()

        except requests.exceptions.RequestException as e:
            if retry_count < 2:
                backoff_time = (2 ** retry_count) * self.min_delay
                print(f"Messaging network error: {str(e)}. Retrying after {backoff_time}s (attempt {retry_count + 1}/2)")
                await asyncio.sleep(backoff_time)
                return await self.messaging_api_request(endpoint, data, params, method, retry_count + 1)
            raise Exception(f"Messaging request failed after retries: {str(e)}")


# ---------------------------------------------------------------------------
# Initialize MCP server and Instagram handler
# ---------------------------------------------------------------------------

# Parse tenant slug early so it's available at module init
_tenant_slug: Optional[str] = None
if "--tenant" in sys.argv:
    try:
        _idx = sys.argv.index("--tenant")
        _tenant_slug = sys.argv[_idx + 1]
    except (IndexError, ValueError):
        pass

mcp = FastMCP("InstagramMCP")
instagram = InstagramMCP(tenant_slug=_tenant_slug)


# ===================================================================
# 79 MCP Tools — identical signatures to the original
# ===================================================================


@mcp.tool()
async def get_instagram_account_info() -> dict:
    """
    Get comprehensive Instagram business account information including demographics

    Returns:
        Dict containing complete Instagram account details with:
        - Basic account info (id, username, name, biography, website, etc.)
        - Follower metrics (followers_count, follows_count, media_count)
        - Profile details (profile_picture_url, bio, category, etc.)
        - Business information (contact details, location, etc.)
        - Account status and verification info
        - Shopping features availability
        - Account type and permissions
    """
    try:
        # Get comprehensive account data with all available fields for IGUser
        all_fields = [
            # Basic Info (Core Fields)
            "id", "username", "name", "biography", "website",
            # Counts & Metrics
            "followers_count", "follows_count", "media_count",
            # Profile Details
            "profile_picture_url"
        ]

        account_data = await instagram.api_request(
            instagram.config.user_id,
            {"fields": ",".join(all_fields)}
        )

        # Try to get additional demographic insights if available
        demographic_data = {}
        try:
            # Get follower demographics (requires specific permissions)
            demo_result = await instagram.api_request(
                f"{instagram.config.user_id}/insights",
                {
                    "metric": "follower_demographics",
                    "period": "lifetime",
                    "breakdown": "gender"
                }
            )
            demographic_data["follower_demographics_gender"] = demo_result.get("data", [])
        except:
            demographic_data["follower_demographics_gender"] = "Not available - requires additional permissions"

        try:
            # Get audience city demographics
            city_result = await instagram.api_request(
                f"{instagram.config.user_id}/insights",
                {
                    "metric": "audience_city",
                    "period": "lifetime"
                }
            )
            demographic_data["audience_city"] = city_result.get("data", [])
        except:
            demographic_data["audience_city"] = "Not available - requires additional permissions"

        try:
            # Get audience country demographics
            country_result = await instagram.api_request(
                f"{instagram.config.user_id}/insights",
                {
                    "metric": "audience_country",
                    "period": "lifetime"
                }
            )
            demographic_data["audience_country"] = country_result.get("data", [])
        except:
            demographic_data["audience_country"] = "Not available - requires additional permissions"

        try:
            # Get audience age/gender demographics
            age_gender_result = await instagram.api_request(
                f"{instagram.config.user_id}/insights",
                {
                    "metric": "audience_gender_age",
                    "period": "lifetime"
                }
            )
            demographic_data["audience_gender_age"] = age_gender_result.get("data", [])
        except:
            demographic_data["audience_gender_age"] = "Not available - requires additional permissions"

        return {
            "success": True,
            "account": account_data,
            "demographics": demographic_data,
            "fields_retrieved": all_fields,
            "note": "Some fields may be empty if not set or not available for this account type"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def test_connection() -> dict:
    """
    Test the API connection and credentials

    Returns:
        Dict containing connection status
    """
    try:
        # Test basic connection
        test_data = await instagram.api_request(
            instagram.config.user_id,
            {"fields": "id,name"}
        )

        return {
            "success": True,
            "message": "Connection successful",
            "user_info": test_data,
            "config": {
                "api_version": instagram.config.graph_api_version,
                "user_id": instagram.config.user_id,
                "instagram_user_id": instagram.config.user_id,
                "facebook_business_id": instagram.config.business_id
            }
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_media_list(limit: int = 25, media_type: str = "all") -> dict:
    """
    Get list of media from Instagram business account

    Args:
        limit: Number of media items to retrieve (default: 25, max: 100)
        media_type: Type of media to filter (all, image, video, carousel_album)

    Returns:
        Dict containing list of media items
    """
    try:
        params = {
            "fields": "id,media_type,media_product_type,media_url,permalink,caption,timestamp,like_count,comments_count,thumbnail_url",
            "limit": min(limit, 100)
        }

        media_data = await instagram.api_request(
            f"{instagram.config.user_id}/media",
            params
        )

        media_items = media_data.get("data", [])

        # Filter by media type if specified
        if media_type != "all":
            media_items = [item for item in media_items if item.get("media_type", "").lower() == media_type.lower()]

        return {
            "success": True,
            "media_count": len(media_items),
            "media": media_items,
            "paging": media_data.get("paging", {})
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_media_details(media_id: str) -> dict:
    """
    Get detailed information about a specific media item

    Args:
        media_id: Instagram media ID

    Returns:
        Dict containing detailed media information
    """
    try:
        params = {
            "fields": "id,media_type,media_product_type,media_url,permalink,caption,timestamp,like_count,comments_count,thumbnail_url,children,username"
        }

        media_data = await instagram.api_request(media_id, params)

        # If it's a carousel, get children details
        if media_data.get("media_type") == "CAROUSEL_ALBUM" and "children" in media_data:
            children_data = await instagram.api_request(
                f"{media_id}/children",
                {"fields": "id,media_type,media_url,thumbnail_url"}
            )
            media_data["children_details"] = children_data.get("data", [])

        return {
            "success": True,
            "media": media_data
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_media_children(media_id: str) -> dict:
    """
    Get children posts from a carousel album

    Args:
        media_id: Instagram carousel media ID

    Returns:
        Dict containing carousel children details
    """
    try:
        # First verify it's a carousel
        media_info = await instagram.api_request(
            media_id,
            {"fields": "media_type,media_product_type,caption,permalink,timestamp"}
        )

        if media_info.get("media_type") != "CAROUSEL_ALBUM":
            return {
                "success": False,
                "error": f"Media {media_id} is not a carousel album. Type: {media_info.get('media_type', 'Unknown')}"
            }

        # Get children details
        children_data = await instagram.api_request(
            f"{media_id}/children",
            {"fields": "id,media_type,media_url,thumbnail_url,permalink"}
        )

        children = children_data.get("data", [])

        # Get insights for each child if available
        children_with_details = []
        for child in children:
            child_details = {
                "id": child.get("id"),
                "media_type": child.get("media_type"),
                "media_url": child.get("media_url"),
                "thumbnail_url": child.get("thumbnail_url"),
                "permalink": child.get("permalink")
            }

            # Try to get additional details
            try:
                extra_details = await instagram.api_request(
                    child.get("id"),
                    {"fields": "media_type,media_url,thumbnail_url"}
                )
                child_details.update(extra_details)
            except:
                pass

            children_with_details.append(child_details)

        return {
            "success": True,
            "media_id": media_id,
            "parent_info": {
                "caption": media_info.get("caption", ""),
                "permalink": media_info.get("permalink", ""),
                "timestamp": media_info.get("timestamp", "")
            },
            "children_count": len(children_with_details),
            "children": children_with_details
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e),
            "media_id": media_id
        }

@mcp.tool()
async def search_media_by_hashtag(hashtag: str, limit: int = 25) -> dict:
    """
    Search for media containing a specific hashtag

    Args:
        hashtag: Hashtag to search for (without #)
        limit: Number of results to return (default: 25)

    Returns:
        Dict containing matching media items
    """
    try:
        # Get all media first
        all_media = await get_media_list(100)  # Get more items for better search

        if not all_media["success"]:
            return all_media

        # Filter media containing the hashtag in caption
        hashtag_lower = f"#{hashtag.lower()}"
        matching_media = []

        for media in all_media["media"]:
            caption = media.get("caption", "").lower()
            if hashtag_lower in caption:
                matching_media.append(media)
                if len(matching_media) >= limit:
                    break

        return {
            "success": True,
            "hashtag_searched": hashtag,
            "media_count": len(matching_media),
            "media": matching_media
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def search_media_by_caption(search_term: str, limit: int = 25) -> dict:
    """
    Search for media by caption content

    Args:
        search_term: Term to search for in captions
        limit: Number of results to return (default: 25)

    Returns:
        Dict containing matching media items
    """
    try:
        # Get all media first
        all_media = await get_media_list(100)

        if not all_media["success"]:
            return all_media

        # Filter media containing the search term in caption
        search_lower = search_term.lower()
        matching_media = []

        for media in all_media["media"]:
            caption = media.get("caption", "").lower()
            if search_lower in caption:
                matching_media.append(media)
                if len(matching_media) >= limit:
                    break

        return {
            "success": True,
            "search_term": search_term,
            "media_count": len(matching_media),
            "media": matching_media
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_recent_media(days: int = 7, media_type: str = "all") -> dict:
    """
    Get media posted within the last N days

    Args:
        days: Number of days to look back (default: 7)
        media_type: Type of media to filter (all, image, video, carousel_album)

    Returns:
        Dict containing recent media items
    """
    try:
        from datetime import datetime, timedelta

        # Calculate cutoff date
        cutoff_date = datetime.now() - timedelta(days=days)

        # Get all media
        all_media = await get_media_list(100)

        if not all_media["success"]:
            return all_media

        # Filter by date and media type
        recent_media = []
        for media in all_media["media"]:
            # Parse timestamp
            timestamp_str = media.get("timestamp", "")
            if timestamp_str:
                try:
                    media_date = datetime.fromisoformat(timestamp_str.replace("Z", "+00:00"))
                    if media_date.replace(tzinfo=None) >= cutoff_date:
                        # Filter by media type if specified
                        if media_type == "all" or media.get("media_type", "").lower() == media_type.lower():
                            recent_media.append(media)
                except ValueError:
                    continue

        return {
            "success": True,
            "days_back": days,
            "media_type_filter": media_type,
            "media_count": len(recent_media),
            "media": recent_media
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_account_insights(period: str = "day", metrics: str = "all", breakdown: str = None, metric_type: str = None) -> dict:
    """
    Get Instagram account insights/analytics with all available metrics

    Args:
        period: Time period (day, lifetime) - 'day' for most metrics, 'lifetime' for demographics
        metrics: Comma-separated metrics or 'all' for all available metrics
        breakdown: Optional breakdown (media_product_type, follow_type, contact_button_type)
        metric_type: Optional metric type override (total_value, time_series)

    Returns:
        Dict containing account insights
    """
    try:
        # Define metrics by period based on official documentation
        day_metrics = [
            "accounts_engaged",
            "comments",
            "follows_and_unfollows",
            "likes",
            "profile_links_taps",
            "reach",
            "replies",
            "saved",
            "shares",
            "total_interactions",
            "views"
        ]

        lifetime_metrics = [
            "engaged_audience_demographics",
            "follower_demographics"
        ]

        # Metrics that can use time_series
        time_series_compatible = ["reach", "impressions"]

        # Determine which metrics to fetch
        if metrics == "all":
            if period == "lifetime":
                metrics_list = lifetime_metrics
            else:
                metrics_list = day_metrics
        else:
            metrics_list = [m.strip() for m in metrics.split(",")]

        all_insights = []

        # Group metrics by their requirements
        if period == "lifetime" or any(m in lifetime_metrics for m in metrics_list):
            # Handle lifetime metrics separately
            lifetime_to_fetch = [m for m in metrics_list if m in lifetime_metrics]
            if lifetime_to_fetch:
                params = {
                    "metric": ",".join(lifetime_to_fetch),
                    "period": "lifetime",
                    "metric_type": "total_value"
                }

                lifetime_data = await instagram.api_request(
                    f"{instagram.config.user_id}/insights",
                    params
                )
                all_insights.extend(lifetime_data.get("data", []))

        # Handle day metrics
        day_to_fetch = [m for m in metrics_list if m in day_metrics]
        if day_to_fetch and period != "lifetime":
            # Determine metric type
            if metric_type:
                use_metric_type = metric_type
            elif any(m in time_series_compatible for m in day_to_fetch):
                # If any metric supports time_series, use it
                use_metric_type = "time_series"
            else:
                use_metric_type = "total_value"

            params = {
                "metric": ",".join(day_to_fetch),
                "period": "day",
                "metric_type": use_metric_type
            }

            # Add breakdown if specified
            if breakdown:
                params["breakdown"] = breakdown

            day_data = await instagram.api_request(
                f"{instagram.config.user_id}/insights",
                params
            )
            all_insights.extend(day_data.get("data", []))

        # Process results to add helpful information
        for insight in all_insights:
            # Add metric description
            insight["description"] = get_metric_description(insight["name"])

            # For demographic metrics, process the data structure
            if insight["name"] in ["follower_demographics", "engaged_audience_demographics"]:
                if insight.get("values") and len(insight["values"]) > 0:
                    value_data = insight["values"][0].get("value", {})

                    # Reorganize demographic data for easier use
                    processed_demographics = {
                        "age_gender": {},
                        "cities": {},
                        "countries": {}
                    }

                    for demo_type, demo_data in value_data.items():
                        if isinstance(demo_data, list):
                            for item in demo_data:
                                if "age" in item and "gender" in item:
                                    key = f"{item['gender']}_{item['age']}"
                                    processed_demographics["age_gender"][key] = item.get("value", 0)
                                elif "city" in item:
                                    processed_demographics["cities"][item["city"]] = item.get("value", 0)
                                elif "country" in item:
                                    processed_demographics["countries"][item["country"]] = item.get("value", 0)

                    insight["processed_value"] = processed_demographics

        return {
            "success": True,
            "period": period,
            "breakdown": breakdown,
            "insights": all_insights,
            "metrics_requested": metrics_list,
            "total_metrics": len(all_insights)
        }

    except Exception as e:
        # Provide helpful error messages
        error_msg = str(e)
        if "metric" in error_msg and "incompatible" in error_msg:
            return {
                "success": False,
                "error": error_msg,
                "suggestion": "Try using 'day' period for engagement metrics or 'lifetime' for demographic metrics"
            }
        return {
            "success": False,
            "error": error_msg
        }

def get_metric_description(metric_name):
    """Get human-readable description for each metric"""
    descriptions = {
        "accounts_engaged": "Total unique accounts that have engaged with your content",
        "comments": "Total number of comments on your posts, reels, and videos",
        "engaged_audience_demographics": "Demographics of accounts that engaged with your content",
        "follows_and_unfollows": "Number of accounts that followed and unfollowed",
        "follower_demographics": "Demographics of your follower base",
        "impressions": "Total number of times your content was displayed",
        "likes": "Total number of likes on your posts, reels, and videos",
        "profile_links_taps": "Number of taps on links in your profile",
        "reach": "Total unique accounts that saw your content",
        "replies": "Number of replies to your stories",
        "saved": "Number of times your posts were saved",
        "shares": "Number of times your content was shared",
        "total_interactions": "Sum of all interactions with your content",
        "views": "Number of times your videos and reels were viewed"
    }
    return descriptions.get(metric_name, metric_name)

@mcp.tool()
async def get_media_insights(media_id: str, breakdown: str = None) -> dict:
    """
    Get comprehensive insights for a specific media post

    Args:
        media_id: Instagram media ID
        breakdown: Optional breakdown (age, gender, country, city, etc.)

    Returns:
        Dict containing detailed media insights with metrics based on media type:
        - IMAGE: includes profile_visits, profile_activity
        - VIDEO (non-REELS): includes profile_visits, profile_activity, views
        - REELS: includes ig_reels_avg_watch_time, ig_reels_video_view_total_time
        - STORIES: exits, impressions, reach, replies, taps_back, taps_forward
        - CAROUSEL_ALBUM: No insights available (check children instead)
    """
    try:
        # First get media details to determine type and available metrics
        media_info = await instagram.api_request(
            media_id,
            {"fields": "media_type,media_product_type,permalink,timestamp,caption"}
        )

        media_type = media_info.get("media_type", "")
        media_product_type = media_info.get("media_product_type", "")

        # Define metrics based on media type and product type
        if media_product_type == "REELS":
            metrics = [
                "likes", "comments", "shares", "saved", "reach",
                "total_interactions", "views", "ig_reels_avg_watch_time",
                "ig_reels_video_view_total_time"
            ]
        elif media_type == "VIDEO":
            metrics = [
                "likes", "comments", "shares", "saved", "reach",
                "total_interactions", "views", "profile_visits", "profile_activity"
            ]
        elif media_type == "IMAGE":
            metrics = [
                "likes", "comments", "shares", "saved", "reach",
                "total_interactions", "views", "profile_visits", "profile_activity"
            ]
        elif media_type == "CAROUSEL_ALBUM":
            # For carousel albums, fetch and aggregate insights from children
            try:
                children_data = await instagram.api_request(
                    f"{media_id}/children",
                    {"fields": "id,media_type,media_url,permalink"}
                )

                children = children_data.get("data", [])

                if not children:
                    return {
                        "success": False,
                        "error": "No children found for carousel album",
                        "media_id": media_id,
                        "media_type": media_type
                    }

                aggregated_insights = {}
                children_insights = []

                for child in children:
                    child_id = child.get("id")
                    child_type = child.get("media_type")

                    if child_type == "VIDEO":
                        child_metrics = ["impressions", "reach", "engagement", "likes", "comments",
                                       "shares", "saved", "profile_visits", "profile_activity", "video_views"]
                    else:
                        child_metrics = ["impressions", "reach", "engagement", "likes", "comments",
                                       "shares", "saved", "profile_visits", "profile_activity"]

                    try:
                        child_params = {"metric": ",".join(child_metrics)}
                        if breakdown:
                            child_params["breakdown"] = breakdown

                        child_insights_data = await instagram.api_request(
                            f"{child_id}/insights",
                            child_params
                        )

                        child_formatted = {}
                        for insight in child_insights_data.get("data", []):
                            metric_name = insight.get("name")
                            values = insight.get("values", [{}])
                            value = values[0].get("value", 0) if values else 0

                            child_formatted[metric_name] = value

                            if isinstance(value, (int, float)):
                                if metric_name not in aggregated_insights:
                                    aggregated_insights[metric_name] = 0
                                aggregated_insights[metric_name] += value

                        children_insights.append({
                            "child_id": child_id,
                            "media_type": child_type,
                            "insights": child_formatted
                        })

                    except Exception as e:
                        children_insights.append({
                            "child_id": child_id,
                            "media_type": child_type,
                            "error": str(e)
                        })

                num_children = len(children)
                if num_children > 0:
                    if "reach" in aggregated_insights:
                        aggregated_insights["reach"] = aggregated_insights["reach"] // num_children
                    if "impressions" in aggregated_insights:
                        aggregated_insights["impressions"] = aggregated_insights["impressions"] // num_children

                return {
                    "success": True,
                    "media_id": media_id,
                    "media_type": media_type,
                    "media_product_type": media_product_type,
                    "permalink": media_info.get("permalink"),
                    "timestamp": media_info.get("timestamp"),
                    "caption": media_info.get("caption", "")[:100] + "..." if media_info.get("caption") else "No caption",
                    "is_carousel": True,
                    "children_count": num_children,
                    "aggregated_insights": aggregated_insights,
                    "children_insights": children_insights,
                    "note": "Insights aggregated from carousel children"
                }
            except Exception as e:
                return {
                    "success": False,
                    "error": f"Failed to get carousel insights: {str(e)}",
                    "media_id": media_id,
                    "media_type": media_type
                }
        else:
            metrics = [
                "likes", "comments", "shares", "saved", "total_interactions",
                "reach", "views"
            ]

        # For non-carousel posts, continue with normal flow
        params = {"metric": ",".join(metrics)}

        if breakdown:
            params["breakdown"] = breakdown

        insights_data = await instagram.api_request(
            f"{media_id}/insights",
            params
        )

        formatted_insights = {}
        for insight in insights_data.get("data", []):
            metric_name = insight.get("name")

            if breakdown:
                formatted_insights[metric_name] = {
                    "total_value": insight.get("total_value", 0),
                    "breakdown": insight.get("values", [])
                }
            else:
                values = insight.get("values", [{}])
                formatted_insights[metric_name] = values[0].get("value", 0) if values else 0

        return {
            "success": True,
            "media_id": media_id,
            "media_type": media_type,
            "media_product_type": media_product_type,
            "permalink": media_info.get("permalink"),
            "timestamp": media_info.get("timestamp"),
            "caption": media_info.get("caption", "")[:100] + "..." if media_info.get("caption") else "No caption",
            "is_carousel": False,
            "breakdown": breakdown,
            "insights": formatted_insights,
            "raw_insights": insights_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e),
            "media_id": media_id
        }

@mcp.tool()
async def get_audience_insights(period: str = "lifetime") -> dict:
    """
    Get audience demographics and insights

    Args:
        period: Time period for audience insights (lifetime only for demographics)

    Returns:
        Dict containing audience insights
    """
    try:
        audience_insights = []

        if period == "lifetime":
            try:
                demo_params = {
                    "metric": "follower_demographics",
                    "period": "lifetime",
                    "metric_type": "total_value"
                }
                demo_data = await instagram.api_request(
                    f"{instagram.config.user_id}/insights",
                    demo_params
                )
                audience_insights.extend(demo_data.get("data", []))
            except:
                pass

            try:
                engaged_params = {
                    "metric": "engaged_audience_demographics",
                    "period": "lifetime",
                    "timeframe": "last_90_days"
                }
                engaged_data = await instagram.api_request(
                    f"{instagram.config.user_id}/insights",
                    engaged_params
                )
                audience_insights.extend(engaged_data.get("data", []))
            except:
                pass

        if period == "lifetime":
            try:
                online_params = {
                    "metric": "online_followers",
                    "period": "lifetime"
                }
                online_data = await instagram.api_request(
                    f"{instagram.config.user_id}/insights",
                    online_params
                )
                audience_insights.extend(online_data.get("data", []))
            except:
                pass

        if period != "lifetime":
            try:
                basic_params = {
                    "metric": "reach",
                    "period": period
                }
                basic_data = await instagram.api_request(
                    f"{instagram.config.user_id}/insights",
                    basic_params
                )
                audience_insights.extend(basic_data.get("data", []))
            except:
                pass

        if audience_insights:
            return {
                "success": True,
                "period": period,
                "audience_insights": audience_insights,
                "total_metrics": len(audience_insights)
            }
        else:
            return {
                "success": False,
                "error": f"No audience insights available for period: {period}. Demographics are only available with 'lifetime' period.",
                "suggestion": "Use period='lifetime' for demographic data"
            }

    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_top_posts(period: str = "week", limit: int = 10) -> dict:
    """
    Get top performing posts by engagement

    Args:
        period: Time period to analyze (day, week, days_28)
        limit: Number of top posts to return

    Returns:
        Dict containing top performing posts with insights
    """
    try:
        from datetime import datetime, timedelta

        if period == "day":
            days_back = 1
        elif period == "week":
            days_back = 7
        elif period == "days_28":
            days_back = 28
        else:
            days_back = 7

        recent_media = await get_recent_media(days_back)

        if not recent_media["success"]:
            return recent_media

        posts_with_insights = []
        posts_analyzed = 0

        for media in recent_media["media"]:
            posts_analyzed += 1
            try:
                media_insights = await get_media_insights(media["id"])
                if media_insights["success"]:
                    engagement_data = media_insights.get("insights", {})

                    engagement_score = (
                        engagement_data.get("likes", 0) +
                        engagement_data.get("comments", 0) +
                        engagement_data.get("saved", 0) +
                        engagement_data.get("shares", 0)
                    )

                    post_data = {
                        "id": media["id"],
                        "media_type": media.get("media_type"),
                        "media_product_type": media.get("media_product_type"),
                        "timestamp": media.get("timestamp"),
                        "caption": media.get("caption", ""),
                        "permalink": media.get("permalink"),
                        "insights": engagement_data,
                        "engagement_score": engagement_score
                    }

                    posts_with_insights.append(post_data)
            except Exception as e:
                continue

        top_posts = sorted(posts_with_insights, key=lambda x: x["engagement_score"], reverse=True)[:limit]

        return {
            "success": True,
            "period": period,
            "posts_analyzed": posts_analyzed,
            "top_posts_count": len(top_posts),
            "top_posts": top_posts
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_hashtag_insights(hashtag: str, period: str = "week") -> dict:
    """
    Get insights for posts containing a specific hashtag

    Args:
        hashtag: Hashtag to analyze (without #)
        period: Time period to analyze (day, week, days_28)

    Returns:
        Dict containing hashtag performance insights
    """
    try:
        hashtag_posts = await search_media_by_hashtag(hashtag, 20)

        if not hashtag_posts["success"]:
            return hashtag_posts

        total_impressions = 0
        total_reach = 0
        total_engagement = 0
        total_posts = len(hashtag_posts["media"])

        posts_with_insights = []

        for i, media in enumerate(hashtag_posts["media"]):
            try:
                media_insights = await get_media_insights(media["id"])
                if media_insights["success"]:
                    insights_data = media_insights.get("insights", {})

                    engagement = (
                        insights_data.get("likes", 0) +
                        insights_data.get("comments", 0) +
                        insights_data.get("shares", 0) +
                        insights_data.get("saved", 0)
                    )

                    total_impressions += insights_data.get("impressions", 0)
                    total_reach += insights_data.get("reach", 0)
                    total_engagement += engagement

                    posts_with_insights.append({
                        "media_id": media["id"],
                        "caption": media.get("caption", "")[:100] + "...",
                        "insights": insights_data,
                        "engagement": engagement
                    })

                if i < len(hashtag_posts["media"]) - 1:
                    await asyncio.sleep(0.2)

            except:
                continue

        avg_impressions = total_impressions / total_posts if total_posts > 0 else 0
        avg_reach = total_reach / total_posts if total_posts > 0 else 0
        avg_engagement = total_engagement / total_posts if total_posts > 0 else 0
        engagement_rate = (total_engagement / total_impressions) * 100 if total_impressions > 0 else 0

        top_posts = sorted(posts_with_insights, key=lambda x: x.get("engagement", 0), reverse=True)

        return {
            "success": True,
            "hashtag": hashtag,
            "period": period,
            "total_posts": total_posts,
            "posts_with_insights": len(posts_with_insights),
            "aggregate_metrics": {
                "total_impressions": total_impressions,
                "total_reach": total_reach,
                "total_engagement": total_engagement,
                "avg_impressions": avg_impressions,
                "avg_reach": avg_reach,
                "avg_engagement": avg_engagement,
                "engagement_rate": engagement_rate
            },
            "top_posts": top_posts[:10],
            "all_posts": posts_with_insights
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_stories() -> dict:
    """
    Get available Instagram Stories

    Returns:
        Dict containing available stories
    """
    try:
        stories_data = await instagram.api_request(
            f"{instagram.config.user_id}/stories",
            {"fields": "id,media_type,media_url,permalink,timestamp,caption"}
        )

        return {
            "success": True,
            "stories_count": len(stories_data.get("data", [])),
            "stories": stories_data.get("data", []),
            "paging": stories_data.get("paging", {})
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_stories_insights() -> dict:
    """
    Get insights for Instagram Stories

    Returns:
        Dict containing stories insights
    """
    try:
        stories_data = await instagram.api_request(
            f"{instagram.config.user_id}/stories",
            {"fields": "id,media_type,media_url,permalink,timestamp,caption"}
        )

        stories = stories_data.get("data", [])
        stories_insights = []

        for story in stories:
            try:
                insights_data = await instagram.api_request(
                    f"{story['id']}/insights",
                    {"metric": "reach,navigation,replies,profile_visits,profile_activity,shares,total_interactions,follows"}
                )

                navigation_breakdown = None
                try:
                    nav_breakdown_data = await instagram.api_request(
                        f"{story['id']}/insights",
                        {
                            "metric": "navigation",
                            "breakdown": "story_navigation_action_type"
                        }
                    )

                    if nav_breakdown_data.get("data"):
                        breakdown_data = nav_breakdown_data["data"][0]
                        total_value_data = breakdown_data.get("total_value", {})

                        navigation_breakdown = {
                            "total_value": total_value_data.get("value", 0),
                            "breakdown": {}
                        }

                        breakdowns = total_value_data.get("breakdowns", [])
                        if breakdowns:
                            results = breakdowns[0].get("results", [])
                            for result in results:
                                dimension_values = result.get("dimension_values", [])
                                if dimension_values:
                                    action_type = dimension_values[0].lower()
                                    count = result.get("value", 0)
                                    navigation_breakdown["breakdown"][action_type] = count

                except Exception as e:
                    navigation_breakdown = {"error": str(e)}

                formatted_insights = {}
                for insight in insights_data.get("data", []):
                    metric_name = insight.get("name")
                    values = insight.get("values", [{}])
                    formatted_insights[metric_name] = values[0].get("value", 0) if values else 0

                stories_insights.append({
                    "story": story,
                    "insights": formatted_insights,
                    "navigation_breakdown": navigation_breakdown,
                    "raw_insights": insights_data.get("data", [])
                })
            except Exception as story_error:
                stories_insights.append({
                    "story": story,
                    "insights_error": str(story_error),
                    "insights": {}
                })

        return {
            "success": True,
            "stories_count": len(stories),
            "stories_with_insights": len([s for s in stories_insights if "insights_error" not in s]),
            "stories": stories_insights
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_media_comments(media_id: str, limit: int = 25) -> dict:
    """
    Get comments for a specific media post

    Args:
        media_id: Instagram media ID
        limit: Number of comments to retrieve (default: 25, max: 100)

    Returns:
        Dict containing comments for the media
    """
    try:
        params = {
            "fields": "id,text,username,timestamp,like_count,replies{id,text,username,timestamp,like_count}",
            "limit": min(limit, 100)
        }

        comments_data = await instagram.api_request(
            f"{media_id}/comments",
            params
        )

        return {
            "success": True,
            "media_id": media_id,
            "comments_count": len(comments_data.get("data", [])),
            "comments": comments_data.get("data", []),
            "paging": comments_data.get("paging", {})
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def reply_to_comment(comment_id: str, message: str) -> dict:
    """
    Reply to a comment on Instagram

    Args:
        comment_id: ID of the comment to reply to
        message: Reply message text

    Returns:
        Dict containing reply result
    """
    try:
        params = {
            "message": message
        }

        reply_data = await instagram.api_request(
            f"{comment_id}/replies",
            params,
            method="POST"
        )

        return {
            "success": True,
            "comment_id": comment_id,
            "reply_id": reply_data.get("id"),
            "message": message
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def delete_comment(comment_id: str) -> dict:
    """
    Delete a comment (only works for comments on your own posts or comments you made)

    Args:
        comment_id: ID of the comment to delete

    Returns:
        Dict containing deletion result
    """
    try:
        await instagram.api_request(comment_id, method="DELETE")

        return {
            "success": True,
            "comment_id": comment_id,
            "message": "Comment deleted successfully"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def hide_comment(comment_id: str) -> dict:
    """
    Hide a comment on Instagram

    Args:
        comment_id: ID of the comment to hide

    Returns:
        Dict containing hide result
    """
    try:
        params = {
            "hide": "true"
        }

        await instagram.api_request(
            comment_id,
            params,
            method="POST"
        )

        return {
            "success": True,
            "comment_id": comment_id,
            "message": "Comment hidden successfully"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def unhide_comment(comment_id: str) -> dict:
    """
    Unhide a previously hidden comment

    Args:
        comment_id: ID of the comment to unhide

    Returns:
        Dict containing unhide result
    """
    try:
        params = {
            "hide": "false"
        }

        await instagram.api_request(
            comment_id,
            params,
            method="POST"
        )

        return {
            "success": True,
            "comment_id": comment_id,
            "message": "Comment unhidden successfully"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_recent_comments(days: int = 7, limit: int = 50) -> dict:
    """
    Get recent comments across all posts from the last N days

    Args:
        days: Number of days to look back (default: 7)
        limit: Maximum number of comments to return

    Returns:
        Dict containing recent comments
    """
    try:
        from datetime import datetime, timedelta

        recent_media = await get_recent_media(days)

        if not recent_media["success"]:
            return recent_media

        all_comments = []

        for media in recent_media["media"]:
            try:
                comments_data = await get_media_comments(media["id"], 25)
                if comments_data["success"]:
                    for comment in comments_data["comments"]:
                        comment["media_id"] = media["id"]
                        comment["media_caption"] = media.get("caption", "")[:100] + "..."
                        all_comments.append(comment)

                        if len(all_comments) >= limit:
                            break

                if len(all_comments) >= limit:
                    break
            except:
                continue

        all_comments.sort(key=lambda x: x.get("timestamp", ""), reverse=True)

        return {
            "success": True,
            "days_back": days,
            "comments_count": len(all_comments),
            "comments": all_comments[:limit]
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def search_comments(search_term: str, days: int = 30, limit: int = 50) -> dict:
    """
    Search for comments containing specific text

    Args:
        search_term: Text to search for in comments
        days: Number of days to look back (default: 30)
        limit: Maximum number of matching comments to return

    Returns:
        Dict containing matching comments
    """
    try:
        recent_comments = await get_recent_comments(days, 200)

        if not recent_comments["success"]:
            return recent_comments

        search_lower = search_term.lower()
        matching_comments = []

        for comment in recent_comments["comments"]:
            comment_text = comment.get("text", "").lower()
            if search_lower in comment_text:
                matching_comments.append(comment)
                if len(matching_comments) >= limit:
                    break

        return {
            "success": True,
            "search_term": search_term,
            "days_back": days,
            "matching_count": len(matching_comments),
            "comments": matching_comments
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_comment_moderations() -> dict:
    """
    Get comment moderation settings and filtered comments

    Returns:
        Dict containing moderation info
    """
    try:
        moderation_data = await instagram.api_request(
            f"{instagram.config.user_id}",
            {"fields": "id,username,name,biography"}
        )

        business_moderation = {}
        try:
            business_data = await instagram.api_request(
                f"{instagram.config.user_id}",
                {"fields": "business"}
            )
            business_moderation = business_data.get("business", {})
        except:
            pass

        return {
            "success": True,
            "account_info": moderation_data,
            "business_settings": business_moderation,
            "note": "Comment moderation settings may require Facebook Page API access"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def bulk_moderate_comments(media_id: str, action: str, keyword_filter: str = None) -> dict:
    """
    Bulk moderate comments on a post

    Args:
        media_id: Instagram media ID
        action: Action to perform (hide, delete)
        keyword_filter: Optional keyword to filter comments by

    Returns:
        Dict containing moderation results
    """
    try:
        comments_data = await get_media_comments(media_id, 100)

        if not comments_data["success"]:
            return comments_data

        moderated_comments = []

        for comment in comments_data["comments"]:
            if keyword_filter:
                comment_text = comment.get("text", "").lower()
                keyword_lower = keyword_filter.lower()
                if keyword_lower not in comment_text:
                    continue

            try:
                if action == "hide":
                    result = await hide_comment(comment["id"])
                elif action == "delete":
                    result = await delete_comment(comment["id"])
                else:
                    continue

                if result["success"]:
                    moderated_comments.append({
                        "comment_id": comment["id"],
                        "text": comment.get("text", ""),
                        "username": comment.get("username", ""),
                        "action": action
                    })
            except:
                continue

        return {
            "success": True,
            "media_id": media_id,
            "action": action,
            "keyword_filter": keyword_filter,
            "moderated_count": len(moderated_comments),
            "moderated_comments": moderated_comments
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_comment_analytics(days: int = 7) -> dict:
    """
    Get analytics about comments on your posts

    Args:
        days: Number of days to analyze (default: 7)

    Returns:
        Dict containing comment analytics
    """
    try:
        recent_comments = await get_recent_comments(days, 500)

        if not recent_comments["success"]:
            return recent_comments

        total_comments = len(recent_comments["comments"])
        unique_commenters = len(set(comment.get("username", "") for comment in recent_comments["comments"]))

        media_comment_counts = {}
        for comment in recent_comments["comments"]:
            media_id = comment.get("media_id", "")
            if media_id:
                media_comment_counts[media_id] = media_comment_counts.get(media_id, 0) + 1

        commenter_counts = {}
        for comment in recent_comments["comments"]:
            username = comment.get("username", "")
            if username:
                commenter_counts[username] = commenter_counts.get(username, 0) + 1

        top_commenters = sorted(commenter_counts.items(), key=lambda x: x[1], reverse=True)[:10]

        recent_media = await get_recent_media(days)
        posts_count = len(recent_media.get("media", [])) if recent_media["success"] else 1
        avg_comments_per_post = total_comments / posts_count if posts_count > 0 else 0

        return {
            "success": True,
            "period_days": days,
            "analytics": {
                "total_comments": total_comments,
                "unique_commenters": unique_commenters,
                "avg_comments_per_post": avg_comments_per_post,
                "posts_analyzed": posts_count,
                "top_commenters": top_commenters,
                "comments_by_media": media_comment_counts
            }
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_ad_accounts() -> dict:
    """
    Get all ad accounts accessible to the user

    Returns:
        Dict containing list of ad accounts
    """
    try:
        if instagram.config.business_id:
            ad_account_id = f"act_{instagram.config.business_id}"

            try:
                ad_account_data = await instagram.api_request(
                    ad_account_id,
                    {"fields": "id,name,account_status,currency,timezone_name,business_name,spend_cap"}
                )

                return {
                    "success": True,
                    "ad_accounts": [ad_account_data]
                }
            except:
                pass

        return {
            "success": True,
            "ad_accounts": [],
            "note": "No ad accounts accessible. Ad accounts require Facebook Ads API access and appropriate permissions."
        }

    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_campaigns(ad_account_id: str, limit: int = 25) -> dict:
    """
    Get campaigns from a specific ad account

    Args:
        ad_account_id: Facebook Ad Account ID (with act_ prefix)
        limit: Number of campaigns to retrieve

    Returns:
        Dict containing list of campaigns
    """
    try:
        if not ad_account_id.startswith("act_"):
            ad_account_id = f"act_{ad_account_id}"

        campaigns_data = await instagram.api_request(
            f"{ad_account_id}/campaigns",
            {
                "fields": "id,name,status,objective,created_time,updated_time,start_time,stop_time,daily_budget,lifetime_budget",
                "limit": limit
            }
        )

        return {
            "success": True,
            "ad_account_id": ad_account_id,
            "campaigns": campaigns_data.get("data", []),
            "paging": campaigns_data.get("paging", {})
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_ad_sets(campaign_id: str, limit: int = 25) -> dict:
    """
    Get ad sets from a specific campaign

    Args:
        campaign_id: Campaign ID
        limit: Number of ad sets to retrieve

    Returns:
        Dict containing list of ad sets
    """
    try:
        ad_sets_data = await instagram.api_request(
            f"{campaign_id}/adsets",
            {
                "fields": "id,name,status,created_time,updated_time,start_time,end_time,daily_budget,lifetime_budget,bid_amount,targeting",
                "limit": limit
            }
        )

        return {
            "success": True,
            "campaign_id": campaign_id,
            "ad_sets": ad_sets_data.get("data", []),
            "paging": ad_sets_data.get("paging", {})
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_active_ad_sets_with_insights(ad_account_id: str, date_preset: str = "last_7d", limit: int = 50) -> dict:
    """
    Get all active ad sets across all campaigns with their performance insights

    Args:
        ad_account_id: Facebook Ad Account ID (with act_ prefix)
        date_preset: Time period for insights (default: "last_7d")
        limit: Maximum number of ad sets to return

    Returns:
        Dict containing active ad sets with insights and performance metrics
    """
    try:
        campaigns = await get_campaigns(ad_account_id, 100)

        if not campaigns["success"]:
            return {
                "success": False,
                "error": f"Failed to get campaigns: {campaigns.get('error', 'Unknown error')}"
            }

        active_ad_sets = []

        for campaign in campaigns["campaigns"]:
            try:
                ad_sets = await get_ad_sets(campaign["id"], 100)

                if ad_sets["success"]:
                    for ad_set in ad_sets["ad_sets"]:
                        if ad_set.get("status") == "ACTIVE":
                            ads = await get_ads(ad_set["id"], 50)

                            ad_set_info = {
                                "ad_set": ad_set,
                                "campaign": {
                                    "id": campaign["id"],
                                    "name": campaign["name"],
                                    "status": campaign["status"],
                                    "objective": campaign["objective"]
                                },
                                "ads_count": 0,
                                "active_ads_count": 0,
                                "insights": None
                            }

                            if ads["success"]:
                                ad_set_info["ads_count"] = len(ads["ads"])
                                ad_set_info["active_ads_count"] = len([ad for ad in ads["ads"] if ad.get("status") == "ACTIVE"])

                                total_insights = {
                                    "impressions": 0,
                                    "reach": 0,
                                    "clicks": 0,
                                    "spend": 0,
                                    "ctr": 0,
                                    "cpm": 0,
                                    "cpc": 0
                                }

                                insights_count = 0

                                for ad in ads["ads"]:
                                    if ad.get("status") == "ACTIVE":
                                        try:
                                            ad_insights = await get_ad_insights(ad["id"], date_preset)
                                            if ad_insights["success"] and ad_insights["insights"]:
                                                insight = ad_insights["insights"][0]

                                                for metric in ["impressions", "reach", "clicks", "spend"]:
                                                    if metric in insight:
                                                        total_insights[metric] += float(insight[metric])

                                                for metric in ["ctr", "cpm", "cpc"]:
                                                    if metric in insight:
                                                        total_insights[metric] += float(insight[metric])

                                                insights_count += 1
                                        except:
                                            continue

                                if insights_count > 0:
                                    for metric in ["ctr", "cpm", "cpc"]:
                                        total_insights[metric] = total_insights[metric] / insights_count

                                ad_set_info["insights"] = total_insights
                                ad_set_info["insights_count"] = insights_count

                            active_ad_sets.append(ad_set_info)

                            if len(active_ad_sets) >= limit:
                                break

                if len(active_ad_sets) >= limit:
                    break

            except Exception as e:
                continue

        active_ad_sets.sort(key=lambda x: x.get("insights", {}).get("spend", 0), reverse=True)

        return {
            "success": True,
            "ad_account_id": ad_account_id,
            "date_preset": date_preset,
            "active_ad_sets_count": len(active_ad_sets),
            "active_ad_sets": active_ad_sets[:limit]
        }

    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_ads(ad_set_id: str, limit: int = 25) -> dict:
    """
    Get ads from a specific ad set

    Args:
        ad_set_id: Ad Set ID
        limit: Number of ads to retrieve

    Returns:
        Dict containing list of ads
    """
    try:
        ads_data = await instagram.api_request(
            f"{ad_set_id}/ads",
            {
                "fields": "id,name,status,created_time,updated_time,creative{id,name,object_story_spec,image_url,video_id}",
                "limit": limit
            }
        )

        return {
            "success": True,
            "ad_set_id": ad_set_id,
            "ads": ads_data.get("data", []),
            "paging": ads_data.get("paging", {})
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_campaign_insights(campaign_id: str, date_preset: str = "last_7d") -> dict:
    """
    Get insights/analytics for a specific campaign

    Args:
        campaign_id: Campaign ID
        date_preset: Time period (today, yesterday, last_7d, last_30d, lifetime)

    Returns:
        Dict containing campaign insights
    """
    try:
        insights_data = await instagram.api_request(
            f"{campaign_id}/insights",
            {
                "fields": "impressions,reach,clicks,spend,cpm,cpc,ctr,frequency,actions,cost_per_action_type",
                "date_preset": date_preset
            }
        )

        return {
            "success": True,
            "campaign_id": campaign_id,
            "date_preset": date_preset,
            "insights": insights_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_ad_insights(ad_id: str, date_preset: str = "last_7d") -> dict:
    """
    Get insights/analytics for a specific ad

    Args:
        ad_id: Ad ID
        date_preset: Time period (today, yesterday, last_7d, last_30d, lifetime)

    Returns:
        Dict containing ad insights
    """
    try:
        insights_data = await instagram.api_request(
            f"{ad_id}/insights",
            {
                "fields": "impressions,reach,clicks,spend,cpm,cpc,ctr,frequency,actions,cost_per_action_type",
                "date_preset": date_preset
            }
        )

        return {
            "success": True,
            "ad_id": ad_id,
            "date_preset": date_preset,
            "insights": insights_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def create_campaign(ad_account_id: str, name: str, objective: str, status: str = "PAUSED") -> dict:
    """
    Create a new advertising campaign

    Args:
        ad_account_id: Facebook Ad Account ID
        name: Campaign name
        objective: Campaign objective (REACH, TRAFFIC, ENGAGEMENT, CONVERSIONS, etc.)
        status: Campaign status (ACTIVE, PAUSED)

    Returns:
        Dict containing created campaign info
    """
    try:
        if not ad_account_id.startswith("act_"):
            ad_account_id = f"act_{ad_account_id}"

        params = {
            "name": name,
            "objective": objective,
            "status": status,
            "special_ad_categories": "[]"
        }

        campaign_data = await instagram.api_request(
            f"{ad_account_id}/campaigns",
            params,
            method="POST"
        )

        return {
            "success": True,
            "campaign": campaign_data
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def update_campaign_status(campaign_id: str, status: str) -> dict:
    """
    Update campaign status (activate, pause, etc.)

    Args:
        campaign_id: Campaign ID
        status: New status (ACTIVE, PAUSED)

    Returns:
        Dict containing update result
    """
    try:
        params = {
            "status": status
        }

        await instagram.api_request(
            campaign_id,
            params,
            method="POST"
        )

        return {
            "success": True,
            "campaign_id": campaign_id,
            "new_status": status,
            "message": f"Campaign status updated to {status}"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def update_campaign_budget(campaign_id: str, daily_budget: int = None, lifetime_budget: int = None) -> dict:
    """
    Update campaign budget

    Args:
        campaign_id: Campaign ID
        daily_budget: Daily budget in cents (e.g., 1000 = $10.00)
        lifetime_budget: Lifetime budget in cents

    Returns:
        Dict containing update result
    """
    try:
        params = {}

        if daily_budget is not None:
            params["daily_budget"] = daily_budget

        if lifetime_budget is not None:
            params["lifetime_budget"] = lifetime_budget

        if not params:
            return {
                "success": False,
                "error": "Either daily_budget or lifetime_budget must be provided"
            }

        await instagram.api_request(
            campaign_id,
            params,
            method="POST"
        )

        return {
            "success": True,
            "campaign_id": campaign_id,
            "updated_budget": params,
            "message": "Campaign budget updated successfully"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_ad_account_insights(ad_account_id: str, date_preset: str = "last_7d") -> dict:
    """
    Get overall insights for an ad account

    Args:
        ad_account_id: Facebook Ad Account ID
        date_preset: Time period (today, yesterday, last_7d, last_30d, lifetime)

    Returns:
        Dict containing ad account insights
    """
    try:
        if not ad_account_id.startswith("act_"):
            ad_account_id = f"act_{ad_account_id}"

        insights_data = await instagram.api_request(
            f"{ad_account_id}/insights",
            {
                "fields": "impressions,reach,clicks,spend,cpm,cpc,ctr,frequency,actions,cost_per_action_type",
                "date_preset": date_preset,
                "level": "account"
            }
        )

        return {
            "success": True,
            "ad_account_id": ad_account_id,
            "date_preset": date_preset,
            "insights": insights_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_top_performing_ads(ad_account_id: str, date_preset: str = "last_7d", metric: str = "ctr", limit: int = 10) -> dict:
    """
    Get top performing ads by a specific metric

    Args:
        ad_account_id: Facebook Ad Account ID
        date_preset: Time period (today, yesterday, last_7d, last_30d)
        metric: Metric to sort by (ctr, cpm, cpc, reach, impressions, spend)
        limit: Number of top ads to return

    Returns:
        Dict containing top performing ads
    """
    try:
        if not ad_account_id.startswith("act_"):
            ad_account_id = f"act_{ad_account_id}"

        campaigns = await get_campaigns(ad_account_id, 50)

        if not campaigns["success"]:
            return campaigns

        all_ads_with_insights = []

        for campaign in campaigns["campaigns"]:
            try:
                ad_sets = await get_ad_sets(campaign["id"], 25)

                if ad_sets["success"]:
                    for ad_set in ad_sets["ad_sets"]:
                        try:
                            ads = await get_ads(ad_set["id"], 25)

                            if ads["success"]:
                                for ad in ads["ads"]:
                                    try:
                                        insights = await get_ad_insights(ad["id"], date_preset)

                                        if insights["success"] and insights["insights"]:
                                            insight_data = insights["insights"][0]

                                            all_ads_with_insights.append({
                                                "ad": ad,
                                                "campaign": campaign,
                                                "ad_set": ad_set,
                                                "insights": insight_data,
                                                "sort_metric": float(insight_data.get(metric, 0))
                                            })
                                    except:
                                        continue
                        except:
                            continue
            except:
                continue

        top_ads = sorted(all_ads_with_insights, key=lambda x: x["sort_metric"], reverse=True)[:limit]

        return {
            "success": True,
            "ad_account_id": ad_account_id,
            "date_preset": date_preset,
            "sort_metric": metric,
            "top_ads_count": len(top_ads),
            "top_ads": top_ads
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_ad_delivery_insights(ad_id: str) -> dict:
    """
    Get delivery insights and optimization suggestions for an ad

    Args:
        ad_id: Ad ID

    Returns:
        Dict containing delivery insights
    """
    try:
        delivery_data = await instagram.api_request(
            f"{ad_id}/delivery_estimate",
            {"optimization_goal": "IMPRESSIONS"}
        )

        preview_data = await instagram.api_request(
            f"{ad_id}/previews",
            {"ad_format": "DESKTOP_FEED_STANDARD"}
        )

        return {
            "success": True,
            "ad_id": ad_id,
            "delivery_estimate": delivery_data.get("data", []),
            "preview": preview_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_pixels(ad_account_id: str) -> dict:
    """
    Get all Facebook Pixels associated with an ad account

    Args:
        ad_account_id: Facebook Ad Account ID

    Returns:
        Dict containing list of pixels
    """
    try:
        if not ad_account_id.startswith("act_"):
            ad_account_id = f"act_{ad_account_id}"

        pixels_data = await instagram.api_request(
            f"{ad_account_id}/adspixels",
            {"fields": "id,name,code,creation_time,last_fired_time,is_created_by_business,owner_business,owner_ad_account"}
        )

        return {
            "success": True,
            "ad_account_id": ad_account_id,
            "pixels": pixels_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def create_pixel(ad_account_id: str, name: str) -> dict:
    """
    Create a new Facebook Pixel

    Args:
        ad_account_id: Facebook Ad Account ID
        name: Name for the new pixel

    Returns:
        Dict containing created pixel info
    """
    try:
        if not ad_account_id.startswith("act_"):
            ad_account_id = f"act_{ad_account_id}"

        params = {
            "name": name
        }

        pixel_data = await instagram.api_request(
            f"{ad_account_id}/adspixels",
            params,
            method="POST"
        )

        return {
            "success": True,
            "pixel": pixel_data
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_pixel_events(pixel_id: str, limit: int = 25) -> dict:
    """
    Get events tracked by a Facebook Pixel

    Args:
        pixel_id: Facebook Pixel ID
        limit: Number of events to retrieve

    Returns:
        Dict containing pixel events
    """
    try:
        events_data = await instagram.api_request(
            f"{pixel_id}/events",
            {
                "fields": "event,timestamp,custom_data,user_data",
                "limit": limit
            }
        )

        return {
            "success": True,
            "pixel_id": pixel_id,
            "events": events_data.get("data", []),
            "paging": events_data.get("paging", {})
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_pixel_stats(pixel_id: str, start_time: str, end_time: str) -> dict:
    """
    Get pixel statistics and performance data

    Args:
        pixel_id: Facebook Pixel ID
        start_time: Start date (YYYY-MM-DD format)
        end_time: End date (YYYY-MM-DD format)

    Returns:
        Dict containing pixel statistics
    """
    try:
        stats_data = await instagram.api_request(
            f"{pixel_id}/stats",
            {
                "start_time": start_time,
                "end_time": end_time,
                "aggregation": "event_source_delivery_status"
            }
        )

        return {
            "success": True,
            "pixel_id": pixel_id,
            "period": f"{start_time} to {end_time}",
            "stats": stats_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def create_custom_audience_from_pixel(ad_account_id: str, name: str, pixel_id: str, retention_days: int = 30, event_type: str = "PAGE_VIEW") -> dict:
    """
    Create custom audience based on pixel events

    Args:
        ad_account_id: Facebook Ad Account ID
        name: Name for the custom audience
        pixel_id: Facebook Pixel ID
        retention_days: How long to retain users (1-180 days)
        event_type: Type of event (PAGE_VIEW, PURCHASE, ADD_TO_CART, etc.)

    Returns:
        Dict containing created custom audience info
    """
    try:
        if not ad_account_id.startswith("act_"):
            ad_account_id = f"act_{ad_account_id}"

        params = {
            "name": name,
            "subtype": "WEBSITE",
            "rule": f'{{"and":[{{"event":{{"eq":"{event_type}"}},"aggregation_rule":{{"type":"last_E_days","E":{retention_days}}},"pixel_rule":{{"pixel_id":"{pixel_id}"}}}}]}}',
            "pixel_id": pixel_id
        }

        audience_data = await instagram.api_request(
            f"{ad_account_id}/customaudiences",
            params,
            method="POST"
        )

        return {
            "success": True,
            "custom_audience": audience_data
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_pixel_domains(pixel_id: str) -> dict:
    """
    Get domains associated with a Facebook Pixel

    Args:
        pixel_id: Facebook Pixel ID

    Returns:
        Dict containing pixel domains
    """
    try:
        domains_data = await instagram.api_request(
            f"{pixel_id}/da_checks",
            {"fields": "action_source,connection_method,domains"}
        )

        return {
            "success": True,
            "pixel_id": pixel_id,
            "domain_checks": domains_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_conversion_analytics(pixel_id: str, event_type: str = "PURCHASE", date_preset: str = "last_7d") -> dict:
    """
    Get conversion analytics for specific pixel events

    Args:
        pixel_id: Facebook Pixel ID
        event_type: Event type to analyze (PURCHASE, LEAD, ADD_TO_CART, etc.)
        date_preset: Time period (today, yesterday, last_7d, last_30d)

    Returns:
        Dict containing conversion analytics
    """
    try:
        insights_data = await instagram.api_request(
            f"{pixel_id}/insights",
            {
                "fields": "event_name,count,value",
                "date_preset": date_preset,
                "event_name": event_type
            }
        )

        return {
            "success": True,
            "pixel_id": pixel_id,
            "event_type": event_type,
            "date_preset": date_preset,
            "analytics": insights_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def validate_pixel_setup(pixel_id: str, url: str) -> dict:
    """
    Validate if pixel is properly installed on a website

    Args:
        pixel_id: Facebook Pixel ID
        url: Website URL to check

    Returns:
        Dict containing validation results
    """
    try:
        validation_data = await instagram.api_request(
            f"{pixel_id}/validate",
            {"url": url}
        )

        return {
            "success": True,
            "pixel_id": pixel_id,
            "url": url,
            "validation": validation_data
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_pixel_conversions_summary(pixel_id: str, days: int = 7) -> dict:
    """
    Get summary of all conversions tracked by pixel

    Args:
        pixel_id: Facebook Pixel ID
        days: Number of days to analyze

    Returns:
        Dict containing conversion summary
    """
    try:
        from datetime import datetime, timedelta

        end_date = datetime.now()
        start_date = end_date - timedelta(days=days)

        start_str = start_date.strftime("%Y-%m-%d")
        end_str = end_date.strftime("%Y-%m-%d")

        conversion_events = ["PURCHASE", "LEAD", "COMPLETE_REGISTRATION", "ADD_TO_CART", "INITIATE_CHECKOUT", "VIEW_CONTENT"]

        conversions_summary = {}
        total_conversions = 0
        total_value = 0

        for event in conversion_events:
            try:
                analytics = await get_conversion_analytics(pixel_id, event, "last_7d")

                if analytics["success"] and analytics["analytics"]:
                    event_data = analytics["analytics"][0]
                    count = int(event_data.get("count", 0))
                    value = float(event_data.get("value", 0))

                    conversions_summary[event] = {
                        "count": count,
                        "value": value
                    }

                    total_conversions += count
                    total_value += value
                else:
                    conversions_summary[event] = {"count": 0, "value": 0}
            except:
                conversions_summary[event] = {"count": 0, "value": 0}

        return {
            "success": True,
            "pixel_id": pixel_id,
            "period_days": days,
            "summary": {
                "total_conversions": total_conversions,
                "total_value": total_value,
                "avg_conversion_value": total_value / total_conversions if total_conversions > 0 else 0,
                "conversions_by_event": conversions_summary
            }
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_pixel_audience_insights(pixel_id: str, event_type: str = "PAGE_VIEW") -> dict:
    """
    Get audience insights for people who triggered pixel events

    Args:
        pixel_id: Facebook Pixel ID
        event_type: Event type to analyze

    Returns:
        Dict containing audience insights
    """
    try:
        audience_data = await instagram.api_request(
            f"{pixel_id}/audience_insights",
            {
                "event_name": event_type,
                "fields": "age,gender,country,interests"
            }
        )

        return {
            "success": True,
            "pixel_id": pixel_id,
            "event_type": event_type,
            "audience_insights": audience_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def upload_media(image_url: str, caption: str = "") -> dict:
    """
    Upload media to Instagram (Step 1: Create media container)

    Args:
        image_url: Public URL of the image to upload
        caption: Caption for the post

    Returns:
        Dict containing media container ID
    """
    try:
        params = {
            "image_url": image_url,
            "caption": caption
        }

        media_data = await instagram.api_request(
            f"{instagram.config.business_id}/media",
            params,
            method="POST"
        )

        return {
            "success": True,
            "container_id": media_data.get("id"),
            "message": "Media container created. Use publish_media() to publish it."
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def upload_video(video_url: str, caption: str = "", thumbnail_url: str = None) -> dict:
    """
    Upload video to Instagram (Step 1: Create video container)

    Args:
        video_url: Public URL of the video to upload
        caption: Caption for the post
        thumbnail_url: Optional thumbnail image URL

    Returns:
        Dict containing video container ID
    """
    try:
        params = {
            "media_type": "VIDEO",
            "video_url": video_url,
            "caption": caption
        }

        if thumbnail_url:
            params["thumbnail_url"] = thumbnail_url

        video_data = await instagram.api_request(
            f"{instagram.config.business_id}/media",
            params,
            method="POST"
        )

        return {
            "success": True,
            "container_id": video_data.get("id"),
            "message": "Video container created. Use publish_media() to publish it."
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def create_carousel(media_items: str, caption: str = "") -> dict:
    """
    Create carousel post with multiple images/videos

    Args:
        media_items: JSON string of media items [{"image_url": "url1"}, {"video_url": "url2"}]
        caption: Caption for the carousel post

    Returns:
        Dict containing carousel container ID
    """
    try:
        items = json.loads(media_items)

        children_ids = []

        for item in items:
            if "image_url" in item:
                params = {
                    "image_url": item["image_url"],
                    "is_carousel_item": "true"
                }
            elif "video_url" in item:
                params = {
                    "media_type": "VIDEO",
                    "video_url": item["video_url"],
                    "is_carousel_item": "true"
                }
                if "thumbnail_url" in item:
                    params["thumbnail_url"] = item["thumbnail_url"]
            else:
                continue

            child_data = await instagram.api_request(
                f"{instagram.config.business_id}/media",
                params,
                method="POST"
            )

            children_ids.append(child_data.get("id"))

        carousel_params = {
            "media_type": "CAROUSEL",
            "children": ",".join(children_ids),
            "caption": caption
        }

        carousel_data = await instagram.api_request(
            f"{instagram.config.business_id}/media",
            carousel_params,
            method="POST"
        )

        return {
            "success": True,
            "container_id": carousel_data.get("id"),
            "children_ids": children_ids,
            "message": "Carousel container created. Use publish_media() to publish it."
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def publish_media(container_id: str) -> dict:
    """
    Publish media container to Instagram (Step 2: Publish)

    Args:
        container_id: Media container ID from upload_media/upload_video/create_carousel

    Returns:
        Dict containing published media ID
    """
    try:
        params = {
            "creation_id": container_id
        }

        publish_data = await instagram.api_request(
            f"{instagram.config.business_id}/media_publish",
            params,
            method="POST"
        )

        return {
            "success": True,
            "media_id": publish_data.get("id"),
            "message": "Media published successfully to Instagram!"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def schedule_post(image_url: str, caption: str, publish_time: str) -> dict:
    """
    Schedule a post for future publishing

    Args:
        image_url: Public URL of the image
        caption: Caption for the post
        publish_time: Unix timestamp for when to publish (must be 10 min to 75 days in future)

    Returns:
        Dict containing scheduled post info
    """
    try:
        upload_result = await upload_media(image_url, caption)

        if not upload_result["success"]:
            return upload_result

        container_id = upload_result["container_id"]

        params = {
            "creation_id": container_id,
            "published": "false",
            "scheduled_publish_time": publish_time
        }

        schedule_data = await instagram.api_request(
            f"{instagram.config.business_id}/media_publish",
            params,
            method="POST"
        )

        return {
            "success": True,
            "scheduled_media_id": schedule_data.get("id"),
            "publish_time": publish_time,
            "message": "Post scheduled successfully!"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def create_story(image_url: str = None, video_url: str = None) -> dict:
    """
    Create and publish Instagram Story

    Args:
        image_url: Public URL of story image
        video_url: Public URL of story video

    Returns:
        Dict containing story creation result
    """
    try:
        if not image_url and not video_url:
            return {
                "success": False,
                "error": "Either image_url or video_url must be provided"
            }

        params = {}

        if image_url:
            params["image_url"] = image_url
        elif video_url:
            params["video_url"] = video_url
            params["media_type"] = "VIDEO"

        story_data = await instagram.api_request(
            f"{instagram.config.business_id}/media",
            params,
            method="POST"
        )

        container_id = story_data.get("id")

        publish_result = await publish_media(container_id)

        return {
            "success": True,
            "story_id": publish_result.get("media_id"),
            "message": "Story published successfully!"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_oembed(url: str, max_width: int = 320, hide_caption: bool = False) -> dict:
    """
    Get oEmbed data for Instagram posts (for embedding in websites)

    Args:
        url: Instagram post URL (e.g., https://www.instagram.com/p/ABC123/)
        max_width: Maximum width of embedded content
        hide_caption: Whether to hide the caption in embed

    Returns:
        Dict containing oEmbed HTML and metadata
    """
    try:
        params = {
            "url": url,
            "maxwidth": max_width,
            "hidecaption": str(hide_caption).lower()
        }

        oembed_data = await instagram.api_request(
            "instagram_oembed",
            params
        )

        return {
            "success": True,
            "oembed": oembed_data
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def delete_media(media_id: str) -> dict:
    """
    Delete a published media post

    Args:
        media_id: Instagram media ID to delete

    Returns:
        Dict containing deletion result
    """
    try:
        await instagram.api_request(media_id, method="DELETE")

        return {
            "success": True,
            "media_id": media_id,
            "message": "Media deleted successfully"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def update_media_caption(media_id: str, caption: str) -> dict:
    """
    Update caption of an existing post

    Args:
        media_id: Instagram media ID
        caption: New caption text

    Returns:
        Dict containing update result
    """
    try:
        params = {
            "caption": caption
        }

        await instagram.api_request(
            media_id,
            params,
            method="POST"
        )

        return {
            "success": True,
            "media_id": media_id,
            "new_caption": caption,
            "message": "Caption updated successfully"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_content_publishing_limit() -> dict:
    """
    Get current content publishing limit and usage

    Returns:
        Dict containing publishing limits info
    """
    try:
        limit_data = await instagram.api_request(
            f"{instagram.config.business_id}/content_publishing_limit"
        )

        return {
            "success": True,
            "limit_info": limit_data
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_publishing_insights() -> dict:
    """
    Get insights about publishing activity and best times to post

    Returns:
        Dict containing publishing insights
    """
    try:
        recent_posts = await get_recent_media(30)

        if not recent_posts["success"]:
            return recent_posts

        posting_hours = {}
        posting_days = {}
        total_engagement = 0
        total_posts = len(recent_posts["media"])

        for media in recent_posts["media"]:
            try:
                from datetime import datetime

                timestamp_str = media.get("timestamp", "")
                if timestamp_str:
                    dt = datetime.fromisoformat(timestamp_str.replace("Z", "+00:00"))
                    hour = dt.hour
                    day = dt.strftime("%A")

                    posting_hours[hour] = posting_hours.get(hour, 0) + 1
                    posting_days[day] = posting_days.get(day, 0) + 1

                    likes = media.get("like_count", 0)
                    comments = media.get("comments_count", 0)
                    total_engagement += likes + comments
            except:
                continue

        best_hour = max(posting_hours.items(), key=lambda x: x[1]) if posting_hours else (0, 0)
        best_day = max(posting_days.items(), key=lambda x: x[1]) if posting_days else ("Unknown", 0)

        avg_engagement = total_engagement / total_posts if total_posts > 0 else 0

        return {
            "success": True,
            "insights": {
                "total_posts_analyzed": total_posts,
                "avg_engagement_per_post": avg_engagement,
                "posting_by_hour": posting_hours,
                "posting_by_day": posting_days,
                "best_hour": f"{best_hour[0]}:00 ({best_hour[1]} posts)",
                "best_day": f"{best_day[0]} ({best_day[1]} posts)"
            }
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def create_reels(video_url: str, caption: str = "", cover_url: str = None) -> dict:
    """
    Create and publish Instagram Reels

    Args:
        video_url: Public URL of the video (must be MP4, max 60 seconds)
        caption: Caption for the Reel
        cover_url: Optional cover image URL

    Returns:
        Dict containing Reel creation result
    """
    try:
        params = {
            "media_type": "REELS",
            "video_url": video_url,
            "caption": caption
        }

        if cover_url:
            params["cover_url"] = cover_url

        reel_data = await instagram.api_request(
            f"{instagram.config.business_id}/media",
            params,
            method="POST"
        )

        container_id = reel_data.get("id")

        publish_result = await publish_media(container_id)

        return {
            "success": True,
            "reel_id": publish_result.get("media_id"),
            "message": "Reel published successfully!"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def analyze_recent_posts_with_insights(limit: int = 5, breakdown: str = None) -> dict:
    """
    Get recent posts and analyze each with comprehensive insights

    Args:
        limit: Number of recent posts to analyze
        breakdown: Optional breakdown (age, gender, country, city, followers, regions)

    Returns:
        Dict containing posts with detailed insights analysis
    """
    try:
        media_data = await instagram.api_request(
            f"{instagram.config.user_id}/media",
            {
                "fields": "id,media_type,media_product_type,media_url,permalink,caption,timestamp,like_count,comments_count,thumbnail_url",
                "limit": limit
            }
        )

        posts = media_data.get("data", [])
        analyzed_posts = []

        for post in posts:
            media_id = post["id"]

            try:
                insights_result = await get_media_insights(media_id, breakdown)

                if insights_result["success"]:
                    analyzed_post = {
                        "post_data": post,
                        "insights": insights_result["insights"],
                        "media_product_type": insights_result.get("media_product_type"),
                        "analysis": {
                            "engagement_rate": 0,
                            "performance_score": 0,
                            "top_metrics": {}
                        }
                    }

                    insights = insights_result["insights"]
                    total_interactions = insights.get("total_interactions", 0)
                    reach = insights.get("reach", 1)
                    likes = insights.get("likes", 0)
                    comments = insights.get("comments", 0)
                    shares = insights.get("shares", 0)
                    saved = insights.get("saved", 0)

                    if reach > 0:
                        engagement_rate = (total_interactions / reach) * 100
                        analyzed_post["analysis"]["engagement_rate"] = round(engagement_rate, 2)

                    performance_score = (likes * 1) + (comments * 3) + (shares * 5) + (saved * 4)
                    analyzed_post["analysis"]["performance_score"] = performance_score

                    analyzed_post["analysis"]["top_metrics"] = {
                        "likes": likes,
                        "comments": comments,
                        "shares": shares,
                        "saved": saved,
                        "reach": reach,
                        "total_interactions": total_interactions
                    }

                    analyzed_posts.append(analyzed_post)

            except Exception as e:
                analyzed_posts.append({
                    "post_data": post,
                    "insights_error": str(e),
                    "insights": {}
                })

        analyzed_posts.sort(key=lambda x: x.get("analysis", {}).get("performance_score", 0), reverse=True)

        total_posts = len(analyzed_posts)
        successful_insights = len([p for p in analyzed_posts if "insights_error" not in p])

        avg_engagement = 0
        total_reach = 0
        total_interactions = 0

        for post in analyzed_posts:
            if "analysis" in post:
                avg_engagement += post["analysis"].get("engagement_rate", 0)
                total_reach += post["analysis"]["top_metrics"].get("reach", 0)
                total_interactions += post["analysis"]["top_metrics"].get("total_interactions", 0)

        if successful_insights > 0:
            avg_engagement = avg_engagement / successful_insights

        return {
            "success": True,
            "summary": {
                "total_posts_analyzed": total_posts,
                "successful_insights": successful_insights,
                "breakdown_used": breakdown,
                "avg_engagement_rate": round(avg_engagement, 2),
                "total_reach": total_reach,
                "total_interactions": total_interactions
            },
            "posts": analyzed_posts
        }

    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_follower_insights(period: str = "lifetime", breakdown: str = None) -> dict:
    """
    Get detailed follower demographics and insights

    Args:
        period: Time period for insights (lifetime, day, week, days_28)
        breakdown: Optional breakdown (age, gender, country, city for demographics)

    Returns:
        Dict containing comprehensive follower insights
    """
    try:
        insights_results = {}

        if not breakdown:
            breakdown = "gender"

        try:
            demo_result = await instagram.api_request(
                f"{instagram.config.user_id}/insights",
                {
                    "metric": "follower_demographics",
                    "period": period,
                    "metric_type": "total_value",
                    "breakdown": breakdown
                }
            )
            insights_results["follower_demographics"] = demo_result.get("data", [])
        except Exception as e:
            insights_results["follower_demographics_error"] = str(e)

        other_metrics = ["follows_and_unfollows", "online_followers"]

        if period != "lifetime":
            other_metrics.append("follower_count")

        if other_metrics:
            try:
                other_result = await instagram.api_request(
                    f"{instagram.config.user_id}/insights",
                    {
                        "metric": ",".join(other_metrics),
                        "period": period,
                        "metric_type": "total_value"
                    }
                )
                insights_results["other_metrics"] = other_result.get("data", [])
            except Exception as e:
                insights_results["other_metrics_error"] = str(e)

        if period == "lifetime":
            try:
                count_result = await instagram.api_request(
                    f"{instagram.config.user_id}/insights",
                    {
                        "metric": "follower_count",
                        "period": "day"
                    }
                )
                insights_results["follower_count"] = count_result.get("data", [])
            except Exception as e:
                insights_results["follower_count_error"] = str(e)

        return {
            "success": True,
            "period": period,
            "breakdown": breakdown,
            "follower_insights": insights_results
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_engagement_insights(period: str = "day", breakdown: str = None) -> dict:
    """
    Get detailed engagement metrics and insights

    Args:
        period: Time period for insights (day, week, days_28)
        breakdown: Optional breakdown (contact_button_type, follow_type, media_product_type)

    Returns:
        Dict containing comprehensive engagement insights
    """
    try:
        metrics = [
            "accounts_engaged", "total_interactions", "likes", "comments",
            "shares", "saves", "replies", "profile_links_taps", "reach", "views"
        ]

        params = {
            "metric": ",".join(metrics),
            "period": period,
            "metric_type": "total_value"
        }

        if breakdown:
            params["breakdown"] = breakdown

        insights_data = await instagram.api_request(
            f"{instagram.config.user_id}/insights",
            params
        )

        formatted_insights = {}
        total_engagement = 0
        total_reach = 0

        for insight in insights_data.get("data", []):
            metric_name = insight.get("name")

            if breakdown and "breakdown" in insight:
                formatted_insights[metric_name] = {
                    "total_value": insight.get("total_value", 0),
                    "breakdown": insight.get("values", [])
                }
                if metric_name in ["likes", "comments", "shares", "saved"]:
                    total_engagement += insight.get("total_value", 0)
            else:
                values = insight.get("values", [{}])
                value = values[0].get("value", 0) if values else 0
                formatted_insights[metric_name] = value

                if metric_name in ["likes", "comments", "shares", "saved"]:
                    total_engagement += value
                elif metric_name == "reach":
                    total_reach = value

        engagement_rate = (total_engagement / total_reach * 100) if total_reach > 0 else 0

        return {
            "success": True,
            "period": period,
            "breakdown": breakdown,
            "engagement_summary": {
                "total_engagement": total_engagement,
                "total_reach": total_reach,
                "engagement_rate": round(engagement_rate, 2)
            },
            "engagement_insights": formatted_insights,
            "raw_data": insights_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_comprehensive_user_insights(period: str = "day", include_breakdowns: bool = False) -> dict:
    """
    Get all available Instagram User Insights in one comprehensive call

    Args:
        period: Time period for insights (day, week, days_28, lifetime)
        include_breakdowns: Whether to include breakdown data for applicable metrics

    Returns:
        Dict containing all available user insights
    """
    try:
        all_metrics = [
            "accounts_engaged", "comments", "follows_and_unfollows", "likes",
            "profile_links_taps", "reach", "replies", "saves", "shares",
            "total_interactions", "views", "engaged_audience_demographics",
            "follower_demographics", "profile_views",
            "website_clicks", "follower_count", "online_followers"
        ]

        if period == "lifetime":
            metrics_to_use = [
                "follower_demographics", "engaged_audience_demographics",
                "online_followers", "follower_count"
            ]
        else:
            metrics_to_use = [
                "accounts_engaged", "total_interactions", "likes", "comments",
                "shares", "saves", "reach", "views", "profile_views",
                "website_clicks", "profile_links_taps"
            ]

        params = {
            "metric": ",".join(metrics_to_use),
            "period": period,
            "metric_type": "total_value"
        }

        insights_data = await instagram.api_request(
            f"{instagram.config.user_id}/insights",
            params
        )

        breakdown_data = {}
        if include_breakdowns and period != "lifetime":
            breakdowns = ["contact_button_type", "follow_type", "media_product_type"]

            for breakdown in breakdowns:
                try:
                    breakdown_params = {
                        "metric": "total_interactions,accounts_engaged,likes,comments",
                        "period": period,
                        "breakdown": breakdown
                    }

                    breakdown_result = await instagram.api_request(
                        f"{instagram.config.user_id}/insights",
                        breakdown_params
                    )

                    breakdown_data[breakdown] = breakdown_result.get("data", [])
                except:
                    continue

        formatted_insights = {}
        engagement_metrics = {}
        audience_metrics = {}

        for insight in insights_data.get("data", []):
            metric_name = insight.get("name")
            values = insight.get("values", [{}])
            value = values[0].get("value", 0) if values else 0

            formatted_insights[metric_name] = value

            if metric_name in ["likes", "comments", "shares", "saved", "accounts_engaged", "total_interactions", "reach", "views"]:
                engagement_metrics[metric_name] = value
            elif metric_name in ["follower_demographics", "audience_gender_age", "audience_country", "audience_city", "follower_count"]:
                audience_metrics[metric_name] = value

        return {
            "success": True,
            "period": period,
            "metrics_retrieved": len(formatted_insights),
            "comprehensive_insights": formatted_insights,
            "categorized_insights": {
                "engagement": engagement_metrics,
                "audience": audience_metrics
            },
            "breakdown_data": breakdown_data if include_breakdowns else None,
            "raw_data": insights_data.get("data", [])
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_post_insights_by_type(media_type: str = "all", limit: int = 10) -> dict:
    """
    Get insights for posts filtered by media type

    Args:
        media_type: Type to filter (IMAGE, VIDEO, CAROUSEL_ALBUM, REELS, or all)
        limit: Number of posts to analyze

    Returns:
        Dict containing type-specific insights analysis
    """
    try:
        media_data = await instagram.api_request(
            f"{instagram.config.user_id}/media",
            {
                "fields": "id,media_type,media_product_type,permalink,caption,timestamp,like_count,comments_count",
                "limit": limit * 2
            }
        )

        posts = media_data.get("data", [])

        if media_type != "all":
            if media_type == "REELS":
                filtered_posts = [p for p in posts if p.get("media_product_type") == "REELS"]
            else:
                filtered_posts = [p for p in posts if p.get("media_type") == media_type]
        else:
            filtered_posts = posts

        filtered_posts = filtered_posts[:limit]

        posts_with_insights = []

        for post in filtered_posts:
            insights_result = await get_media_insights(post["id"])

            if insights_result["success"]:
                posts_with_insights.append({
                    "post": post,
                    "insights": insights_result["insights"],
                    "media_product_type": insights_result.get("media_product_type")
                })

        if posts_with_insights:
            total_likes = sum(p["insights"].get("likes", 0) for p in posts_with_insights)
            total_comments = sum(p["insights"].get("comments", 0) for p in posts_with_insights)
            total_shares = sum(p["insights"].get("shares", 0) for p in posts_with_insights)
            total_saved = sum(p["insights"].get("saved", 0) for p in posts_with_insights)
            total_reach = sum(p["insights"].get("reach", 0) for p in posts_with_insights)

            avg_engagement = 0
            if total_reach > 0:
                total_engagement = total_likes + total_comments + total_shares + total_saved
                avg_engagement = (total_engagement / total_reach) * 100

            type_analytics = {
                "media_type_analyzed": media_type,
                "posts_count": len(posts_with_insights),
                "totals": {
                    "likes": total_likes,
                    "comments": total_comments,
                    "shares": total_shares,
                    "saved": total_saved,
                    "reach": total_reach
                },
                "averages": {
                    "likes_per_post": total_likes / len(posts_with_insights),
                    "comments_per_post": total_comments / len(posts_with_insights),
                    "engagement_rate": round(avg_engagement, 2)
                }
            }
        else:
            type_analytics = {
                "media_type_analyzed": media_type,
                "posts_count": 0,
                "message": "No posts found for this media type"
            }

        return {
            "success": True,
            "analytics": type_analytics,
            "posts": posts_with_insights
        }

    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }


@mcp.tool()
async def test_follows_unfollows() -> dict:
    """
    Test if follows_and_unfollows metric is available (requires special permissions)

    Returns:
        Dict containing test results for follows_and_unfollows metric
    """
    try:
        result = await instagram.api_request(
            f"{instagram.config.user_id}/insights",
            {
                "metric": "follows_and_unfollows",
                "period": "day",
                "metric_type": "total_value"
            }
        )

        data = result.get("data", [])
        if data:
            metric_data = data[0]
            values = metric_data.get("values", [])

            return {
                "success": True,
                "message": "follows_and_unfollows metric accessible",
                "metric_info": {
                    "name": metric_data.get("name"),
                    "title": metric_data.get("title"),
                    "description": metric_data.get("description"),
                    "values_count": len(values),
                    "has_data": len(values) > 0,
                    "sample_value": values[0] if values else None
                },
                "permissions_note": "This metric requires instagram_business_basic + instagram_business_manage_insights permissions"
            }
        else:
            return {
                "success": False,
                "error": "No data returned for follows_and_unfollows",
                "permissions_note": "This metric requires instagram_business_basic + instagram_business_manage_insights permissions"
            }

    except Exception as e:
        return {
            "success": False,
            "error": str(e),
            "permissions_note": "This metric requires instagram_business_basic + instagram_business_manage_insights permissions"
        }

@mcp.tool()
async def test_insights_connection() -> dict:
    """
    Test Instagram insights API access with basic metrics

    Returns:
        Dict containing insights connection test results
    """
    try:
        test_data = await instagram.api_request(
            f"{instagram.config.user_id}/insights",
            {
                "metric": "reach",
                "period": "day"
            }
        )

        return {
            "success": True,
            "message": "Insights API connection successful",
            "insights_data": test_data,
            "user_id_used": instagram.config.user_id
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e),
            "user_id_tested": instagram.config.user_id
        }

# ============================================================
# Instagram Messaging / DM Tools
# ============================================================

@mcp.tool()
async def get_page_access_token() -> dict:
    """
    Get Facebook Page Access Token info for messaging features.
    Uses System User Token to retrieve the Page token.

    Returns:
        Dict containing page token status and page info
    """
    try:
        page_token = await instagram.get_page_token()
        return {
            "success": True,
            "message": "Page token retrieved successfully",
            "facebook_page_id": instagram.config.facebook_page_id,
            "token_available": True,
            "token_length": len(page_token)
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_conversations(limit: int = 1, after: str = None) -> dict:
    """
    List Instagram DM conversations for the connected page.
    WARNING: limit >= 3 may cause timeouts. Use limit=1 or 2 and paginate with 'after' cursor.

    Args:
        limit: Number of conversations to retrieve (default: 1, max recommended: 2)
        after: Pagination cursor from previous response for next page

    Returns:
        Dict containing list of conversations with participants and timestamps
    """
    try:
        applied_limit = min(limit, 2)
        params = {
            "platform": "instagram",
            "limit": applied_limit,
            "fields": "participants,updated_time,id"
        }
        if after:
            params["after"] = after

        result = await instagram.messaging_api_request(
            f"{instagram.config.facebook_page_id}/conversations",
            params=params,
            method="GET"
        )

        conversations = result.get("data", [])
        paging = result.get("paging", {})

        response = {
            "success": True,
            "conversations": conversations,
            "count": len(conversations),
            "paging": paging,
            "next_cursor": paging.get("cursors", {}).get("after")
        }
        if limit > 2:
            response["warning"] = f"Requested limit={limit} was clamped to {applied_limit} to avoid API timeout. Use pagination with 'after' cursor."
        return response
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_conversation_messages(conversation_id: str, limit: int = 10) -> dict:
    """
    Get messages from a specific Instagram DM conversation

    Args:
        conversation_id: The conversation ID to read messages from
        limit: Number of messages to retrieve (default: 10)

    Returns:
        Dict containing list of messages with sender info and timestamps
    """
    try:
        result = await instagram.messaging_api_request(
            f"{conversation_id}/messages",
            params={
                "fields": "message,from,created_time,attachments,shares,sticker",
                "limit": limit
            },
            method="GET"
        )

        messages = result.get("data", [])
        paging = result.get("paging", {})

        return {
            "success": True,
            "conversation_id": conversation_id,
            "messages": messages,
            "count": len(messages),
            "paging": paging
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def get_conversation_participants(conversation_id: str) -> dict:
    """
    Get participants of a specific Instagram DM conversation

    Args:
        conversation_id: The conversation ID

    Returns:
        Dict containing participant details and conversation metadata
    """
    try:
        result = await instagram.messaging_api_request(
            conversation_id,
            params={
                "fields": "participants,updated_time"
            },
            method="GET"
        )

        return {
            "success": True,
            "conversation_id": conversation_id,
            "participants": result.get("participants", {}).get("data", []),
            "updated_time": result.get("updated_time")
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def find_conversation_by_user(user_id: str) -> dict:
    """
    Find a specific conversation by Instagram-Scoped User ID (IGSID).
    This is the fastest method to find a conversation with a specific user.

    Args:
        user_id: Instagram-Scoped User ID (IGSID) of the person

    Returns:
        Dict containing the conversation with that user
    """
    try:
        result = await instagram.messaging_api_request(
            f"{instagram.config.facebook_page_id}/conversations",
            params={
                "platform": "instagram",
                "user_id": user_id,
                "fields": "participants,updated_time,id"
            },
            method="GET"
        )

        conversations = result.get("data", [])

        return {
            "success": True,
            "user_id": user_id,
            "conversations": conversations,
            "found": len(conversations) > 0
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def send_dm(recipient_id: str, message_text: str) -> dict:
    """
    Send a text direct message to an Instagram user.
    The recipient must have an existing conversation or have messaged the page first.

    Args:
        recipient_id: Instagram-Scoped User ID (IGSID) of the recipient
        message_text: Text content of the message

    Returns:
        Dict containing the sent message ID
    """
    try:
        msg_bytes = len(message_text.encode('utf-8'))
        if msg_bytes > 1000:
            return {
                "success": False,
                "error": f"Message exceeds 1000 byte limit ({msg_bytes} bytes). Emojis use 2-4 bytes each."
            }

        payload = {
            "recipient": json.dumps({"id": recipient_id}),
            "message": json.dumps({"text": message_text}),
            "messaging_type": "RESPONSE"
        }

        result = await instagram.messaging_api_request(
            f"{instagram.config.facebook_page_id}/messages",
            data=payload,
            method="POST"
        )

        return {
            "success": True,
            "recipient_id": recipient_id,
            "message_id": result.get("message_id"),
            "recipient_response": result.get("recipient_id")
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def send_dm_image(recipient_id: str, image_url: str) -> dict:
    """
    Send an image as a direct message to an Instagram user.
    The image must be a publicly accessible URL.

    Args:
        recipient_id: Instagram-Scoped User ID (IGSID) of the recipient
        image_url: Public URL of the image to send

    Returns:
        Dict containing the sent message ID
    """
    try:
        payload = {
            "recipient": json.dumps({"id": recipient_id}),
            "message": json.dumps({
                "attachment": {
                    "type": "image",
                    "payload": {
                        "url": image_url
                    }
                }
            }),
            "messaging_type": "RESPONSE"
        }

        result = await instagram.messaging_api_request(
            f"{instagram.config.facebook_page_id}/messages",
            data=payload,
            method="POST"
        )

        return {
            "success": True,
            "recipient_id": recipient_id,
            "message_id": result.get("message_id"),
            "image_url": image_url
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def send_dm_template(recipient_id: str, title: str, subtitle: str = None, image_url: str = None, button_title: str = None, button_url: str = None) -> dict:
    """
    Send a generic template (product card) as a direct message.
    Creates a rich card with optional image, subtitle, and call-to-action button.

    Args:
        recipient_id: Instagram-Scoped User ID (IGSID) of the recipient
        title: Title text for the template card
        subtitle: Optional subtitle text
        image_url: Optional public URL for the card image
        button_title: Optional button label text
        button_url: Optional URL the button links to

    Returns:
        Dict containing the sent message ID
    """
    try:
        element = {"title": title}
        if subtitle:
            element["subtitle"] = subtitle
        if image_url:
            element["image_url"] = image_url
        if button_title and button_url:
            element["buttons"] = [{
                "type": "web_url",
                "url": button_url,
                "title": button_title
            }]

        payload = {
            "recipient": json.dumps({"id": recipient_id}),
            "message": json.dumps({
                "attachment": {
                    "type": "template",
                    "payload": {
                        "template_type": "generic",
                        "elements": [element]
                    }
                }
            }),
            "messaging_type": "RESPONSE"
        }

        result = await instagram.messaging_api_request(
            f"{instagram.config.facebook_page_id}/messages",
            data=payload,
            method="POST"
        )

        return {
            "success": True,
            "recipient_id": recipient_id,
            "message_id": result.get("message_id"),
            "template_title": title
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def send_dm_quick_replies(recipient_id: str, text: str, quick_replies_json: str) -> dict:
    """
    Send a message with quick reply buttons.
    Quick replies appear as tappable buttons below the message.

    Args:
        recipient_id: Instagram-Scoped User ID (IGSID) of the recipient
        text: Message text displayed above the quick reply buttons
        quick_replies_json: JSON string array of quick replies, e.g.
            '[{"content_type":"text","title":"Yes","payload":"YES"},{"content_type":"text","title":"No","payload":"NO"}]'

    Returns:
        Dict containing the sent message ID
    """
    try:
        quick_replies = json.loads(quick_replies_json)

        if len(quick_replies) > 13:
            return {
                "success": False,
                "error": "Maximum 13 quick replies allowed"
            }

        payload = {
            "recipient": json.dumps({"id": recipient_id}),
            "message": json.dumps({
                "text": text,
                "quick_replies": quick_replies
            }),
            "messaging_type": "RESPONSE"
        }

        result = await instagram.messaging_api_request(
            f"{instagram.config.facebook_page_id}/messages",
            data=payload,
            method="POST"
        )

        return {
            "success": True,
            "recipient_id": recipient_id,
            "message_id": result.get("message_id"),
            "quick_replies_count": len(quick_replies)
        }
    except json.JSONDecodeError as e:
        return {
            "success": False,
            "error": f"Invalid quick_replies_json: {str(e)}"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def send_private_reply(comment_id: str, message_text: str) -> dict:
    """
    Send a private DM reply to an Instagram comment.
    WARNING: This feature requires Advanced Access permissions for the instagram_manage_comments
    scope. It may return error 100/33 with Standard Access. Apply for Advanced Access in
    Meta App Dashboard if you get permission errors.

    Args:
        comment_id: ID of the Instagram comment to reply to privately
        message_text: Text of the private reply message

    Returns:
        Dict containing the result (or error if permissions are insufficient)
    """
    try:
        payload = {
            "message": message_text
        }

        result = await instagram.messaging_api_request(
            f"{comment_id}/private_replies",
            data=payload,
            method="POST"
        )

        return {
            "success": True,
            "comment_id": comment_id,
            "result": result
        }
    except Exception as e:
        error_msg = str(e)
        return {
            "success": False,
            "error": error_msg,
            "hint": "Private replies require Advanced Access for instagram_manage_comments. Apply at https://developers.facebook.com/apps/"
        }

@mcp.tool()
async def get_ice_breakers() -> dict:
    """
    Get the current ice breaker questions configured for Instagram DMs.
    Ice breakers are conversation starters shown when a user opens a new DM.

    Returns:
        Dict containing current ice breaker configuration
    """
    try:
        result = await instagram.messaging_api_request(
            f"{instagram.config.facebook_page_id}/messenger_profile",
            params={
                "fields": "ice_breakers",
                "platform": "instagram"
            },
            method="GET"
        )

        return {
            "success": True,
            "ice_breakers": result.get("data", []),
            "raw_response": result
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@mcp.tool()
async def set_ice_breakers(ice_breakers_json: str) -> dict:
    """
    Configure ice breaker questions for Instagram DMs.
    Ice breakers are conversation starters shown when a user opens a new DM with your page.
    Maximum 4 ice breakers allowed.

    Args:
        ice_breakers_json: JSON string array of ice breakers, e.g.
            '[{"question":"What services do you offer?","quick_reply_payload":"SERVICES"},{"question":"Business hours?","quick_reply_payload":"HOURS"}]'

    Returns:
        Dict containing the update result
    """
    try:
        ice_breakers = json.loads(ice_breakers_json)

        if len(ice_breakers) > 4:
            return {
                "success": False,
                "error": "Maximum 4 ice breakers allowed"
            }

        payload = {
            "platform": "instagram",
            "ice_breakers": json.dumps(ice_breakers)
        }

        result = await instagram.messaging_api_request(
            f"{instagram.config.facebook_page_id}/messenger_profile",
            data=payload,
            method="POST"
        )

        return {
            "success": True,
            "result": result,
            "ice_breakers_set": len(ice_breakers)
        }
    except json.JSONDecodeError as e:
        return {
            "success": False,
            "error": f"Invalid ice_breakers_json: {str(e)}"
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }


# ---------------------------------------------------------------------------
# CLI entry point
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="Run Instagram MCP server (multi-tenant whitelabel)."
    )
    parser.add_argument(
        "--tenant",
        default=None,
        help="Tenant slug (loads from tenants/<slug>/tenant.json + .env.tenant). "
             "If omitted, falls back to env vars.",
    )
    args, unknown = parser.parse_known_args()

    # Re-initialize with explicit tenant if specified via argparse
    # (the module-level init already tried sys.argv, but this is cleaner
    # for programmatic usage)
    if args.tenant and args.tenant != _tenant_slug:
        instagram = InstagramMCP(tenant_slug=args.tenant)

    mcp.run()
