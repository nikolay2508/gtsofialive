/* Official Sofia Traffic GTFS-Realtime decoder.
 * Important source-specific exception: Sofia's producer currently encodes
 * Position.speed values in km/h, although GTFS-Realtime specifies m/s.
 * Keep the published value unchanged; converting it by 3.6 overstates speed.
 */
(() => {
  'use strict';

  const textDecoder = new TextDecoder();
  const SOFIA_FEED_SPEED_UNIT = 'km/h';
  // The archived Sofia feed contains a tiny number of gross outliers above
  // 100 km/h (including readings up to 174 km/h). Suppress these values.
  const MAX_PLAUSIBLE_SPEED_KMH = 100;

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
  const asString = (value) => value instanceof Uint8Array ? textDecoder.decode(value) : '';
  const finite = (value) => value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value));
  const normalizeSofiaFeedSpeed = (value) => {
    if (!finite(value)) return null;
    const speed = Number(value);
    return speed >= 0 && speed <= MAX_PLAUSIBLE_SPEED_KMH ? speed : null;
  };

  function parseHeader(bytes) {
    const header = {};
    readFields(bytes, (field, wire, value) => {
      if (field === 3 && wire === 0) header.timestamp = asNumber(value);
      else if (field === 1 && wire === 2) header.gtfs_realtime_version = asString(value);
      else if (field === 2 && wire === 0) header.incrementality = asNumber(value);
    });
    return header;
  }

  function parseTrip(bytes) {
    const trip = {};
    readFields(bytes, (field, wire, value) => {
      if (wire === 2 && field === 1) trip.trip_id = asString(value);
      else if (wire === 2 && field === 2) trip.start_time = asString(value);
      else if (wire === 2 && field === 3) trip.start_date = asString(value);
      else if (wire === 0 && field === 4) trip.schedule_relationship = asNumber(value);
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
      else if (field === 5) position.speed_source_value = value;
    });

    // The Sofia feed's field 5 is empirically published in km/h, despite the
    // GTFS-RT schema specifying m/s. Do not apply the generic GTFS conversion.
    position.speed_kmh = normalizeSofiaFeedSpeed(position.speed_source_value);
    position.speed_is_outlier = finite(position.speed_source_value) && position.speed_kmh === null;
    position.speed_unit = SOFIA_FEED_SPEED_UNIT;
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

  function extractInventoryCandidates(...values) {
    const result = [];
    for (const value of values) {
      const text = String(value ?? '');
      const matches = text.match(/\d{3,6}/g) || [];
      for (const match of matches) {
        if (!result.includes(match)) result.push(match);
      }
    }
    return result;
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

  function normaliseVehicleRecord(record) {
    const position = record.position;
    if (!position || !finite(position.lat) || !finite(position.lon)) return null;
    if (Math.abs(Number(position.lat)) > 90 || Math.abs(Number(position.lon)) > 180) return null;

    const descriptor = record.vehicle || {};
    const id = String(descriptor.id || descriptor.label || record.entityId || '').trim();
    if (!id) return null;
    const label = String(descriptor.label || '').trim();
    const inventoryCandidates = extractInventoryCandidates(label, descriptor.id, record.entityId);
    const inventory = inventoryCandidates[0] || '';
    const timestamp = Number(record.timestamp);
    const speed = finite(position.speed_kmh) ? Number(position.speed_kmh) : null;

    return {
      id,
      cgm_id: descriptor.id || id,
      vehicle_id: descriptor.id || id,
      inv_number: inventory,
      inventory_number: inventory,
      full_inv_number: inventory,
      inventory_candidates: inventoryCandidates,
      vehicle_label: label,
      license_plate: descriptor.license_plate || '',
      route_id: record.trip?.route_id || '',
      gtfs_route_id: record.trip?.route_id || '',
      trip_id: record.trip?.trip_id || '',
      direction_id: record.trip?.direction_id,
      coords: { lat: Number(position.lat), lon: Number(position.lon) },
      timestamp: Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null,
      speed,
      speed_kmh: speed,
      speed_source_value: finite(position.speed_source_value) ? Number(position.speed_source_value) : null,
      speed_is_outlier: Boolean(position.speed_is_outlier),
      speed_unit: SOFIA_FEED_SPEED_UNIT,
      bearing: finite(position.bearing) ? Number(position.bearing) : null,
      current_stop_sequence: record.current_stop_sequence ?? null,
      current_status: record.current_status ?? 2,
      stop_id: record.stop_id || '',
      // INCOMING_AT / IN_TRANSIT_TO mean the referenced stop is the one ahead.
      // STOPPED_AT is handled using the following trip-update stop instead.
      next_stop: record.current_status === 1 ? '' : (record.stop_id || '')
    };
  }

  function parseStopTimeEvent(bytes) {
    const event = {};
    readFields(bytes, (field, wire, value) => {
      if (wire === 0 && field === 1) event.delay = asNumber(value);
      else if (wire === 0 && field === 2) event.time = asNumber(value);
      else if (wire === 0 && field === 3) event.uncertainty = asNumber(value);
    });
    return event;
  }

  function parseStopTimeUpdate(bytes) {
    const update = {};
    readFields(bytes, (field, wire, value) => {
      if (wire === 0 && field === 1) update.stop_sequence = asNumber(value);
      else if (wire === 2 && field === 2) update.arrival = parseStopTimeEvent(value);
      else if (wire === 2 && field === 3) update.departure = parseStopTimeEvent(value);
      else if (wire === 2 && field === 4) update.stop_id = asString(value);
      else if (wire === 0 && field === 5) update.schedule_relationship = asNumber(value);
    });
    return update;
  }

  function parseTripUpdate(bytes) {
    const update = { trip: {}, stop_time_updates: [] };
    readFields(bytes, (field, wire, value) => {
      if (wire === 2 && field === 1) update.trip = parseTrip(value);
      else if (wire === 2 && field === 2) update.stop_time_updates.push(parseStopTimeUpdate(value));
      else if (wire === 0 && field === 4) update.timestamp = asNumber(value);
      else if (wire === 0 && field === 5) update.delay = asNumber(value);
    });
    update.stop_time_updates.sort((a, b) => {
      const left = Number.isFinite(a.stop_sequence) ? a.stop_sequence : Number.MAX_SAFE_INTEGER;
      const right = Number.isFinite(b.stop_sequence) ? b.stop_sequence : Number.MAX_SAFE_INTEGER;
      return left - right;
    });
    return update;
  }

  function parseEntity(bytes, feedTimestamp) {
    let id = '';
    let vehicleBytes = null;
    let tripUpdateBytes = null;
    let deleted = false;
    readFields(bytes, (field, wire, value) => {
      if (field === 1 && wire === 2) id = asString(value);
      else if (field === 2 && wire === 0) deleted = value !== 0n;
      else if (field === 3 && wire === 2) tripUpdateBytes = value;
      else if (field === 4 && wire === 2) vehicleBytes = value;
    });
    if (deleted) return null;
    if (vehicleBytes) {
      const record = parseVehiclePosition(vehicleBytes, id, feedTimestamp);
      return { kind: 'vehicle', record: normaliseVehicleRecord(record) };
    }
    if (tripUpdateBytes) return { kind: 'trip_update', record: parseTripUpdate(tripUpdateBytes) };
    return null;
  }

  function decodeFeed(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    let header = {};
    const entities = [];
    readFields(bytes, (field, wire, value) => {
      if (field === 1 && wire === 2) header = parseHeader(value);
      else if (field === 2 && wire === 2) entities.push(value);
    });
    const parsed = entities.map((entity) => parseEntity(entity, header.timestamp)).filter(Boolean);
    return {
      timestamp: header.timestamp ?? null,
      header,
      vehicles: parsed.filter((item) => item.kind === 'vehicle').map((item) => item.record).filter(Boolean),
      updates: parsed.filter((item) => item.kind === 'trip_update').map((item) => item.record)
    };
  }

  function decode(input) {
    return decodeFeed(input).vehicles;
  }

  function decodeTripUpdates(input) {
    const feed = decodeFeed(input);
    return { timestamp: feed.timestamp, updates: feed.updates };
  }

  function getNextStopId(vehicle, tripUpdate) {
    if (!vehicle) return '';
    const currentStopId = String(vehicle.stop_id || '').trim();
    const status = vehicle.current_status === null || vehicle.current_status === undefined
      ? 2 : Number(vehicle.current_status);
    const currentSequence = finite(vehicle.current_stop_sequence)
      ? Number(vehicle.current_stop_sequence) : null;
    const stops = Array.isArray(tripUpdate?.stop_time_updates)
      ? tripUpdate.stop_time_updates.filter((item) => item && item.stop_id)
      : [];

    // GTFS-RT status 0 = INCOMING_AT, 2 = IN_TRANSIT_TO. stop_id identifies
    // the stop the vehicle is approaching / travelling towards in both cases.
    if ((status === 0 || status === 2) && currentStopId) return currentStopId;

    if (status === 1) {
      if (currentSequence !== null) {
        const nextBySequence = stops.find((item) => Number.isFinite(item.stop_sequence) &&
          Number(item.stop_sequence) > currentSequence);
        if (nextBySequence) return String(nextBySequence.stop_id);
      }
      if (currentStopId) {
        const currentIndex = stops.findIndex((item) => String(item.stop_id) === currentStopId);
        if (currentIndex >= 0 && stops[currentIndex + 1]) return String(stops[currentIndex + 1].stop_id);
      }
      if (stops.length) return String(stops[0].stop_id);
    }

    // Tolerate producers that omit current_status or current stop sequence.
    if (currentStopId) return currentStopId;
    if (currentSequence !== null) {
      const next = stops.find((item) => Number.isFinite(item.stop_sequence) &&
        Number(item.stop_sequence) >= currentSequence);
      if (next) return String(next.stop_id);
    }
    return stops[0] ? String(stops[0].stop_id) : '';
  }

  window.GTSOFIA_GTFS_RT = {
    decode,
    decodeFeed,
    decodeTripUpdates,
    getNextStopId,
    extractInventoryCandidates,
    normalizeSofiaFeedSpeed
  };
})();
