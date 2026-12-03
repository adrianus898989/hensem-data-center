const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const adapter = fs.readFileSync(path.join(__dirname, '../admin-preview/live-data.js'), 'utf8');
const start = adapter.indexOf(' function reportPeriodBounds(');
const end = adapter.indexOf(' window.livePeriod=function(', start);
if (start < 0 || end <= start) throw new Error('Shared report date selector was not found');
module.exports = vm.runInNewContext('(' + adapter.slice(start, end).trim() + ')', {
  state: {page: 'payout_attempt_failures'}, Date,
});
