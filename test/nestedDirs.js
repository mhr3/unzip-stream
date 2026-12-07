'use strict';

var test = require('tape');
var fs = require('fs');
var path = require('path');
var tempDir = require('./helpers/tempDir');
var dirdiff = require('dirdiff');
var unzip = require('../');

test("extract archive w/o directory entries into a missing directory", function (t) {
  var archive = path.join(__dirname, '../testData/nested-dirs/archive.zip');

  tempDir(function (err, dirPath) {
    if (err) {
      throw err;
    }
    var outputPath = path.join(dirPath, 'missing', 'output');
    var unzipExtractor = unzip.Extract({ path: outputPath });
    unzipExtractor.on('error', function(err) {
      throw err;
    });
    unzipExtractor.on('close', testExtractionResults);

    fs.createReadStream(archive).pipe(unzipExtractor);

    function testExtractionResults() {
      dirdiff(path.join(__dirname, '../testData/nested-dirs/inflated'), outputPath, {
        fileContents: true
      }, function (err, diffs) {
        if (err) {
          throw err;
        }
        t.equal(diffs.length, 0, 'extracted directory contents');
        t.end();
      });
    }
  });
});
