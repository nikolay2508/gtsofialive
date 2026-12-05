const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync(require.resolve('../src/models.js'), 'utf8'), context);

const models = context.window.GTSOFIA_VEHICLE_MODELS;
for (let inventory = 2601; inventory <= 2605; inventory += 1) {
  const model = models.get_vehicle_model({
    type: 'bus',
    inv_number: String(inventory),
    cgm_id: ''
  });

  assert.ok(
    model.extras?.includes('double_decker'),
    `Bus ${inventory} must be identified as a double-decker`
  );
}

console.log('double-decker models: all inventory numbers 2601–2605 are recognized');
