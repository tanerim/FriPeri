# HTTP Route Reference

<!-- docs-updated: 2026-12-05 -->

Source-derived inventory of explicit HTTP route decorators in `main.py`, `agent_api.py`, `agent_admin.py` and `privileges.py`. Reviewed 2026-12-05. Paths include router prefixes; query parameters and request/response contracts are documented separately. Authorization is determined by handlers and middleware, not by presence in this table.

## Public, Setup & Account Routes

| Method | Route |
| --- | --- |
| `GET, HEAD` | `/static/images/friperi-section-{digest}.svg` |
| `GET, HEAD` | `/sitemap.xml` |
| `GET` | `/` |
| `HEAD` | `/` |
| `GET` | `/category/{slug}` |
| `GET` | `/posts/{slug}` |
| `GET` | `/about` |
| `GET` | `/contact` |
| `POST` | `/contact` |
| `GET` | `/set-language/{lang}` |
| `GET` | `/login` |
| `POST` | `/login` |
| `GET` | `/logout` |
| `GET` | `/pages/{slug}` |
| `GET` | `/health` |
| `GET` | `/favicon.ico` |
| `POST` | `/first-run/storage` |
| `GET` | `/first-run` |
| `POST` | `/first-run` |
| `GET, HEAD` | `/{root_name}` |

## Administrative Routes

| Method | Route |
| --- | --- |
| `GET` | `/admin/messages` |
| `POST` | `/admin/messages/{message_id}/delete` |
| `POST` | `/admin/messages/{message_id}/spam` |
| `POST` | `/admin/messages/unblock` |
| `GET` | `/admin/backup` |
| `POST` | `/admin/backup/create` |
| `POST` | `/admin/backup/upload` |
| `POST` | `/admin/backup/restore/{backup_name}` |
| `GET` | `/admin/backup/download/{backup_name}` |
| `GET` | `/admin/documentation/{filename}` |
| `GET` | `/admin/documentation` |
| `GET` | `/admin` |
| `GET` | `/admin/posts` |
| `GET` | `/admin/posts/new` |
| `POST` | `/admin/posts/new` |
| `GET` | `/admin/posts/{post_id}/edit` |
| `POST` | `/admin/posts/{post_id}/edit` |
| `POST` | `/admin/posts/{post_id}/delete` |
| `GET` | `/admin/categories` |
| `POST` | `/admin/categories` |
| `GET` | `/admin/categories/{category_id:int}/edit` |
| `POST` | `/admin/categories/{category_id:int}/edit` |
| `POST` | `/admin/categories/{category_id}/delete` |
| `GET` | `/admin/menu` |
| `POST` | `/admin/menu` |
| `GET` | `/admin/settings` |
| `POST` | `/admin/settings` |
| `POST` | `/admin/settings/sitemap` |
| `GET` | `/admin/cms-design` |
| `POST` | `/admin/cms-design` |
| `GET` | `/admin/design` |
| `POST` | `/admin/design/navbar-logo` |
| `GET` | `/admin/homepage` |
| `POST` | `/admin/design` |
| `POST` | `/admin/homepage` |
| `GET` | `/admin/custom-home` |
| `GET` | `/admin/about` |
| `GET` | `/admin/pages` |
| `POST` | `/admin/pages` |
| `GET` | `/admin/pages/{page_id:int}` |
| `POST` | `/admin/pages/{page_id:int}` |
| `POST` | `/admin/pages/{page_id:int}/delete` |
| `POST` | `/admin/about` |
| `POST` | `/admin/custom-home` |
| `POST` | `/admin/posts/new/preview` |
| `POST` | `/admin/posts/{post_id:int}/edit/preview` |
| `POST` | `/admin/about/preview` |
| `POST` | `/admin/pages/{page_id:int}/preview` |
| `POST` | `/admin/custom-home/preview` |
| `POST` | `/admin/section-svg` |
| `POST` | `/admin/posts/new/upload` |
| `POST` | `/admin/posts/{post_id:int}/edit/upload` |
| `POST` | `/admin/about/upload` |
| `POST` | `/admin/pages/{page_id:int}/upload` |
| `POST` | `/admin/custom-home/upload` |
| `GET` | `/admin/contact-details` |
| `POST` | `/admin/contact-details` |
| `GET` | `/admin/social-links` |
| `POST` | `/admin/social-links` |
| `GET` | `/admin/language` |
| `POST` | `/admin/language` |
| `GET` | `/admin/users` |
| `POST` | `/admin/users` |
| `POST` | `/admin/users/{account_id:int}/categories` |
| `POST` | `/admin/users/{account_id:int}` |
| `POST` | `/admin/users/{account_id:int}/delete` |
| `GET` | `/admin/media/picker` |
| `GET` | `/admin/media` |
| `POST` | `/admin/media/upload` |
| `GET` | `/admin/root-files` |
| `POST` | `/admin/root-files` |

## Agent REST API

| Method | Route |
| --- | --- |
| `GET` | `/api/agent/v1/schema` |
| `GET` | `/api/agent/v1/schema/document` |
| `GET` | `/api/agent/v1/context` |
| `GET` | `/api/agent/v1/documents/{kind}` |
| `GET` | `/api/agent/v1/documents/{kind}/{identifier}` |
| `POST` | `/api/agent/v1/validate` |
| `POST` | `/api/agent/v1/documents/{kind}/{identifier}` |
| `POST` | `/api/agent/v1/pages` |
| `POST` | `/api/agent/v1/pages/{identifier}/publish` |
| `GET` | `/api/agent/v1/pages/{identifier}` |
| `POST` | `/api/agent/v1/pages/{identifier}/preview` |
| `GET` | `/api/agent/v1/audit` |

## Agent Credential Administration

| Method | Route |
| --- | --- |
| `GET` | `/admin/ai-agents` |
| `GET` | `/admin/ai-agents/skill/download` |
| `POST` | `/admin/ai-agents/issue` |
| `POST` | `/admin/ai-agents/{token_id}/revoke` |

## Protected Directory Access & Administration

| Method | Route |
| --- | --- |
| `GET` | `/access/{folder}` |
| `POST` | `/access/{folder}/register` |
| `POST` | `/access/{folder}/login` |
| `POST` | `/access/{folder}/request` |
| `POST` | `/access/logout` |
| `GET` | `/admin/privileges` |
| `POST` | `/admin/privileges/security` |
| `POST` | `/admin/privileges/create` |
| `POST` | `/admin/privileges/{folder}/mode` |
| `GET` | `/admin/privileges/{folder}/files` |
| `POST` | `/admin/privileges/{folder}/files` |
| `POST` | `/admin/privileges/{folder}/mapping` |
| `POST` | `/admin/privileges/{folder}/{account_id}/{action}` |

## Static Mounts & Framework Routes

- `/static`: system static assets and uploads, subject to the static handler's restrictions.
- `/user_files`: protected directory mount with independent access checks.
- `/{root_name}`: only explicitly published, permitted root files.
- FastAPI-generated OpenAPI/documentation routes, if enabled by the application configuration, are not application-owned route decorators.

## Agent Authorization

Use `Authorization: Bearer <token>` on the same HTTPS origin. `read` covers context, capabilities, recursive document schema and permitted content reads. `validate` covers validation and page preview. `content:write` covers page creation and document replacement; published targets additionally require `content:publish`. Standalone publication requires `content:publish`, explicit confirmation and the current whole-page revision. `audit:read` is administrator-only. The Agent admin routes require an administrator browser session and mutation CSRF checks. Raw allowlisted guides at `/admin/documentation/{filename}` accept read-scoped bearer credentials or a valid admin-area session.

See [Agent Documentation Index](ai-agent-index.md) for payloads and the full workflow. Browser form routes are internal UI contracts. Do not bypass CSRF, role restrictions or revision checks.
