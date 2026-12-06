'use strict';

var test = require('tap').test;
var unzip = require('../');
var buildArchive = require('./helpers/buildArchive');

// 2024-02-29 13:45:58
var dosDate = ((2024 - 1980) << 9) | (2 << 5) | 29;
var dosTime = (13 << 11) | (45 << 5) | (58 / 2);

// extended timestamp extra field holding a modification time
var unixTime = 1700000000;
var extendedTimestamp = Buffer.alloc(9);
extendedTimestamp.writeUInt16LE(0x5455, 0);
extendedTimestamp.writeUInt16LE(5, 2);
extendedTimestamp.writeUInt8(1, 4);
extendedTimestamp.writeUInt32LE(unixTime, 5);

function lastModifiedOf(file, cb) {
  var unzipParser = unzip.Parse();
  unzipParser.on('error', function (err) {
    throw err;
  });
  unzipParser.on('entry', function (entry) {
    entry.autodrain();
    cb(entry.lastModified);
  });
  unzipParser.end(buildArchive([Object.assign({ name: 'file.txt', data: Buffer.from('file contents') }, file)]));
}

test("last modified from the MS-DOS date and time", function (t) {
  lastModifiedOf({ dosDate: dosDate, dosTime: dosTime }, function (lastModified) {
    // local time, whatever the time zone is
    t.equal(lastModified.getTime(), new Date(2024, 1, 29, 13, 45, 58).getTime());
    t.end();
  });
});

test("last modified from an extended timestamp", function (t) {
  lastModifiedOf({ dosDate: dosDate, dosTime: dosTime, localExtra: extendedTimestamp }, function (lastModified) {
    t.equal(lastModified.getTime(), unixTime * 1000);
    t.end();
  });
});

test("no last modified in the archive", function (t) {
  lastModifiedOf({}, function (lastModified) {
    t.equal(lastModified, undefined);
    t.end();
  });
});
