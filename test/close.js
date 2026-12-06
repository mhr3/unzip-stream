'use strict';

var test = require('tap').test;
var fs = require('fs');
var path = require('path');
var temp = require('temp');
var unzip = require('../');

var archive = path.join(__dirname, '../testData/compressed-standard/archive.zip');

// A stream is done once both of its sides are, what node emits on its own follows right after.
function countCloseEvents(t, unzipStream) {
  var closeEvents = 0;
  var sidesDone = 0;

  unzipStream.on('error', function (err) {
    throw err;
  });
  unzipStream.on('close', function () {
    closeEvents++;
  });

  function sideDone() {
    if (++sidesDone < 2) return;
    setImmediate(function () {
      t.equal(closeEvents, 1, "'close' events");
      t.end();
    });
  }
  unzipStream.on('end', sideDone);
  unzipStream.on('finish', sideDone);

  fs.createReadStream(archive).pipe(unzipStream);
}

test("parser emits 'close' once when its entries are consumed", function (t) {
  var unzipParser = unzip.Parse();
  unzipParser.on('entry', function (entry) {
    entry.autodrain();
  });

  countCloseEvents(t, unzipParser);
});

test("extractor emits 'close' once when it is read from", function (t) {
  temp.mkdir('node-unzip-', function (err, dirPath) {
    if (err) {
      throw err;
    }
    var unzipExtractor = unzip.Extract({ path: dirPath });
    unzipExtractor.resume();

    countCloseEvents(t, unzipExtractor);
  });
});
