# Application Architecture

<!-- docs-updated: 2026-12-05 -->

## Structure

FriPeri is a Python FastAPI application with server-rendered Jinja2 templates, browser-side JavaScript and CSS, and a local SQLite database. A basic deployment requires neither a separate database server nor an external SMTP service.

| Module or directory | Role |
| --- | --- |
| `main.py` | FastAPI routes, admin pages, authentication, sessions, uploads, backups and public pages. |
| `initialization.py` | Database initialization, schema migration, first-run validation and password hashing. |
| `site_defaults.py` | Default setting values, optionally derived from environment variables. |
| `localization.py`, `language_migration.py` | Language support and content migration. |
| `custom_home.py` | Shared native block validation and rendering. |
| `agent_api.py`, `agent_schema.py` | Scoped bearer authentication, Agent REST API and authoring schema. |
| `agent_admin.py`, `agent_tokens.py` | Administrator credential management and local token CLI. |
| `friperi.py`, `friperi_mcp.py` | Dependency-free Python SDK and stdio MCP bridge. |
| `documentation.py` | Local Markdown discovery, grouped navigation, safe rendering and syntax highlighting. |
| `navigation.py` | Navigation helpers. |
| `scripts/generate_db.py` | CLI setup of a new instance. |
| `scripts/reset_friperi.py` | Factory reset helper. |
| `templates/` | Jinja2 public and administrator page templates. |
| `static/` | Styles, browser JavaScript and static assets. |
| `static/uploads/` | Runtime media files (not tracked in Git). |
| `db/` | Local SQLite database storage (database files not tracked in Git). |
| `translations/` | Language dictionaries and migration notes. |

## Request and startup lifecycle

1. Runtime paths, cookie flags and fallback signing key are configured from the environment.
2. At startup, an existing initialized database is migrated; a fresh database requires first-run setup.
3. First-run setup creates administrator credentials, persistent site configuration and a session secret.
4. Public HTTP routes render content with Jinja2; authenticated administrators use `/admin`.
5. Persistent content, administrator password hashes, messages and site configuration live in SQLite. Media files live separately in the uploads directory.

## Security-sensitive areas

- An initialized site's persistent session signing secret is loaded from database settings; a random fallback or `SITE_SECRET_KEY` is used before this point.
- Authentication uses salted password hashes; deployment must keep database files private.
- Backup endpoints, upload handling, static file serving, CSRF protection and administrative authorization require ongoing review.
- The new-installation screen must not be exposed to untrusted visitors before an administrator account is created.
- Uploaded images and contact-form content are untrusted input. Filesystem paths and resulting HTML output require appropriate checks.

This document is an architectural description, not a penetration-testing report.

## Related guides

[Installation](installation.md) · [Configuration](configuration.md) · [User guide](user-guide.md) · [Security policy](../SECURITY.md)

## Agent Integration

Agents authenticate independently of browser sessions at `/api/agent/v1`. Tokens are hashed, scoped, expiring and revocable. Mutations enforce current account roles and revision checks; successful content changes are audited. Read-scoped credentials also grant access to the six allowlisted raw Agent guides under `/admin/documentation/{filename}`. See [Agent documentation](ai-agent-index.md).
