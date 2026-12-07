"""Uploaded image inventory and separately stored descriptive metadata."""
import stat
import hashlib
from collections import Counter, defaultdict
import re
from urllib.parse import quote, unquote
from datetime import datetime, timezone
from pathlib import Path

IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"}
PAGE_SIZE = 48


METADATA_LIMITS = {"title": 160, "description": 2000, "tags": 500, "alt_text": 300}


def install_media_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS media_metadata (
        filename TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '',
        alt_text TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
    )""")


def load_media_metadata(conn):
    return {row[0]: dict(zip(METADATA_LIMITS, row[1:]))
            for row in conn.execute("SELECT filename,title,description,tags,alt_text FROM media_metadata")}


def clean_metadata(values):
    return {key: str(values.get(key, "") or "").strip()[:limit]
            for key, limit in METADATA_LIMITS.items()}


def save_media_metadata(conn, directory, filename, values):
    if not filename or filename != Path(filename).name or filename.startswith(".") or Path(filename).suffix.lower() not in IMAGE_SUFFIXES:
        raise ValueError("Invalid media filename")
    try:
        if not stat.S_ISREG((directory / filename).lstat().st_mode):
            raise ValueError("Invalid media file")
    except OSError as exc:
        raise ValueError("Media file not found") from exc
    data = clean_metadata(values)
    conn.execute("""INSERT INTO media_metadata(filename,title,description,tags,alt_text,updated_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(filename) DO UPDATE SET title=excluded.title,
        description=excluded.description,tags=excluded.tags,alt_text=excluded.alt_text,
        updated_at=excluded.updated_at""",
        (filename, *data.values(), datetime.now(timezone.utc).isoformat()))
    return data


def metadata_matches(row, query):
    haystack = " ".join(str(row.get(key, "")) for key in ("name", *METADATA_LIMITS)).casefold()
    return all(term in haystack for term in query.casefold().split())


def image_inventory(directory, query="", page=1, builder_only=False, *, file_format="", sort="newest", page_size=PAGE_SIZE, dashboard=False, duplicates_only=False, metadata=None, offset=None):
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
    if metadata is not None:
        for row in entries:
            row.update(clean_metadata(metadata.get(row["name"], {})))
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
    entries = [row for row in entries if metadata_matches(row, query)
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
    if offset is not None:
        return {"items": entries[offset:offset+100], "next_offset": offset+100 if len(entries)>offset+100 else None}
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
