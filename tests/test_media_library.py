from media_library import image_inventory, PAGE_SIZE


def test_inventory_filters_and_searches(tmp_path):
    (tmp_path / "home-1.png").write_bytes(b"image")
    (tmp_path / "post-2.jpg").write_bytes(b"image")
    (tmp_path / "movie.mp4").write_bytes(b"video")
    (tmp_path / ".hidden.png").write_bytes(b"image")
    (tmp_path / "link.png").symlink_to(tmp_path / "home-1.png")
    (tmp_path / "folder.png").mkdir()
    result = image_inventory(tmp_path)
    assert result["count"] == 2
    assert {i["name"] for i in result["images"]} == {"home-1.png", "post-2.jpg"}
    assert image_inventory(tmp_path, "HOME")["images"][0]["url"] == "/static/uploads/home-1.png"


def test_inventory_pagination(tmp_path):
    for i in range(PAGE_SIZE + 1):
        (tmp_path / f"{i}.webp").touch()
    assert len(image_inventory(tmp_path)["images"]) == PAGE_SIZE
    result = image_inventory(tmp_path, page=999)
    assert result["page"] == 2
    assert len(result["images"]) == 1


def test_inventory_url_encoding(tmp_path):
    (tmp_path / "a # b.png").touch()
    assert image_inventory(tmp_path)["images"][0]["url"] == "/static/uploads/a%20%23%20b.png"


def test_picker_excludes_urls_incompatible_with_builder(tmp_path):
    (tmp_path / "home-logo.png").touch()
    (tmp_path / "legacy image.png").touch()
    assert image_inventory(tmp_path)["count"] == 2
    result = image_inventory(tmp_path, builder_only=True)
    assert result["count"] == 1
    assert result["images"][0]["url"] == "/static/uploads/home-logo.png"


def test_metadata_search_and_immutable_filename(tmp_path):
    import sqlite3
    from media_library import install_media_schema, save_media_metadata, load_media_metadata
    filename = "home-ghost-icon-123.jpg"
    (tmp_path / filename).write_bytes(b"image")
    with sqlite3.connect(":memory:") as conn:
        install_media_schema(conn)
        save_media_metadata(conn, tmp_path, filename, {"title": "GhostTouch App Icon",
                            "tags": "android, game", "description": "Friendly ghost", "alt_text": "White character"})
        metadata = load_media_metadata(conn)
        for query in ("ghosttouch", "ANDROID game", "friendly", "white character", "123"):
            row = image_inventory(tmp_path, query, metadata=metadata)["images"][0]
            assert row["name"] == filename
            assert row["url"] == "/static/uploads/" + filename
            assert row["title"] == "GhostTouch App Icon"
        assert image_inventory(tmp_path, "unknown", metadata=metadata)["count"] == 0
        assert image_inventory(tmp_path, "ghosttouch", metadata=metadata, offset=0)["items"][0]["name"] == filename
        assert (tmp_path / filename).read_bytes() == b"image"


def test_metadata_rejects_invalid_paths(tmp_path):
    import sqlite3
    import pytest
    from media_library import install_media_schema, save_media_metadata
    with sqlite3.connect(":memory:") as conn:
        install_media_schema(conn)
        for name in ("../escape.jpg", "missing.png", ".hidden.png"):
            with pytest.raises(ValueError):
                save_media_metadata(conn, tmp_path, name, {"title": "Invalid"})
