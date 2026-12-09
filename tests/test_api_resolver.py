from app.services import resolver
from err2text.models import MediaItem, UrlType


def test_err_article_without_vtt_is_returned_as_asr_choice(monkeypatch) -> None:
    item = MediaItem(
        index=1,
        title="Näide",
        canonical_url="https://vod.err.ee/dash/etvsaated/a962c8ad3fb94943730e19f677191892/4/v/manifest.mpd",
        vod_id="a962c8ad3fb94943730e19f677191892",
        media_type="video",
    )
    monkeypatch.setattr(resolver, "classify_url", lambda url: UrlType.ERR_ARTICLE)
    monkeypatch.setattr(resolver, "ytdlp_metadata", lambda url: {"title": "Näide"})
    monkeypatch.setattr(resolver, "err_vod_items_from_metadata", lambda metadata: ([], {}))
    monkeypatch.setattr(
        resolver,
        "resolve_err_article_sources",
        lambda url: ([item], {item.vod_id: "4"}, {}),
    )

    payload = resolver.resolve("https://www.err.ee/example")

    assert payload["media_items"][0]["transcription_mode"] == "ASR"
    assert payload["media_items"][0]["assets"] == [
        {"asset_type": "MANIFEST", "url": item.canonical_url}
    ]


def test_err_article_with_vtt_keeps_existing_vtt_mode(monkeypatch) -> None:
    item = MediaItem(
        index=1,
        title="Näide",
        canonical_url="https://vod.err.ee/dash/etvsaated/2bcf0f7cc196c36275aae42df21a216a/5/v/manifest.mpd",
        vod_id="2bcf0f7cc196c36275aae42df21a216a",
        media_type="video",
    )
    vtt_url = "https://www.err.ee/subtitles/file/446623/446623_VA.vtt"
    monkeypatch.setattr(resolver, "classify_url", lambda url: UrlType.ERR_ARTICLE)
    monkeypatch.setattr(resolver, "ytdlp_metadata", lambda url: {"title": "Näide"})
    monkeypatch.setattr(resolver, "err_vod_items_from_metadata", lambda metadata: ([], {}))
    monkeypatch.setattr(
        resolver,
        "resolve_err_article_sources",
        lambda url: ([item], {item.vod_id: "5"}, {item.vod_id: vtt_url}),
    )

    payload = resolver.resolve("https://www.err.ee/example")

    assert payload["media_items"][0]["transcription_mode"] == "VTT"
    assert {asset["asset_type"] for asset in payload["media_items"][0]["assets"]} == {
        "MANIFEST",
        "VTT",
    }
