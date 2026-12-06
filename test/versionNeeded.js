'use strict';

var test = require('tap').test;
var unzip = require('../');
var buildArchive = require('./helpers/buildArchive');

var data = Buffer.from('file contents');

test("version needed to extract w/ the host system in its high byte", function (t) {
  // version 2.0, written on unix
  var archive = buildArchive([{ name: 'file.txt', data: data, version: 0x0314 }]);

  var unzipParser = unzip.Parse();
  unzipParser.on('error', function (err) {
    throw err;
  });
  unzipParser.on('entry', function (entry) {
    var chunks = [];
    entry.on('data', function (chunk) {
      chunks.push(chunk);
    });
    entry.on('end', function () {
      t.ok(Buffer.concat(chunks).equals(data), 'contents of ' + entry.path);
      t.end();
    });
  });

  unzipParser.end(archive);
});

test("unsupported version needed to extract", function (t) {
  // version 6.3, written on unix
  var archive = buildArchive([{ name: 'file.txt', data: data, version: 0x033f }]);

  var unzipParser = unzip.Parse();
  unzipParser.on('error', function (err) {
    t.equal(err.message, 'Zip version 6.3 is not supported');
    t.end();
  });

  unzipParser.end(archive);
});
