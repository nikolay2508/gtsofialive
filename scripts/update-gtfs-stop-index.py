#!/usr/bin/env python3
"""Build a lookup from Sofia GTFS stop_id values to public stop codes/names.

The official real-time feeds use internal GTFS stop_id values (for example,
separate IDs for bus and trolley stops sharing one public stop_code). The map
uses public stop codes, so this file bridges those identifiers.
"""

import argparse
import csv
import io
import json
import sys
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SOURCE_URL = "https://gtfs.sofiatraffic.bg/api/v1/static?file=stops.txt"
USER_AGENT = "GTSOFIA-Live-GTFS-Stop-Index/1.0"
ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = ROOT / "data" / "gtfs-stop-index.json"


def fetch_stops_payload(url: str = SOURCE_URL) -> bytes:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/csv, application/zip, application/octet-stream, */*",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=90) as response:
            if response.status != 200:
                raise RuntimeError(f"Официалният GTFS източник върна HTTP {response.status}.")
            payload = response.read()
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise RuntimeError(f"Неуспешно изтегляне на официалния stops.txt: {exc}") from exc

    if not payload:
        raise RuntimeError("Официалният stops.txt е празен; съществуващият индекс няма да бъде променен.")
    return payload


def extract_csv_payload(payload: bytes) -> bytes:
    if payload[:4] == b"PK\x03\x04":
        try:
            with zipfile.ZipFile(io.BytesIO(payload)) as archive:
                candidates = [name for name in archive.namelist() if name.replace("\\", "/").split("/")[-1] == "stops.txt"]
                if not candidates:
                    raise RuntimeError("ZIP архивът от официалния API не съдържа stops.txt.")
                return archive.read(candidates[0])
        except zipfile.BadZipFile as exc:
            raise RuntimeError("Официалният API върна невалиден ZIP архив.") from exc
    return payload


def parse_stops(payload: bytes) -> dict[str, Any]:
    csv_payload = extract_csv_payload(payload)
    try:
        text = csv_payload.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise RuntimeError("stops.txt не е валиден UTF-8 текст.") from exc

    reader = csv.DictReader(io.StringIO(text, newline=""))
    required = {"stop_id", "stop_name"}
    headers = set(reader.fieldnames or [])
    if not required.issubset(headers):
        raise RuntimeError(f"stops.txt няма задължителните колони: {', '.join(sorted(required - headers))}.")

    by_stop_id: dict[str, dict[str, Any]] = {}
    with_public_code = 0
    for row in reader:
        stop_id = str(row.get("stop_id") or "").strip()
        if not stop_id:
            continue
        code = str(row.get("stop_code") or "").strip()
        name = str(row.get("stop_name") or "Спирка").strip() or "Спирка"
        item: dict[str, Any] = {"code": code, "name": name}
        for source_key, output_key in (("stop_lat", "lat"), ("stop_lon", "lon")):
            raw_value = str(row.get(source_key) or "").strip()
            if raw_value:
                try:
                    item[output_key] = float(raw_value)
                except ValueError:
                    pass
        by_stop_id[stop_id] = item
        if code:
            with_public_code += 1

    if len(by_stop_id) < 1000 or with_public_code < 1000:
        raise RuntimeError(
            "Полученият stops.txt изглежда непълен "
            f"({len(by_stop_id)} stop_id, {with_public_code} с публичен код); старият индекс се запазва."
        )

    return {
        "updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "source": SOURCE_URL,
        "count": len(by_stop_id),
        "byStopId": dict(sorted(by_stop_id.items())),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--input", type=Path, help="Use a local stops.txt or ZIP instead of downloading.")
    args = parser.parse_args()

    payload = args.input.read_bytes() if args.input else fetch_stops_payload()
    index = parse_stops(payload)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix(args.output.suffix + ".tmp")
    temporary.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(args.output)
    print(f"Записан {args.output}: {index['count']} GTFS stop_id, от които "
          f"{sum(1 for item in index['byStopId'].values() if item.get('code'))} с публичен stop_code.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"Грешка при обновяване на GTFS stop index: {error}", file=sys.stderr)
        raise SystemExit(1)
