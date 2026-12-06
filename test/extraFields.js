'use strict';

var test = require('tap').test;
var unzip = require('../');
var buildArchive = require('./helpers/buildArchive');

// an extra field: its id, the size it declares (that of its content unless given), and its content
function field(id, content, declaredSize) {
  var header = Buffer.alloc(4);
  header.writeUInt16LE(id, 0);
  header.writeUInt16LE(declaredSize === undefined ? content.length : declaredSize, 2);
  return Buffer.concat([header, Buffer.from(content)]);
}

function parse(files, cb) {
  var entries = [];
  var pending = files.length;

  var unzipParser = unzip.Parse();
  unzipParser.on('error', function (err) {
    throw err;
  });
  unzipParser.on('entry', function (entry) {
    var chunks = [];
    entries.push(entry);
    entry.on('data', function (chunk) {
      chunks.push(chunk);
    });
    entry.on('end', function () {
      entry.contents = Buffer.concat(chunks).toString();
      if (--pending === 0) {
        cb(entries);
      }
    });
  });
  unzipParser.end(buildArchive(files));
}

test("extra fields that are empty, cut off, or declare more than there is", function (t) {
  var ids = [0x0001, 0x000a, 0x5455, 0x7075, 0x000d, 0x5855, 0x7855, 0x7875, 0x756e];
  var extras = [];
  ids.forEach(function (id) {
    // five bytes, so that the unicode path field has a version and a crc but no path to replace the name with
    extras.push(field(id, []), field(id, [1]), field(id, [1], 40), field(id, [1, 2, 3, 4, 5], 40));
  });
  // sizes of 0 and beyond the field for the ids of the "new unix" field
  extras.push(field(0x7875, [1, 0]), field(0x7875, [1, 4, 7]), field(0x7875, [1, 1, 7, 0]), field(0x7875, [1, 1, 7, 4, 7]));
  // half of a field header
  extras.push(Buffer.from([0x55, 0x54]));

  var files = extras.map(function (extra, index) {
    return { name: 'file' + index + '.txt', data: Buffer.from('contents of file ' + index), localExtra: extra, sizesKnown: true };
  });

  parse(files, function (entries) {
    t.same(entries.map(function (entry) { return entry.path; }), files.map(function (file) { return file.name; }), 'entry paths');
    t.same(entries.map(function (entry) { return entry.contents; }), files.map(function (file) { return file.data.toString(); }), 'entry contents');
    t.end();
  });
});

test("unicode path extra field followed by another field", function (t) {
  var unicodePath = 'pfad/\u00fcn\u00efc\u00f6d\u00e9.txt';
  var modified = 1700000000;
  var timestamp = Buffer.alloc(5);
  timestamp.writeUInt8(1, 0);
  timestamp.writeUInt32LE(modified, 1);

  // version 1, the crc of the name in the header (not checked), the path
  var unicodePathField = field(0x7075, Buffer.concat([Buffer.from([1, 0, 0, 0, 0]), Buffer.from(unicodePath)]));

  parse([{ name: 'fallback.txt', data: Buffer.from('file contents'), localExtra: Buffer.concat([unicodePathField, field(0x5455, timestamp)]) }], function (entries) {
    t.equal(entries[0].path, unicodePath, 'path from the extra field, and nothing of the field after it');
    t.equal(entries[0].lastModified.getTime(), modified * 1000, 'the field after it is read too');
    t.end();
  });
});
