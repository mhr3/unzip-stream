'use strict';

var test = require('tap').test;
var fs = require('fs');
var temp = require('temp');
var unzip = require('../');
var buildArchive = require('./helpers/buildArchive');

var kinds = {
  "an encrypted entry": { encrypted: true },
  "an entry of an unsupported version": { version: 63 }
};

Object.keys(kinds).forEach(function (kind) {
  var skipped = Object.assign({ name: 'skipped.txt', data: Buffer.from('content that is not extracted'), sizesKnown: true }, kinds[kind]);
  var archive = buildArchive([skipped, { name: 'file.txt', data: Buffer.from('file contents'), sizesKnown: true }]);

  test("parse archive w/ " + kind, function (t) {
    var errors = 0;
    var ended = {};

    var unzipParser = unzip.Parse();
    unzipParser.on('error', function () {
      errors++;
    });
    unzipParser.on('entry', function (entry) {
      var size = 0;
      entry.on('data', function (chunk) {
        size += chunk.length;
      });
      // the last entry ending is what finishes the test, so each one has to end
      entry.on('end', function () {
        ended[entry.path] = { skip: entry.skip === true, size: size };
        if (entry.path === 'file.txt') {
          t.same(ended, { 'skipped.txt': { skip: true, size: 0 }, 'file.txt': { skip: false, size: 13 } }, 'ended entries');
          t.equal(errors, 1, 'errors');
          t.end();
        }
      });
    });

    unzipParser.end(archive);
  });

  test("extract archive w/ " + kind, function (t) {
    temp.mkdir('node-unzip-', function (err, dirPath) {
      if (err) {
        throw err;
      }
      var errors = 0;

      var unzipExtractor = unzip.Extract({ path: dirPath });
      unzipExtractor.on('error', function () {
        errors++;
      });
      unzipExtractor.on('close', function () {
        t.same(fs.readdirSync(dirPath), ['file.txt'], 'extracted files');
        t.equal(errors, 1, 'errors');
        t.end();
      });

      unzipExtractor.end(archive);
    });
  });
});
