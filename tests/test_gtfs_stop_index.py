import importlib.util
import io
import sys
import zipfile
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "update-gtfs-stop-index.py"
spec = importlib.util.spec_from_file_location("update_gtfs_stop_index", SCRIPT)
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)


def make_csv(rows: int = 1001) -> bytes:
    output = io.StringIO()
    output.write("stop_id,stop_code,stop_name,stop_lat,stop_lon\n")
    for index in range(rows):
        output.write(f"A{1000 + index},{1000 + index},Спирка {index},42.7,23.3\n")
    output.write("TB1708,1708,Обща спирка,42.71,23.31\n")
    return output.getvalue().encode("utf-8")


def test_parse_stops_maps_internal_ids_to_public_codes():
    result = module.parse_stops(make_csv())
    assert result["count"] == 1002
    assert result["byStopId"]["A1708"]["code"] == "1708"
    assert result["byStopId"]["TB1708"]["code"] == "1708"
    assert result["byStopId"]["A1708"]["name"] == "Спирка 708"


def test_parse_stops_accepts_zip_payload():
    archive_buffer = io.BytesIO()
    with zipfile.ZipFile(archive_buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("nested/stops.txt", make_csv())
    result = module.parse_stops(archive_buffer.getvalue())
    assert result["byStopId"]["TB1708"]["code"] == "1708"


def test_parse_stops_rejects_partial_feed():
    try:
        module.parse_stops(b"stop_id,stop_code,stop_name\nA1,1,One\n")
    except RuntimeError as error:
        assert "изглежда непълен" in str(error)
    else:
        raise AssertionError("Expected the partial GTFS stops file to be rejected")


def test_source_url_downloads_full_official_static_archive():
    assert module.SOURCE_URL == "https://gtfs.sofiatraffic.bg/api/v1/static"
