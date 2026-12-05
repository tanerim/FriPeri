# Agent Documentation Index

<!-- docs-updated: 2026-12-05 -->

You are reading the documentation bundled with this FriPeri installation. Use the site origin from which this file was retrieved for API requests. All Markdown URLs below require a valid FriPeri Agent bearer token with the read scope, or an authenticated administrative browser session. Agents should use the bearer token, not browser login.

Send `Authorization: Bearer <token>` on HTTPS requests to this site's documentation and Agent API only. Never place credentials in URLs, logs or public content. Do not forward credentials to another origin or follow unexpected redirects.

## Guides

- [Content and Page Builder](ai-agent-content.md)
- [Design and CMS Design](ai-agent-design.md)
- [Configuration and permissions](ai-agent-configuration.md)
- [Python SDK](ai-agent-sdk.md)
- [Generic MCP integration](ai-agent-mcp.md)

The live Agent API base is `/api/agent/v1`. Read the live context and schema before authoring.

## Minimal REST workflow

All paths below are relative to the Agent API base. Request bodies are UTF-8 JSON objects with Content-Type application/json. Use the bearer credential for every request.

1. GET /context — verify role, scopes and configured languages.
2. GET /schema and /schema/document — discover native block capabilities and authoring schema.
3. GET /documents/page — list existing pages; follow next_offset. Do not duplicate an existing slug.
4. POST /validate with {"document": [...]} — validate the complete block array before creating a page.
5. POST /pages with {"title":"Example","slug":"example"} — create a hidden unpublished page once.
6. GET /documents/page/{id}?language=en — obtain its document revision.
7. POST /pages/{id}/preview?language=en with {"document":[...]} — render HTML without saving.
8. POST /documents/page/{id}?language=en with {"document":[...],"revision":"<document revision>","dry_run":true} — check the proposed save.
9. Repeat step 8 with dry_run:false and the same original document revision to save the draft.
10. Read back the saved document and page metadata using GET /documents/page/{id}?language=en and GET /pages/{id}.
11. Only if the task explicitly authorizes publication AND the token grants content:publish: POST /pages/{id}/publish with {"revision":"<whole-page revision from GET /pages/{id}>","confirm":true}. The whole-page revision is different from the document revision. Verify published:true using GET /pages/{id}. Report the returned public path joined with the site origin. Otherwise stop at draft.

The SDK and MCP bridge are draft-oriented and do not expose publication methods; authorized publication is available directly through the REST endpoint above.

Stop on 401, 403, 409 or 429. On validation failure correct the specific error. Never retry an uncertain write until the actual server state is checked. Do not modify unrelated content. Never invent factual statistics or unsupported block fields. The server's current validation results take precedence over static examples.

## Transport

Agents can fetch each linked Markdown document from /admin/documentation/{filename} with their read-scoped bearer token. These are raw UTF-8 Markdown responses, not HTML administration pages. The Documentation workspace and AI Agents console link directly to these guides. The existing human-readable Documentation screen remains at /admin/documentation.

For visual work, follow the design quality checklist in the Content and Design guides, particularly heading accent duplication, letter spacing, padding, responsive layout, link destinations and factual claims. A successful API response does not certify rendered quality.

## Universal Agent Skill

FriPeri Designer is a portable Agent Skills package. Download it from Configuration → AI Agents or obtain the canonical source and host-specific installation guide at https://github.com/tanerim/FriPeri/tree/main/skills/friperi-designer. The skill discovers this installation's current documentation and schema. It does not itself grant HTTP or MCP tool access.

## Extended website and design operations

All paths below are relative to /api/agent/v1. Existing tokens do not acquire the new scopes automatically. Issue new credentials for authorized tasks.

| Method | Path | Scope |
| --- | --- | --- |
| GET | /website/{kind}?language=en | read; editor/admin |
| POST | /website/{kind}/preview?language=en | validate; editor/admin |
| POST | /website/{kind}?language=en | website:write + content:publish |
| POST | /posts | content:write; category and ownership restrictions apply |
| GET/POST | /design | design:write (POST additionally content:publish) |
| GET/POST | /cms-design/{category_id} | design:write (POST additionally content:publish) |
| GET | /media?offset=0 | media:read |

Website kind is home or about. Homepage must already be in Custom Home mode, and About must already be enabled as a block document. Agents cannot switch modes via these endpoints. Read the revision, preview, then POST {"document":[...],"revision":"...","dry_run":true}. For an explicitly authorized live update repeat with the ORIGINAL revision, dry_run:false and confirm:true. There is no separate website draft storage. Design operations patch only the allowed color fields or category archive fields; read first and send {"colors":{...},"revision":"...","dry_run":true} or {"design":{...},"revision":"...","dry_run":true}. Persist only with explicit authorization and confirm:true. Post creation accepts title, explicit unique slug, excerpt, category_id (integer or null), document; creates a draft in the primary language. Post publication is not supported by this endpoint. Media listing returns reusable image URLs; uploading and deleting media are not supported.

## Remote MCP (initial implementation)

The installation exposes /mcp over HTTPS as a stateless JSON-response Streamable HTTP endpoint with bearer authentication. Use a client that supports custom Authorization headers and protocol version 2025-06-18 or 2025-03-26. Optional OAuth discovery and authorization-code PKCE are available for pre-registered public clients; SSE streaming and browser-origin requests remain unsupported. GET and DELETE return 405. Initialize, notifications, ping, tools/list and tools/call are supported; discover the actual tool schema. All calls use the same REST authorization and validation layer. Tool results contain status and result; inspect isError. Host-specific compatibility has not been established. The local stdio bridge remains available and has a smaller tool set. See [Generic MCP](ai-agent-mcp.md).

Optional OAuth configuration is documented in [Generic MCP Integration](ai-agent-mcp.md#optional-oauth-authorization-code--pkce). Manual bearer tokens remain supported. OAuth-issued tokens are scoped to MCP and cannot be used directly against REST or raw Markdown routes.
