"""Read-only inventory of existing uploaded images; no database or migration."""
import stat
import re
from urllib.parse import quote

IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"}
PAGE_SIZE = 48


def image_inventory(directory, query="", page=1, builder_only=False):
    entries = []
    if directory.is_dir():
        for path in directory.iterdir():
            if path.name.startswith(".") or path.suffix.lower() not in IMAGE_SUFFIXES:
                continue
            try:
                info = path.lstat()
            except FileNotFoundError:
                continue
            if not stat.S_ISREG(info.st_mode):
                continue
            if builder_only and not re.fullmatch(r"[\w.-]+", path.name, flags=re.ASCII):
                continue
            if query.casefold() not in path.name.casefold():
                continue
            entries.append({"name": path.name, "url": "/static/uploads/" + quote(path.name, safe=""),
                            "size": info.st_size, "modified": info.st_mtime})
    entries.sort(key=lambda row: (-row["modified"], row["name"]))
    count = len(entries)
    pages = max(1, (count + PAGE_SIZE - 1) // PAGE_SIZE)
    page = max(1, min(page, pages))
    return {"images": entries[(page-1)*PAGE_SIZE:page*PAGE_SIZE], "count": count,
            "page": page, "pages": pages, "query": query}
