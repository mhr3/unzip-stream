'use strict';

var test = require('tap').test;
var zlib = require('zlib');
var unzip = require('../');

function crc32(buffer) {
  var crc = ~0;
  for (var i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (var bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return ~crc >>> 0;
}

// Builds an archive the way streaming writers do: the local headers carry no sizes
// (and no zip64 extra field), those are only in data descriptors and the central directory.
function buildArchive(files) {
  var records = [];
  var directory = [];
  var offset = 0;

  files.forEach(function (file) {
    var name = Buffer.from(file.name);
    var compressed = file.stored ? file.data : file.compressed || zlib.deflateRawSync(file.data);
    var crc = crc32(file.data);

    var header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x08, 6);
    header.writeUInt16LE(file.stored ? 0 : 8, 8);
    header.writeUInt16LE(name.length, 26);

    var descriptor = Buffer.alloc(file.zip64 ? 24 : 16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(compressed.length, 8);
    descriptor.writeUInt32LE(file.data.length, file.zip64 ? 16 : 12);

    var extra = Buffer.alloc(file.zip64 ? 20 : 0);
    if (file.zip64) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(16, 2);
      extra.writeUInt32LE(file.data.length, 4);
      extra.writeUInt32LE(compressed.length, 12);
    }

    var entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(45, 4);
    entry.writeUInt16LE(file.zip64 ? 45 : 20, 6);
    entry.writeUInt16LE(0x08, 8);
    entry.writeUInt16LE(file.stored ? 0 : 8, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(file.zip64 ? 0xffffffff : compressed.length, 20);
    entry.writeUInt32LE(file.zip64 ? 0xffffffff : file.data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt16LE(extra.length, 30);
    entry.writeUInt32LE(offset, 42);

    records.push(header, name, compressed, descriptor);
    directory.push(entry, name, extra);
    offset += header.length + name.length + compressed.length + descriptor.length;
  });

  directory = Buffer.concat(directory);

  var end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat(records.concat(directory, end));
}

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
        t.equal(entry.path, file.name, 'entry path');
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

// stored data has no end marker, a descriptor is told apart by what follows it
var storedData = withFakeDescriptor(Buffer.alloc(2048, 'x'), 1000, 1000);

testArchive("data descriptor signature and matching compressed size inside stored data", [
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
