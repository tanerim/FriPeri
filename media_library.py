"""Read-only inventory of existing uploaded images; no database or migration."""
import stat
import hashlib
from collections import Counter, defaultdict
import re
from urllib.parse import quote

IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"}
PAGE_SIZE = 48


def image_inventory(directory, query="", page=1, builder_only=False, *, file_format="", sort="newest", page_size=PAGE_SIZE, dashboard=False, duplicates_only=False):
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
            entries.append({"name": path.name, "url": "/static/uploads/" + quote(path.name, safe=""),
                            "size": info.st_size, "modified": info.st_mtime,
                            "format": "JPEG" if path.suffix.lower() in {".jpg", ".jpeg"} else path.suffix[1:].upper()})
    total_count = len(entries)
    total_bytes = sum(row["size"] for row in entries)
    formats = dict(sorted(Counter(row["format"] for row in entries).items()))
    duplicate_count = None
    if dashboard and duplicates_only:
        # Hash only equal-size candidates, on explicit request; never delete files.
        sizes = defaultdict(list)
        for row in entries:
            sizes[row["size"]].append(row)
        hashes = defaultdict(list)
        for candidates in sizes.values():
            if len(candidates) < 2:
                continue
            for row in candidates:
                try:
                    path = directory / row["name"]
                    if not stat.S_ISREG(path.lstat().st_mode):
                        continue
                    with path.open("rb") as stream:
                        hasher = hashlib.sha256()
                        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                            hasher.update(chunk)
                        digest = hasher.hexdigest()
                    hashes[digest].append(row)
                except OSError:
                    continue
        for group in hashes.values():
            if len(group) > 1:
                for row in group:
                    row["duplicate_count"] = len(group)
        duplicate_count = sum(bool(row.get("duplicate_count")) for row in entries)
    entries = [row for row in entries if query.casefold() in row["name"].casefold()
               and (not file_format or row["format"] == file_format)
               and (not duplicates_only or row.get("duplicate_count"))]
    sort_keys = {
        "newest": lambda row: (-row["modified"], row["name"]),
        "oldest": lambda row: (row["modified"], row["name"]),
        "name": lambda row: (row["name"].casefold(), row["name"]),
        "largest": lambda row: (-row["size"], row["name"]),
    }
    sort = sort if sort in sort_keys else "newest"
    entries.sort(key=sort_keys[sort])
    page_size = page_size if page_size in (24, 48, 96) else PAGE_SIZE
    count = len(entries)
    pages = max(1, (count + page_size - 1) // page_size)
    page = max(1, min(page, pages))
    result = {"images": entries[(page-1)*page_size:page*page_size], "count": count,
              "page": page, "pages": pages, "query": query}
    if dashboard:
        result.update(total_count=total_count, total_bytes=total_bytes, formats=formats,
                      file_format=file_format, sort=sort, page_size=page_size,
                      duplicates_only=duplicates_only, duplicate_count=duplicate_count)
    return result
