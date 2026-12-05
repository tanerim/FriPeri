# Recent Features

<!-- docs-updated: 2026-12-05 -->

This page summarizes functionality introduced in FriPeri's November–December 2026 development cycle. It describes the current implementation rather than a future roadmap.

## Administration dashboard

The **Dashboard** displays a welcome banner, post totals, published posts, drafts, categories, recent posts, and posts grouped by category. Administrator accounts additionally see:

| Metric | Source / meaning |
| --- | --- |
| Published pages | Count of rows with `published=1` in `custom_pages` |
| CMS users | Accounts in `users` (administrator, editor, and content creator) |
| Private directories | Private entries in `privilege_directories`, excluding reserved `images` and `uploads` |
| Access accounts | Separate accounts in `privilege_accounts` |
| Pending access requests | Rows in `privilege_requests` with status `pending` |

Two lightweight horizontal stacked charts visualize **post publishing status** (published / draft) and **page publishing status** (published / unpublished). Values are generated server-side from SQLite; zero-result cases remain empty. Users without administrator rights do not receive the administrator-only counters.

The administrator sidebar uses a compact logo with height constrained to the viewport. Its navigation area scrolls independently to keep menu entries reachable, and the collapse/expand arrow has higher contrast.

## Website Design

**Website → Design** allows administrators to select preset color templates and configure the site's public-facing appearance. Controls include navigation styling and positioning, typography, logo options, page background, navigation colors, homepage feature bar, accent colors, separator colors, and footer. Color-field explanations identify the affected UI regions. Global site styling and category-specific **CMS Design** are separate features.

## Homepage composition

**Website → Homepage** offers a content-feed experience or a visual **Custom Home**. The builder includes starter layouts, a reusable block palette, a page-structure outline, edit-in-place controls, previews, and **Save & publish**. Public changes are not published merely by choosing a different layout; they must be saved.

## Controlled directory privileges

**Configuration → Privileges** controls **eligible top-level folders under `/user_files`**, with Public as the default. The `images` and `uploads` folders are not eligible for per-directory privilege management and remain publicly served by this mechanism. A Private folder requires a distinct directory-access account and administrator approval. This is independent of CMS login accounts.

Users can register (first name, last name, email, password), request access, and sign in to view approval status. New requests start as **Pending**. Administrators can **Approve**, **Deny**, **Revoke**, or reset an account password. Revocation and password resets invalidate previously issued directory sessions. An email address supplied during registration is **not automatically verified**; administrators should confirm the applicant's identity before approving.

The public access screen uses the configured **site name** followed by “Controlled Access.” Login and registration are mutually exclusive views and do not expose the protected directory name or unnecessary navigation links. Registration requires a signed form token. For browsers sending `Origin: null`, the backend accepts the request only when `Sec-Fetch-Site: same-origin` and the signed token validates. Cross-site submissions remain rejected.

**Deployment is security-sensitive:** protected `/user_files/` requests must pass through FastAPI. Do not serve them directly through aliases or CDN storage. The legacy `PRIVILEGES_STATIC_PROXY_CONFIRMED` setting relates to legacy static-folder handling, not the separated user-files mount. See [Directory Privileges](PRIVILEGES.md).

## External directory mappings

Administrators can approve existing external directory symlinks per eligible
user-files folder, with optional extension restrictions and enable/disable controls.
Mappings are stored in SQLite and inherit the folder's access policy. Existing
video links must be registered in the panel after upgrading. See
[Privileges](PRIVILEGES.md) for deployment and security details.

## Verification

For local or development installations:

```bash
python -m pip install -r requirements-dev.txt
python -m pytest -q tests/test_integration_flows.py tests/test_roles.py
python -m pytest -q tests/test_privileges.py tests/test_privilege_proxy.py \
  tests/test_privilege_folder_filters.py tests/test_privilege_video_archive.py
```

The Starlette test client in the pinned application requires `httpx2`, which is included in `requirements-dev.txt`.

## Screenshots

The repository README presents screenshots of the Dashboard, Website Design, and Homepage editor under **Admin interface**.

## December 2026: Shared Builder & Agent Integration

Posts, Pages, About and Custom Home use the shared block editor with responsive previews, layout templates, nested grids, appearance controls and reusable media. New standalone pages can be saved as drafts before publication. Configuration → AI Agents manages scoped bearer credentials and successful mutation history. The REST API supports schema discovery, page creation, validation, preview, revision-aware saves and authorized publication. The Python SDK and generic stdio MCP bridge support draft workflows. Documentation provides categorized navigation, search, highlighted code, and authenticated raw Agent guides. See [Agent Documentation](ai-agent-index.md).
