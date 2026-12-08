from app.services.chunking import windows


def test_windows_overlap_and_core_ranges():
    w = windows(300, 120, 15)
    assert [(x.start, x.end) for x in w] == [(0, 120), (105, 225), (210, 300)]
    # core ranges tile the timeline with no gaps or overlaps
    assert w[0].keep_from == 0 and w[-1].keep_to == float("inf")
    for a, b in zip(w, w[1:]):
        assert a.keep_to == b.keep_from
    assert w[0].keep_to == 112.5


def test_short_and_empty():
    assert [(x.start, x.end) for x in windows(50, 120, 15)] == [(0, 50)]
    assert windows(0, 120, 15) == []
