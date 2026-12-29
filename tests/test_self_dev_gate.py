from stark.server import stark_brain


def test_self_coding_is_off_unless_opted_in(monkeypatch):
    monkeypatch.delenv("STARK_SELF_DEV", raising=False)
    said = stark_brain._run_tool_raw(
        "t", "self_dev", {"action": "start", "request": "x"}
    )
    assert "switched off" in said
