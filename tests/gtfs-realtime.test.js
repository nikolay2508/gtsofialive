const assert = require('node:assert/strict');

global.window = {};
require('../src/gtfs-realtime.js');
require('../src/models.js');

const varint = (value) => {
  let number = BigInt(value);
  const bytes = [];
  while (number > 0x7fn) {
    bytes.push(Number((number & 0x7fn) | 0x80n));
    number >>= 7n;
  }
  bytes.push(Number(number));
  return Buffer.from(bytes);
};

const tag = (field, wire) => varint((field << 3) | wire);
const fieldVarint = (field, value) => Buffer.concat([tag(field, 0), varint(value)]);
const fieldBytes = (field, value) => {
  const bytes = Buffer.from(value);
  return Buffer.concat([tag(field, 2), varint(bytes.length), bytes]);
};
const fieldString = (field, value) => fieldBytes(field, Buffer.from(value, 'utf8'));
const fieldFloat = (field, value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeFloatLE(value, 0);
  return Buffer.concat([tag(field, 5), bytes]);
};

const feedTimestamp = 1_797_000_000;
const vehicleTimestamp = feedTimestamp - 5;
const header = Buffer.concat([
  fieldString(1, '2.0'),
  fieldVarint(3, feedTimestamp)
]);
const trip = Buffer.concat([
  fieldString(1, 'trip-123'),
  fieldString(2, '08:15:00'),
  fieldString(3, '20261213'),
  fieldString(5, 'A217'),
  fieldVarint(6, 1)
]);
const position = Buffer.concat([
  fieldFloat(1, 42.6977),
  fieldFloat(2, 23.3219),
  fieldFloat(3, 180),
  fieldFloat(5, 19)
]);
const descriptor = Buffer.concat([
  fieldString(1, 'A2601'),
  fieldString(2, 'Автобус № 2601'),
  fieldString(3, 'CA1234AB')
]);
const vehiclePosition = Buffer.concat([
  fieldBytes(1, trip),
  fieldBytes(2, position),
  fieldVarint(3, 15),
  fieldVarint(4, 1),
  fieldVarint(5, vehicleTimestamp),
  fieldString(7, '0123'),
  fieldBytes(8, descriptor)
]);
const entity = Buffer.concat([
  fieldString(1, 'entity-123'),
  fieldBytes(4, vehiclePosition)
]);
const feedMessage = Buffer.concat([
  fieldBytes(1, header),
  fieldBytes(2, entity)
]);

const feed = window.GTSOFIA_GTFS_RT.decodeFeed(feedMessage);
assert.equal(feed.timestamp, feedTimestamp);
const decoded = feed.vehicles;
assert.equal(decoded.length, 1);
assert.equal(window.GTSOFIA_GTFS_RT.decode(feedMessage).length, 1);

// The feed header timestamp is optional in GTFS-Realtime; vehicle timestamps
// remain available to verify freshness when the header omits it.
const feedWithoutHeader = window.GTSOFIA_GTFS_RT.decodeFeed(fieldBytes(2, entity));
assert.equal(feedWithoutHeader.timestamp, null);
assert.equal(feedWithoutHeader.vehicles[0].timestamp, vehicleTimestamp);
assert.equal(decoded[0].id, 'A2601');
assert.equal(decoded[0].cgm_id, 'A2601');
assert.equal(decoded[0].inv_number, '2601');
assert.equal(decoded[0].inventory_number, '2601');
assert.equal(decoded[0].vehicle_label, 'Автобус № 2601');
assert.equal(decoded[0].license_plate, 'CA1234AB');
assert.equal(decoded[0].gtfs_route_id, 'A217');
assert.equal(decoded[0].trip_id, 'trip-123');
assert.equal(decoded[0].direction_id, 1);
assert.equal(decoded[0].current_stop_sequence, 15);
assert.equal(decoded[0].current_status, 1);
assert.equal(decoded[0].stop_id, '0123');
assert.equal(decoded[0].timestamp, vehicleTimestamp);
assert.ok(Math.abs(decoded[0].coords.lat - 42.6977) < 0.00001);
assert.ok(Math.abs(decoded[0].coords.lon - 23.3219) < 0.00001);
// Sofia's GTFS-RT producer publishes this field in km/h despite the GTFS-RT
// specification requiring m/s. Preserve the source value instead of multiplying by 3.6.
assert.equal(decoded[0].speed, 19);
assert.equal(decoded[0].speed_kmh, 19);
assert.equal(decoded[0].speed_source_value, 19);
assert.equal(decoded[0].speed_unit, 'km/h');
assert.equal(window.GTSOFIA_GTFS_RT.normalizeSofiaFeedSpeed(68), 68);
assert.equal(window.GTSOFIA_GTFS_RT.normalizeSofiaFeedSpeed(174), null);
assert.equal(window.GTSOFIA_GTFS_RT.normalizeSofiaFeedSpeed(-1), null);
assert.deepEqual(decoded[0].inventory_candidates.slice(0, 1), ['2601']);
assert.equal(decoded[0].bearing, 180);
// Some official feed entries omit vehicle.label; in that case the CGM-style
// vehicle.id still provides the inventory suffix used by the local model table.
const descriptorWithoutLabel = fieldBytes(1, Buffer.from('A2601'));
const vehiclePositionWithoutLabel = Buffer.concat([
  fieldBytes(1, trip),
  fieldBytes(2, position),
  fieldVarint(5, vehicleTimestamp),
  fieldBytes(8, descriptorWithoutLabel)
]);
const entityWithoutLabel = Buffer.concat([
  fieldString(1, 'entity-no-label'),
  fieldBytes(4, vehiclePositionWithoutLabel)
]);
const feedWithoutLabel = window.GTSOFIA_GTFS_RT.decodeFeed(Buffer.concat([
  fieldBytes(1, header),
  fieldBytes(2, entityWithoutLabel)
]));
assert.equal(feedWithoutLabel.vehicles[0].inv_number, '2601');

const resolvedBusModel = window.GTSOFIA_VEHICLE_MODELS.get_vehicle_model({
  type: 'bus', inv_number: decoded[0].inv_number, cgm_id: decoded[0].cgm_id
});
assert.equal(resolvedBusModel.id, 'neoplan_dd');
assert.ok(resolvedBusModel.extras.includes('double_decker'));

const stopTimeUpdate = Buffer.concat([
  fieldVarint(1, 16),
  fieldBytes(2, fieldVarint(2, feedTimestamp + 180)),
  fieldString(4, '0124')
]);
const tripUpdate = Buffer.concat([
  fieldBytes(1, trip),
  fieldBytes(2, stopTimeUpdate),
  fieldVarint(4, feedTimestamp - 2)
]);
const tripUpdateEntity = Buffer.concat([
  fieldString(1, 'trip-update-123'),
  fieldBytes(3, tripUpdate)
]);
const tripUpdatesFeed = Buffer.concat([
  fieldBytes(1, header),
  fieldBytes(2, tripUpdateEntity)
]);
const tripUpdates = window.GTSOFIA_GTFS_RT.decodeTripUpdates(tripUpdatesFeed);
assert.equal(tripUpdates.timestamp, feedTimestamp);
assert.equal(tripUpdates.updates.length, 1);
assert.equal(tripUpdates.updates[0].trip.trip_id, 'trip-123');
assert.equal(tripUpdates.updates[0].stop_time_updates[0].stop_sequence, 16);
assert.equal(tripUpdates.updates[0].stop_time_updates[0].stop_id, '0124');
assert.equal(tripUpdates.updates[0].stop_time_updates[0].arrival.time, feedTimestamp + 180);
assert.equal(window.GTSOFIA_GTFS_RT.getNextStopId({
  current_status: 1, current_stop_sequence: 15, stop_id: '0123'
}, tripUpdates.updates[0]), '0124');
assert.equal(window.GTSOFIA_GTFS_RT.getNextStopId({
  current_status: 2, current_stop_sequence: 15, stop_id: '0123'
}, tripUpdates.updates[0]), '0123');

console.log('gtfs-realtime: Sofia speed units, vehicle positions, fleet identity, stop metadata and trip updates passed');
