from __future__ import annotations

from app.api.routes import _playback_url


def test_existing_vod_hls_url_is_unchanged() -> None:
    url = "https://vod.err.ee/hls/vod/05fccf56f5b64211555e00227f693d8c/2/v/nosub/master.m3u8"
    assert _playback_url(url) == url


def test_existing_etvsaated_hls_url_is_unchanged() -> None:
    url = "https://vod.err.ee/hls/etvsaated/19658bf970e5e4f7937d61788b42509d/5/v/master.m3u8"
    assert _playback_url(url) == url


def test_known_etvsaated_dash_manifest_maps_to_hls_sibling() -> None:
    assert _playback_url(
        "https://vod.err.ee/dash/etvsaated/19658bf970e5e4f7937d61788b42509d/5/v/manifest.mpd"
    ) == "https://vod.err.ee/hls/etvsaated/19658bf970e5e4f7937d61788b42509d/5/v/master.m3u8"


def test_unknown_dash_url_is_unchanged() -> None:
    url = "https://example.invalid/dash/etvsaated/id/5/v/manifest.mpd"
    assert _playback_url(url) == url
