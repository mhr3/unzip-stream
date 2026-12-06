'use strict';

var test = require('tap').test;
var zlib = require('zlib');
var unzip = require('../');
var buildArchive = require('./helpers/buildArchive');

function testArchive(name, files) {
  var archive = buildArchive(files);

  [archive.length, 1].forEach(function (chunkSize) {
    test(name + (chunkSize === 1 ? ", byte by byte" : ""), function (t) {
      // entries finish after the parser does, so the assertions are planned rather than run on 'close'
      t.plan(files.length * 2);
      var entryCount = 0;

      var unzipParser = unzip.Parse();
      unzipParser.on('error', function (err) {
        throw err;
      });
      unzipParser.on('entry', function (entry) {
        var file = files[entryCount++];
        var chunks = [];
        t.equal(entry.path, file.path || file.name, 'entry path');
        entry.on('data', function (chunk) {
          chunks.push(chunk);
        });
        entry.on('end', function () {
          t.ok(Buffer.concat(chunks).equals(file.data), 'contents of ' + file.name);
        });
      });

      for (var i = 0; i < archive.length; i += chunkSize) {
        unzipParser.write(archive.slice(i, i + chunkSize));
      }
      unzipParser.end();
    });
  });
}

var trailingFile = { name: 'trailing.txt', data: Buffer.from('trailing file') };

// uncompressed size of 0x4b50, the descriptor ends with "PK" when read with 4 byte sizes
testArchive("zip64 data descriptor w/o zip64 extra field in the local header", [
  { name: 'file.txt', data: Buffer.alloc(0x4b50, 'unzip-stream '), zip64: true },
  trailingFile
]);

// 2 compressed bytes, 0 uncompressed: also reads as a compressed size of 2 with 8 byte sizes
testArchive("data descriptor of an empty deflated file", [
  { name: 'empty.txt', data: Buffer.alloc(0) },
  trailingFile
]);

// the signature of a data descriptor is optional, the second file's is followed by the central directory
testArchive("data descriptors w/o signature", [
  { name: 'file.txt', data: Buffer.alloc(3000, 'unzip-stream '), unsignedDescriptor: true },
  { name: 'trailing.txt', data: Buffer.from('trailing file'), unsignedDescriptor: true }
]);

testArchive("zip64 data descriptor w/o signature", [
  { name: 'file.txt', data: Buffer.alloc(3000, 'unzip-stream '), zip64: true, unsignedDescriptor: true },
  trailingFile
]);

testArchive("data descriptor w/o signature of an empty deflated file", [
  { name: 'empty.txt', data: Buffer.alloc(0), unsignedDescriptor: true },
  trailingFile
]);

// With the next file name starting like a record, "a record follows" also holds for the layout
// w/ 8 byte sizes, 8 bytes further on. Only the uncompressed size tells which layout it is.
// (File names are read as cp437, where the two bytes after "PK" are symbols.)
[false, true].forEach(function (unsignedDescriptor) {
  testArchive("data descriptor " + (unsignedDescriptor ? "w/o" : "w/") + " signature of an empty file, followed by what reads as two records", [
    { name: 'empty.txt', data: Buffer.alloc(0), unsignedDescriptor: unsignedDescriptor },
    { name: 'PK\u0003\u0004.txt', path: 'PK\u2665\u2666.txt', data: Buffer.from('file named like a record') }
  ]);
});

testArchive("data descriptor of an empty stored file, followed by what reads as two records", [
  { name: 'empty.txt', data: Buffer.alloc(0), stored: true },
  { name: 'PK\u0003\u0004.txt', path: 'PK\u2665\u2666.txt', data: Buffer.from('file named like a record') }
]);

// the entry is fine, but its data descriptor can't be told from something that only looks like one
var wrongSizes = {
  "data descriptor w/ a wrong uncompressed size": { expected: /Invalid data descriptor/ },
  "data descriptor w/o signature and w/ a wrong uncompressed size": { unsignedDescriptor: true, expected: /Invalid data descriptor/ },
  // the end of a stored entry is never found
  "data descriptor of a stored entry w/ a wrong uncompressed size": { stored: true, expected: /invalid state/ }
};

Object.keys(wrongSizes).forEach(function (name) {
  test(name, function (t) {
    var file = Object.assign({ name: 'file.txt', data: Buffer.alloc(3000, 'unzip-stream '), wrongSizeInDescriptor: true }, wrongSizes[name]);

    var unzipParser = unzip.Parse();
    unzipParser.on('error', function (err) {
      t.match(err.message, file.expected);
      t.end();
    });
    unzipParser.on('entry', function (entry) {
      entry.autodrain();
    });

    unzipParser.end(buildArchive([file, trailingFile]));
  });
});

// a descriptor signature followed by the compressed size of the data preceding it
function withFakeDescriptor(data, offset, compressedSize) {
  data.writeUInt32LE(0x08074b50, offset);
  data.writeUInt32LE(compressedSize, offset + 8);
  return data;
}

// a stored deflate block puts the data into the archive verbatim, behind its 5 byte header
var data = withFakeDescriptor(Buffer.alloc(2048, 'x'), 1000, 1005);
// a record after the descriptor makes it complete, only inflating shows it's inside the data
data.writeUInt32LE(0x02014b50, 1016);
var blockHeader = Buffer.from([0x01, 0, 0, 0, 0]);
blockHeader.writeUInt16LE(data.length, 1);
blockHeader.writeUInt16LE(~data.length & 0xffff, 3);

testArchive("complete data descriptor inside deflated data", [
  { name: 'file.bin', data: data, compressed: Buffer.concat([blockHeader, data]) },
  trailingFile
]);

// Stored data has no end marker. A descriptor in it, complete w/ a record after it, is told apart by
// its uncompressed size, which has to be the same as the compressed one.
var storedData = withFakeDescriptor(Buffer.alloc(2048, 'x'), 1000, 1000);
storedData.writeUInt32LE(0x02014b50, 1016);

testArchive("data descriptor w/ a wrong uncompressed size inside stored data", [
  { name: 'file.bin', data: storedData, stored: true },
  trailingFile
]);

test("corrupt deflated data in an entry w/ data descriptor", function (t) {
  var archive = buildArchive([
    { name: 'file.bin', data: Buffer.alloc(0), compressed: Buffer.alloc(64, 0xff) },
    trailingFile
  ]);
  var errors = [];

  var unzipParser = unzip.Parse();
  unzipParser.on('error', function (err) {
    errors.push(err);
  });
  unzipParser.on('entry', function (entry) {
    entry.autodrain();
  });
  unzipParser.once('close', function () {
    t.equal(errors.length, 1, 'error emitted before the parser finished');
    t.end();
  });

  unzipParser.end(archive);
});

test("archive truncated inside a data descriptor", function (t) {
  var compressed = zlib.deflateRawSync(trailingFile.data);
  var archive = buildArchive([trailingFile]).slice(0, 30 + trailingFile.name.length + compressed.length + 8);

  var unzipParser = unzip.Parse();
  unzipParser.on('error', function (err) {
    t.match(err.message, /invalid state/);
    t.end();
  });
  unzipParser.on('entry', function (entry) {
    entry.autodrain();
  });

  unzipParser.end(archive);
});
