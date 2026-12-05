"""Read and render locally maintained Markdown documentation for the admin panel."""
from __future__ import annotations

import html
import re
from functools import lru_cache
from pathlib import Path
from datetime import date
from urllib.parse import quote, unquote, urlsplit

import markdown

# Stable navigation labels independent of legacy Markdown title styles.
DOC_GROUPS = {
    "Getting Started": ("overview.md", "installation.md", "user-guide.md", "user-roles.md", "recent-features.md"),
    "AI & Integrations": ("ai-agent-index.md", "ai-agent-content.md", "ai-agent-design.md", "ai-agent-configuration.md", "ai-agent-sdk.md", "ai-agent-mcp.md"),
    "Operations": ("configuration.md", "deployment.md", "maintenance.md", "troubleshooting.md"),
    "Developer Reference": ("architecture.md", "development.md", "http-routes.md", "data-model.md", "testing.md", "support.md"),
    "Security & Access": ("PRIVILEGES.md", "dependency-security.md"),
}
DOC_TITLES = {
    "index.md": "Documentation Home", "overview.md": "Overview & Features", "installation.md": "Installation",
    "user-guide.md": "User Guide", "user-roles.md": "Users, Roles & Permissions", "recent-features.md": "Recent Features",
    "ai-agent-index.md": "Agent Documentation Index", "ai-agent-content.md": "01 · Content & Page Builder",
    "ai-agent-design.md": "02 · Design & CMS Design", "ai-agent-configuration.md": "03 · Configuration & Administration",
    "ai-agent-sdk.md": "04 · Python SDK", "ai-agent-mcp.md": "05 · Generic MCP Integration",
    "configuration.md": "Configuration & Storage", "deployment.md": "Production Deployment", "maintenance.md": "Maintenance & Recovery",
    "troubleshooting.md": "Troubleshooting", "architecture.md": "Application Architecture", "development.md": "Development",
    "http-routes.md": "HTTP Route Reference", "data-model.md": "SQLite Data Model", "testing.md": "Testing & Validation",
    "support.md": "Contributing & Support", "PRIVILEGES.md": "Directory Privileges", "dependency-security.md": "Dependency Security",
}
DOC_COLORS = {"Overview":"overview", "Getting Started":"start", "AI & Integrations":"agent", "Operations":"ops", "Developer Reference":"dev", "Security & Access":"security", "Other Guides":"other"}

def document_group(name):
    if name == "index.md": return "Overview"
    return next((group for group, files in DOC_GROUPS.items() if name in files), "Other Guides")



@lru_cache(maxsize=512)
def _document_title(path: str, mtime_ns: int, size: int) -> str:
    file = Path(path)
    text = file.read_text(encoding="utf-8")
    match = re.search(r"^#\s+(.+?)\s*$", text, flags=re.MULTILINE)
    return match.group(1) if match else file.stem.replace("-", " ").title()


@lru_cache(maxsize=512)
def _review_date(path: str, mtime_ns: int, size: int) -> str:
    # Explicit editorial metadata, not filesystem checkout/deployment timestamps.
    match = re.search(r"^<!-- docs-updated: (\\d{4}-\\d{2}-\\d{2}) -->$", Path(path).read_text(encoding="utf-8"), re.M)
    try:
        return date.fromisoformat(match.group(1)).isoformat() if match else ""
    except ValueError:
        return ""


def list_documents(root: Path) -> list[dict[str, str]]:
    """List only Markdown documents from the checked-in docs directory."""
    if not root.is_dir():
        return []
    results = []
    for file in sorted(root.rglob("*.md")):
        if not file.is_file() or file.is_symlink() or not file.resolve().is_relative_to(root.resolve()):
            continue
        relative = file.relative_to(root).as_posix()
        if any(part.startswith(".") for part in file.relative_to(root).parts):
            continue
        stat = file.stat()
        group = document_group(relative)
        results.append({"name": relative, "title": DOC_TITLES.get(relative) or _document_title(str(file.resolve()), stat.st_mtime_ns, stat.st_size),
                        "group": group, "color": DOC_COLORS[group],
                        "updated": _review_date(str(file.resolve()), stat.st_mtime_ns, stat.st_size)})
    return sorted(results, key=lambda item: (list(DOC_COLORS).index(item["group"]),
        DOC_GROUPS.get(item["group"], ()).index(item["name"]) if item["name"] in DOC_GROUPS.get(item["group"], ()) else 999,
        item["title"].casefold()))


def render_document(root: Path, name: str, allowed: set[str]) -> str:
    """Convert trusted repo Markdown to HTML; only allow navigable safe links."""
    if name not in allowed:
        raise FileNotFoundError(name)
    source = root / name
    if not source.is_file() or source.is_symlink() or not source.resolve().is_relative_to(root.resolve()):
        raise FileNotFoundError(name)
    stat = source.stat()
    return _render_document_cached(str(source.resolve()), name, stat.st_mtime_ns, stat.st_size, tuple(sorted(allowed)))


@lru_cache(maxsize=128)
def _render_document_cached(path: str, name: str, mtime_ns: int, size: int, allowed_names: tuple[str, ...]) -> str:
    allowed = set(allowed_names)
    source = Path(path)
    # Disable Markdown raw-HTML handlers rather than modifying literal code.
    content = re.sub(r"^<!-- docs-updated: \\d{4}-\\d{2}-\\d{2} -->\\s*\\n?", "", source.read_text(encoding="utf-8"), flags=re.M)
    from markdown.extensions import Extension
    class NoRawHTML(Extension):
        def extendMarkdown(self, md):
            md.preprocessors.deregister("html_block", strict=False)
            md.inlinePatterns.deregister("html", strict=False)
    # Keep the declared language attached to each fenced block. CodeHilite
    # normally discards it, so highlight the fenced blocks in a postprocessor.
    from markdown.postprocessors import Postprocessor
    from pygments import highlight
    from pygments.lexers import get_lexer_by_name, TextLexer
    from pygments.formatters import HtmlFormatter
    from pygments.util import ClassNotFound
    class HighlightCode(Postprocessor):
        def run(self, text):
            def render(match):
                language = match.group(1) or "text"
                code = html.unescape(match.group(2))
                try:
                    lexer = get_lexer_by_name(language, stripnl=False, ensurenl=False)
                except ClassNotFound:
                    lexer = TextLexer(stripnl=False, ensurenl=False)
                highlighted = highlight(code, lexer, HtmlFormatter(nowrap=True))
                # Pygments appends a final newline; retain the original ending.
                if not code.endswith("\\n") and highlighted.endswith("\\n"):
                    highlighted = highlighted[:-1]
                return ('<div class="docs-code" data-language="' + html.escape(language, quote=True)
                        + '"><pre><code>' + highlighted + '</code></pre></div>')
            return re.sub(r'<pre><code(?: class="language-([A-Za-z0-9_+.#-]+)")?>(.*?)</code></pre>', render, text, flags=re.S)
    class LocalHighlight(Extension):
        def extendMarkdown(self, md):
            md.postprocessors.register(HighlightCode(md), "docs_highlight", 5)
    output = markdown.markdown(content, extensions=["tables", "fenced_code", "toc", "sane_lists", NoRawHTML(), LocalHighlight()],
        output_format="html5")

    def replace_link(match: re.Match[str]) -> str:
        attribute, raw = match.group(1), html.unescape(match.group(2))
        parsed = urlsplit(raw)
        if parsed.scheme in ("http", "https") and parsed.netloc:
            return f'{attribute}="{html.escape(raw, quote=True)}"'
        if parsed.scheme or parsed.netloc or raw.startswith("//"):
            return f'{attribute}="#"'
        if not parsed.path:
            return f'{attribute}="{html.escape(raw, quote=True)}"'
        if attribute == "src":
            return f'{attribute}="#"'
        # Only Markdown files inside docs are rendered in the admin.
        target = (Path(name).parent / unquote(parsed.path)).as_posix()
        from posixpath import normpath
        target = normpath(target)
        if target in allowed:
            link = "/admin/documentation?file=" + quote(target, safe="")
            if parsed.fragment:
                link += "#" + quote(parsed.fragment, safe="-_")
            return f'{attribute}="{html.escape(link, quote=True)}"'
        # Links to project-root documents open the canonical GitHub source.
        if target.startswith("../") and not target.startswith("../../"):
            path = target[3:]
            link = "https://github.com/tanerim/FriPeri/blob/main/" + quote(path, safe="/")
            if parsed.fragment:
                link += "#" + quote(parsed.fragment, safe="-_")
            return f'{attribute}="{html.escape(link, quote=True)}"'
        return f'{attribute}="#"'

    return re.sub(r'(href|src)="([^"]*)"', replace_link, output)
