'use strict';

var fs = require('fs');
var os = require('os');
var path = require('path');

// Creates a directory for a test to extract to, and hands its path to the callback.
module.exports = function tempDir(cb) {
  fs.mkdtemp(path.join(os.tmpdir(), 'node-unzip-'), cb);
};
