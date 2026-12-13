(() => {
  'use strict';

  const decoder = new TextDecoder();

  function readVarint(state) {
    let result = 0n;
    let shift = 0n;
    while (state.offset < state.bytes.length) {
      const byte = state.bytes[state.offset++];
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 70n) throw new Error('Invalid protobuf varint');
    }
    throw new Error('Unexpected end of protobuf while reading varint');
  }

  function readFields(input, callback) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const state = { bytes, offset: 0 };
    while (state.offset < bytes.length) {
      const key = readVarint(state);
      const field = Number(key >> 3n);
      const wire = Number(key & 7n);
      if (!field) throw new Error('Invalid protobuf field number');
      let value;
      if (wire === 0) {
        value = readVarint(state);
      } else if (wire === 1) {
        if (state.offset + 8 > bytes.length) throw new Error('Truncated protobuf fixed64');
        value = new DataView(bytes.buffer, bytes.byteOffset + state.offset, 8).getFloat64(0, true);
        state.offset += 8;
      } else if (wire === 2) {
        const size = Number(readVarint(state));
        if (!Number.isSafeInteger(size) || size < 0 || state.offset + size > bytes.length) {
          throw new Error('Truncated protobuf message');
        }
        value = bytes.subarray(state.offset, state.offset + size);
        state.offset += size;
      } else if (wire === 5) {
        if (state.offset + 4 > bytes.length) throw new Error('Truncated protobuf fixed32');
        value = new DataView(bytes.buffer, bytes.byteOffset + state.offset, 4).getFloat32(0, true);
        state.offset += 4;
      } else {
        throw new Error(`Unsupported protobuf wire type ${wire}`);
      }
      callback(field, wire, value);
    }
  }

  const asNumber = (value) => value === undefined || value === null ? null : Number(value);
  const asString = (value) => value instanceof Uint8Array ? decoder.decode(value) : '';

  function parseHeader(bytes) {
    const header = {};
    readFields(bytes, (field, wire, value) => {
      if (field === 3 && wire === 0) header.timestamp = asNumber(value);
    });
    return header;
  }

  function parseTrip(bytes) {
    const trip = {};
    readFields(bytes, (field, wire, value) => {
      if (wire === 2 && field === 1) trip.trip_id = asString(value);
      else if (wire === 2 && field === 2) trip.start_time = asString(value);
      else if (wire === 2 && field === 3) trip.start_date = asString(value);
      else if (wire === 2 && field === 5) trip.route_id = asString(value);
      else if (wire === 0 && field === 6) trip.direction_id = asNumber(value);
    });
    return trip;
  }

  function parsePosition(bytes) {
    const position = {};
    readFields(bytes, (field, wire, value) => {
      if (wire !== 5) return;
      if (field === 1) position.lat = value;
      else if (field === 2) position.lon = value;
      else if (field === 3) position.bearing = value;
      // Sofia Traffic currently publishes km/h in this field, despite the
      // GTFS-Realtime specification defining it as metres per second.
      else if (field === 5) position.speed = value;
    });
    return position;
  }

  function parseVehicleDescriptor(bytes) {
    const vehicle = {};
    readFields(bytes, (field, wire, value) => {
      if (wire !== 2) return;
      if (field === 1) vehicle.id = asString(value);
      else if (field === 2) vehicle.label = asString(value);
      else if (field === 3) vehicle.license_plate = asString(value);
    });
    return vehicle;
  }

  function parseVehiclePosition(bytes, entityId, feedTimestamp) {
    const result = { entityId, timestamp: feedTimestamp };
    readFields(bytes, (field, wire, value) => {
      if (wire === 2 && field === 1) result.trip = parseTrip(value);
      else if (wire === 2 && field === 2) result.position = parsePosition(value);
      else if (wire === 0 && field === 3) result.current_stop_sequence = asNumber(value);
      else if (wire === 0 && field === 4) result.current_status = asNumber(value);
      else if (wire === 0 && field === 5) result.timestamp = asNumber(value);
      else if (wire === 2 && field === 7) result.stop_id = asString(value);
      else if (wire === 2 && field === 8) result.vehicle = parseVehicleDescriptor(value);
    });
    return result;
  }

  function inventoryNumberCandidates(...values) {
    const candidates = [];
    const seen = new Set();
    const add = (value) => {
      const cleaned = String(value ?? '').trim();
      if (!cleaned || seen.has(cleaned)) return;
      seen.add(cleaned);
      candidates.push(cleaned);
    };

    for (const candidate of values) {
      const text = String(candidate ?? '').trim();
      if (!text) continue;
      const numbers = text.match(/\d{3,9}/g) || [];
      if (!numbers.length) continue;

      // A paired tram label is meaningful as a composition; keep both numbers.
      if (numbers.length > 1 && /[+/]/.test(text)) {
        add(`${numbers[0]}/${numbers[1]}`);
        numbers.slice(0, 2).forEach(add);
        continue;
      }

      const token = numbers[0];
      add(token);
      // Some identifiers are longer than a fleet number. Also try their
      // trailing 5/4 digits; model matching in app.js validates the candidate.
      if (token.length > 6) {
        add(token.slice(-5));
        add(token.slice(-4));
      }
    }
    return candidates;
  }

  function inventoryNumberFrom(...values) {
    return inventoryNumberCandidates(...values)[0] || '';
  }

  function parseVehicleEntity(bytes, feedTimestamp) {
    let id = '';
    let vehicleBytes = null;
    let deleted = false;
    readFields(bytes, (field, wire, value) => {
      if (field === 1 && wire === 2) id = asString(value);
      else if (field === 2 && wire === 0) deleted = value !== 0n;
      else if (field === 4 && wire === 2) vehicleBytes = value;
    });
    if (!vehicleBytes || deleted) return null;
    const record = parseVehiclePosition(vehicleBytes, id, feedTimestamp);
    const pos = record.position;
    if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) return null;
    if (Math.abs(pos.lat) > 90 || Math.abs(pos.lon) > 180) return null;

    const vehicle = record.vehicle || {};
    // GTFS vehicle.id is an internal tracking ID; label is the passenger-facing
    // identifier. Keep the former as the stable key and derive the fleet number
    // from either field so model/depot lookups also work with labels like "A1234".
    const vehicleId = String(vehicle.id || vehicle.label || id || '').trim();
    if (!vehicleId) return null;
    const inventoryLabel = String(vehicle.label || '').trim();
    const inventoryCandidates = inventoryNumberCandidates(inventoryLabel, vehicle.id, vehicleId);
    const inventory = inventoryCandidates[0] || '';
    const timestamp = Number(record.timestamp);
    const raw = {
      id: vehicleId,
      cgm_id: vehicle.id || vehicleId,
      vehicle_id: vehicle.id || vehicleId,
      vehicle_label: inventoryLabel,
      license_plate: vehicle.license_plate || '',
      inv_number: inventory || inventoryLabel || vehicleId,
      inventory_number: inventory || inventoryLabel || vehicleId,
      full_inv_number: inventory || inventoryLabel || vehicleId,
      inventory_candidates: inventoryCandidates,
      route_id: record.trip?.route_id || '',
      gtfs_route_id: record.trip?.route_id || '',
      trip_id: record.trip?.trip_id || '',
      direction_id: record.trip?.direction_id,
      current_stop_sequence: record.current_stop_sequence,
      current_status: record.current_status,
      stop_id: record.stop_id || '',
      coords: { lat: pos.lat, lon: pos.lon },
      timestamp: Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null,
      // CGM's observed feed values are already km/h, though GTFS-RT defines
      // this field as m/s. Do not multiply by 3.6 for this specific source.
      speed: Number.isFinite(pos.speed) && pos.speed >= 0 ? pos.speed : null,
      speed_unit: 'km/h',
      bearing: Number.isFinite(pos.bearing) ? pos.bearing : null
    };
    return raw;
  }

  function parseStopTimeEvent(bytes) {
    const event = {};
    readFields(bytes, (field, wire, value) => {
      if (field === 1 && wire === 0) event.delay = asNumber(value);
      else if (field === 2 && wire === 0) event.time = asNumber(value);
      else if (field === 3 && wire === 0) event.uncertainty = asNumber(value);
    });
    return event;
  }

  function parseStopTimeUpdate(bytes) {
    const update = {};
    readFields(bytes, (field, wire, value) => {
      if (field === 1 && wire === 0) update.stop_sequence = asNumber(value);
      else if (field === 2 && wire === 2) update.arrival = parseStopTimeEvent(value);
      else if (field === 3 && wire === 2) update.departure = parseStopTimeEvent(value);
      else if (field === 4 && wire === 2) update.stop_id = asString(value);
      else if (field === 5 && wire === 0) update.schedule_relationship = asNumber(value);
    });
    return update;
  }

  function parseTripUpdate(bytes) {
    const tripUpdate = { stop_time_updates: [] };
    readFields(bytes, (field, wire, value) => {
      if (field === 1 && wire === 2) tripUpdate.trip = parseTrip(value);
      else if (field === 2 && wire === 2) tripUpdate.stop_time_updates.push(parseStopTimeUpdate(value));
      else if (field === 3 && wire === 2) tripUpdate.vehicle = parseVehicleDescriptor(value);
      else if (field === 4 && wire === 0) tripUpdate.timestamp = asNumber(value);
      else if (field === 5 && wire === 0) tripUpdate.delay = asNumber(value);
    });
    return tripUpdate;
  }

  function parseTripUpdateEntity(bytes) {
    let tripUpdateBytes = null;
    let deleted = false;
    readFields(bytes, (field, wire, value) => {
      if (field === 2 && wire === 0) deleted = value !== 0n;
      else if (field === 3 && wire === 2) tripUpdateBytes = value;
    });
    if (!tripUpdateBytes || deleted) return null;
    const tripUpdate = parseTripUpdate(tripUpdateBytes);
    return tripUpdate.trip?.trip_id ? tripUpdate : null;
  }

  function decodeMessage(input, entityField, parseEntityValue) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    let feedTimestamp = null;
    const entities = [];
    readFields(bytes, (field, wire, value) => {
      if (field === 1 && wire === 2) feedTimestamp = parseHeader(value).timestamp ?? feedTimestamp;
      else if (field === 2 && wire === 2) entities.push(value);
    });
    return {
      timestamp: feedTimestamp,
      [entityField]: entities.map((entity) => parseEntityValue(entity, feedTimestamp)).filter(Boolean)
    };
  }

  function decodeFeed(input) {
    return decodeMessage(input, 'vehicles', parseVehicleEntity);
  }

  function decodeTripUpdates(input) {
    return decodeMessage(input, 'updates', (entity) => parseTripUpdateEntity(entity));
  }

  function decode(input) {
    return decodeFeed(input).vehicles;
  }

  window.GTSOFIA_GTFS_RT = { decode, decodeFeed, decodeTripUpdates };
})();
