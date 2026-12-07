'use strict';

var test = require('tape');
var fs = require('fs');
var path = require('path');
var stream = require('stream');
var unzip = require('../');

test("pipe a single file entry out of a zip", function (t) {
  var archive = path.join(__dirname, '../testData/compressed-standard/archive.zip');

  fs.createReadStream(archive)
    .pipe(unzip.Parse())
    .on('entry', function(entry) {
      if (entry.path === 'file.txt') {
        var chunks = [];
        var writableStream = new stream.Writable({
          write: function (chunk, encoding, cb) {
            chunks.push(chunk);
            cb();
          }
        });
        writableStream.on('finish', function () {
          var str = Buffer.concat(chunks).toString('utf8');
          var fileStr = fs.readFileSync(path.join(__dirname, '../testData/compressed-standard/inflated/file.txt'), 'utf8')
          t.equal(str, fileStr);
          t.end();
        });
        entry.pipe(writableStream);
      } else {
        entry.autodrain();
      }
    });
});