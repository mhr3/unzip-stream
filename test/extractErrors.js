'use strict';

var test = require('tap').test;
var fs = require('fs');
var path = require('path');
var temp = require('temp');
var unzip = require('../');
var buildArchive = require('./helpers/buildArchive');

test("extract goes on after a directory that can't be created", function (t) {
  var archive = buildArchive([
    // more than the stream buffers hold, so the parser depends on it being consumed
    { name: 'dir/file.txt', data: Buffer.alloc(200000, 'x'), sizesKnown: true },
    { name: 'other.txt', data: Buffer.from('other file'), sizesKnown: true }
  ]);

  temp.mkdir('node-unzip-', function (err, dirPath) {
    if (err) {
      throw err;
    }
    // a file where the archive wants a directory
    fs.writeFileSync(path.join(dirPath, 'dir'), '');

    var errors = [];
    var unzipExtractor = unzip.Extract({ path: dirPath });
    unzipExtractor.on('error', function(err) {
      errors.push(err);
    });
    unzipExtractor.on('close', function () {
      t.equal(errors.length, 1, 'errors');
      t.equal(fs.readFileSync(path.join(dirPath, 'other.txt'), 'utf8'), 'other file', 'file after the failed one');
      t.end();
    });

    unzipExtractor.end(archive);
  });
});
