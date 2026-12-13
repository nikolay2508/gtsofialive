const assert = require('node:assert/strict');

global.window = {};
require('../src/gtfs-realtime.js');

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
  fieldString(5, 'A217'),
  fieldVarint(6, 1)
]);
const position = Buffer.concat([
  fieldFloat(1, 42.6977),
  fieldFloat(2, 23.3219),
  fieldFloat(3, 180),
  fieldFloat(5, 8.5)
]);
const descriptor = Buffer.concat([
  fieldString(1, 'vehicle-123'),
  fieldString(2, '1234')
]);
const vehiclePosition = Buffer.concat([
  fieldBytes(1, trip),
  fieldBytes(2, position),
  fieldVarint(5, vehicleTimestamp),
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
assert.equal(decoded[0].id, 'vehicle-123');
assert.equal(decoded[0].cgm_id, 'vehicle-123');
assert.equal(decoded[0].inv_number, '1234');
assert.equal(decoded[0].gtfs_route_id, 'A217');
assert.equal(decoded[0].trip_id, 'trip-123');
assert.equal(decoded[0].direction_id, 1);
assert.equal(decoded[0].timestamp, vehicleTimestamp);
assert.ok(Math.abs(decoded[0].coords.lat - 42.6977) < 0.00001);
assert.ok(Math.abs(decoded[0].coords.lon - 23.3219) < 0.00001);
assert.equal(decoded[0].speed, 30.6);
assert.equal(decoded[0].bearing, 180);

console.log('gtfs-realtime: official vehicle-position protobuf decoding passed');
