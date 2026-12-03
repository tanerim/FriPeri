"""Local user-file management. Never traverse external mappings or symlinks."""
from contextlib import contextmanager
import os
import stat
import secrets
from urllib.parse import urlencode

from starlette.datastructures import UploadFile
from fastapi.responses import StreamingResponse

MAX_FILE = 64 * 1024 * 1024
MAX_BATCH = 256 * 1024 * 1024
MAX_FILES = 20


def name_part(value):
    if (not value or value.startswith(".") or len(value.encode("utf-8")) > 255
            or any(c in "/\\" or ord(c) < 32 or ord(c) == 127 for c in value)):
        raise ValueError("Invalid file or folder name.")
    return value


def path_parts(value):
    return [name_part(p) for p in value.split("/")] if value else []


@contextmanager
def directory_fd(root, folder, relative=""):
    # Open every component without following links; operate relative to descriptors.
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open(root, flags)
    try:
        for part in [name_part(folder), *path_parts(relative)]:
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def entry_info(fd, name):
    info = os.stat(name_part(name), dir_fd=fd, follow_symlinks=False)
    if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
        raise ValueError("External links and special files cannot be managed here.")
    if stat.S_ISREG(info.st_mode) and info.st_nlink != 1:
        raise ValueError("Linked files cannot be managed here.")
    return info


def listing(root, folder, relative):
    with directory_fd(root, folder, relative) as fd:
        entries = []
        for name in os.listdir(fd):
            if name.startswith("."):
                continue
            try:
                info = entry_info(fd, name)
            except (ValueError, FileNotFoundError):
                continue
            is_dir = stat.S_ISDIR(info.st_mode)
            entries.append({"name": name, "directory": is_dir, "size": info.st_size,
                            "path": "/".join(filter(None, (relative, name)))})
    return sorted(entries, key=lambda e: (not e["directory"], e["name"].casefold()))


def manager_url(folder, relative="", **params):
    return "/admin/privileges?" + urlencode({"tab": "directories", "manage": folder, "path": relative, **params})


def save_uploads(fd, uploads):
    if not uploads or len(uploads) > MAX_FILES:
        raise ValueError("Select between 1 and 20 files.")
    names = [name_part(u.filename or "") for u in uploads]
    if len(set(names)) != len(names):
        raise ValueError("Duplicate filenames in selection.")
    staged = []
    published = []
    total = 0
    try:
        for name, upload in zip(names, uploads):
            try:
                os.stat(name, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                pass
            else:
                raise FileExistsError(name)
            tmp = ".friperi-upload-" + secrets.token_hex(16)
            out = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o640, dir_fd=fd)
            staged.append((tmp, name))
            size = 0
            with os.fdopen(out, "wb") as target:
                while chunk := upload.file.read(1024 * 1024):
                    size += len(chunk)
                    total += len(chunk)
                    if size > MAX_FILE or total > MAX_BATCH:
                        raise ValueError("Upload limit: 64 MiB per file, 256 MiB per batch.")
                    target.write(chunk)
        for tmp, name in staged:
            # Exclusive publication; never overwrite existing data.
            os.link(tmp, name, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
            published.append(name)
    except Exception:
        for name in published:
            os.unlink(name, dir_fd=fd)
        raise
    finally:
        for tmp, _ in staged:
            os.unlink(tmp, dir_fd=fd)


def operate(root, folder, relative, form):
    action = form.get("action")
    with directory_fd(root, folder, relative) as fd:
        if action == "upload":
            save_uploads(fd, [u for u in form.getlist("files") if isinstance(u, UploadFile) and u.filename])
        elif action == "mkdir":
            os.mkdir(name_part(str(form.get("name", ""))), mode=0o750, dir_fd=fd)
        elif action in ("rename", "delete"):
            name = name_part(str(form.get("name", "")))
            info = entry_info(fd, name)
            if stat.S_ISDIR(info.st_mode):
                # Avoid breaking external mappings or deleting whole trees.
                raise ValueError("Only regular files can be renamed or deleted in this version.")
            if action == "delete":
                if form.get("confirm") != "yes":
                    raise ValueError("Confirm deletion first.")
                os.unlink(name, dir_fd=fd)
            else:
                new = name_part(str(form.get("new_name", "")))
                if new != name:
                    os.link(name, new, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
                    os.unlink(name, dir_fd=fd)
        else:
            raise ValueError("Unknown file action.")


def download(root, folder, relative, name):
    from urllib.parse import quote
    with directory_fd(root, folder, relative) as fd:
        entry_info(fd, name)
        handle = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        info = os.fstat(handle)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            os.close(handle)
            raise ValueError("Not a regular file.")
    def chunks():
        with os.fdopen(handle, "rb") as source:
            while chunk := source.read(1024 * 1024):
                yield chunk
    return StreamingResponse(chunks(), media_type="application/octet-stream",
                             headers={"Content-Disposition": "attachment; filename*=UTF-8''" + quote(name, safe=""),
                                      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})
