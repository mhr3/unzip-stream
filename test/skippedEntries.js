'use strict';

var test = require('tap').test;
var fs = require('fs');
var stream = require('stream');
var temp = require('temp');
var unzip = require('../');
var buildArchive = require('./helpers/buildArchive');

var kinds = {
  "an encrypted entry": { encrypted: true },
  "an entry w/ an unsupported compression method": { method: 12 },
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

var skippable = Object.assign({ "an entry w/ a null character in its name": { name: 'skip\u0000ped.txt' } }, kinds);

// an 'error' event would unpipe the source and leave the rest of the archive unread
Object.keys(skippable).forEach(function (kind) {
  var skipped = Object.assign({ name: 'skipped.txt', data: Buffer.from('content that is not extracted'), sizesKnown: true }, skippable[kind]);
  var archive = buildArchive([skipped, { name: 'file.txt', data: Buffer.from('file contents'), sizesKnown: true }]);

  test("extract piped archive w/ " + kind + " and onSkippedEntry", function (t) {
    temp.mkdir('node-unzip-', function (err, dirPath) {
      if (err) {
        throw err;
      }
      var reported = [];

      var unzipExtractor = unzip.Extract({
        path: dirPath,
        onSkippedEntry: function (entry, error) {
          reported.push({ path: entry.path, isError: error instanceof Error });
        }
      });
      unzipExtractor.on('error', function (err) {
        throw err;
      });
      unzipExtractor.on('close', function () {
        t.same(reported, [{ path: skipped.name, isError: true }], 'skipped entries');
        t.same(fs.readdirSync(dirPath), ['file.txt'], 'extracted files');
        t.end();
      });

      var source = new stream.PassThrough();
      source.pipe(unzipExtractor);
      source.end(archive);
    });
  });
});

var reasons = {
  "an encrypted entry": 'Encrypted files are not supported!',
  "an entry w/ an unsupported compression method": 'Compression method 12 is not supported'
};

Object.keys(reasons).forEach(function (kind) {
  test("parse archive w/ " + kind + " and onSkippedEntry", function (t) {
    var archive = buildArchive([
      Object.assign({ name: 'skipped.txt', data: Buffer.from('content that is not extracted') }, kinds[kind]),
      { name: 'file.txt', data: Buffer.from('file contents') }
    ]);
    var reported = [];
    var paths = [];

    var unzipParser = unzip.Parse({
      onSkippedEntry: function (entry, error) {
        reported.push(error.message);
      }
    });
    unzipParser.on('error', function (err) {
      throw err;
    });
    unzipParser.on('entry', function (entry) {
      paths.push(entry.path);
      entry.autodrain();
    });
    unzipParser.on('close', function () {
      t.same(reported, [reasons[kind]], 'reasons');
      t.same(paths, ['skipped.txt', 'file.txt'], 'entries');
      t.end();
    });

    var source = new stream.PassThrough();
    source.pipe(unzipParser);
    source.end(archive);
  });
});
