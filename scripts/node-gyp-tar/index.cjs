const { Duplex } = require('node:stream');
const tar = require('tar-engine');

// node-gyp pipes its checksummed download into extract(); tar 8 consumes an async iterable.
// Duplex.from couples input backpressure, end-of-extraction, errors and cancellation to pipeline.
exports.extract = (options) =>
  options.file ? tar.extract(options) : Duplex.from((input) => tar.extract({ ...options, input }));
