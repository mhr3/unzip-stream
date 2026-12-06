'use strict';

var test = require('tap').test;
var fs = require('fs');
var path = require('path');
var temp = require('temp');
var unzip = require('../');
var buildArchive = require('./helpers/buildArchive');

// with the sizes in the local headers the parser gets through entries faster than they are written
var files = [];
for (var i = 0; i < 1000; i++) {
  files.push({ name: 'dir' + (i % 10) + '/file' + i + '.txt', data: Buffer.from('content of file ' + i), sizesKnown: true });
}
var archive = buildArchive(files);

// the whole archive at once queues up all entries, small chunks make the input wait for them
[archive.length, 512].forEach(function (chunkSize) {
  test("extract archive w/ many files, " + chunkSize + " bytes at a time", function (t) {
    var open = 0;
    var mostOpen = 0;
    var createWriteStream = fs.createWriteStream;
    fs.createWriteStream = function () {
      var stream = createWriteStream.apply(fs, arguments);
      mostOpen = Math.max(mostOpen, ++open);
      stream.on('close', function () {
        open--;
      });
      return stream;
    };
    t.tearDown(function () {
      fs.createWriteStream = createWriteStream;
    });

    temp.mkdir('node-unzip-', function (err, dirPath) {
      if (err) {
        throw err;
      }
      var unzipExtractor = unzip.Extract({ path: dirPath });
      unzipExtractor.on('error', function(err) {
        throw err;
      });
      unzipExtractor.on('close', function () {
        var extracted = files.filter(function (file) {
          var filePath = path.join(dirPath, file.name);
          return fs.existsSync(filePath) && fs.readFileSync(filePath).equals(file.data);
        });
        t.equal(extracted.length, files.length, 'extracted files');
        // open file limits of 256 and 1024 are common
        t.ok(mostOpen <= 64, 'at most ' + mostOpen + ' files open at a time');
        t.end();
      });

      for (var offset = 0; offset < archive.length; offset += chunkSize) {
        unzipExtractor.write(archive.slice(offset, offset + chunkSize));
      }
      unzipExtractor.end();
    });
  });
});
