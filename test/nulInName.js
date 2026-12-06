'use strict';

var test = require('tap').test;
var fs = require('fs');
var temp = require('temp');
var unzip = require('../');
var buildArchive = require('./helpers/buildArchive');

function files(sizesKnown) {
  return [
    { name: 'safe.txt', data: Buffer.from('original content'), sizesKnown: sizesKnown },
    { name: 'safe.txt\u0000.png', data: Buffer.from('content of the rejected entry'), sizesKnown: sizesKnown },
    { name: 'after.txt', data: Buffer.from('entry after the rejected one'), sizesKnown: sizesKnown }
  ];
}

[false, true].forEach(function (sizesKnown) {
  var how = sizesKnown ? "sizes in the local header" : "data descriptor";

  test("parse archive w/ a null character in a file name, " + how, function (t) {
    var errors = [];
    var paths = [];

    var unzipParser = unzip.Parse();
    unzipParser.on('error', function (err) {
      errors.push(err.message);
    });
    unzipParser.on('entry', function (entry) {
      paths.push(entry.path);
      entry.autodrain();
    });
    unzipParser.on('close', function () {
      t.same(paths, ['safe.txt', 'after.txt'], 'entries');
      t.same(errors, ['File name contains a null character: "safe.txt\\u0000.png"'], 'errors');
      t.end();
    });

    unzipParser.end(buildArchive(files(sizesKnown)));
  });

  test("extract archive w/ a null character in a file name, " + how, function (t) {
    temp.mkdir('node-unzip-', function (err, dirPath) {
      if (err) {
        throw err;
      }
      var errors = [];

      var unzipExtractor = unzip.Extract({ path: dirPath });
      unzipExtractor.on('error', function (err) {
        errors.push(err.message);
      });
      unzipExtractor.on('close', function () {
        var extracted = {};
        fs.readdirSync(dirPath).forEach(function (name) {
          extracted[name] = fs.readFileSync(dirPath + '/' + name, 'utf8');
        });
        t.same(extracted, { 'safe.txt': 'original content', 'after.txt': 'entry after the rejected one' }, 'extracted files');
        t.equal(errors.length, 1, 'errors');
        t.end();
      });

      unzipExtractor.end(buildArchive(files(sizesKnown)));
    });
  });
});
