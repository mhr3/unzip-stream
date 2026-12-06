'use strict';

var test = require('tap').test;
var fs = require('fs');
var path = require('path');
var stream = require('stream');
var temp = require('temp');
var zlib = require('zlib');
var unzip = require('../');
var buildArchive = require('./helpers/buildArchive');

// doesn't compress and is larger than the stream buffers, so an entry holding it can't finish unless it is consumed
var big = Buffer.alloc(300000);
for (var i = 0, seed = 1; i < big.length; i++) {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  big[i] = seed >>> 16;
}

function file(name, sizesKnown) {
  return { name: name, data: Buffer.from('contents of ' + name), sizesKnown: sizesKnown };
}

// each gives the archive, and optionally prepares the output directory
var failures = {
  "an encrypted entry": function () {
    return buildArchive([file('a.txt', true), { name: 'skipped.bin', data: big, sizesKnown: true, encrypted: true }, { name: 'big.bin', data: big, sizesKnown: true }]);
  },
  "corrupt deflate data in an entry w/ data descriptor": function () {
    return buildArchive([file('a.txt'), { name: 'corrupt.bin', data: big, compressed: Buffer.alloc(70000, 0xff) }, file('z.txt')]);
  },
  "corrupt deflate data in an entry w/ sizes in the local header": function () {
    return buildArchive([file('a.txt', true), { name: 'corrupt.bin', data: big, compressed: Buffer.alloc(70000, 0xff), sizesKnown: true }, file('z.txt', true)]);
  },
  "an invalid signature": function () {
    var archive = buildArchive([file('a.txt', true)]);
    var firstEntry = archive.slice(0, 30 + 'a.txt'.length + archive.readUInt32LE(18));
    return Buffer.concat([firstEntry, Buffer.alloc(64, 'PKxx'), buildArchive([file('z.txt', true)])]);
  },
  "an archive cut off inside an entry": function () {
    return buildArchive([file('a.txt', true), { name: 'big.bin', data: big, sizesKnown: true }]).slice(0, 20000);
  },
  "something that is not an archive": function () {
    return Buffer.alloc(5000, 'x');
  },
  "a file that can't be written": function (dirPath) {
    fs.mkdirSync(path.join(dirPath, 'blocked'));
    return buildArchive([file('a.txt', true), { name: 'blocked', data: big, sizesKnown: true }, file('z.txt', true)]);
  },
  "a directory that can't be created": function (dirPath) {
    fs.writeFileSync(path.join(dirPath, 'blocked'), '');
    return buildArchive([file('a.txt', true), { name: 'blocked/big.bin', data: big, sizesKnown: true }, file('z.txt', true)]);
  }
};

function feed(unzipStream, archive, piped) {
  // a piped source is unpiped by node when the stream it feeds emits 'error'
  var input = unzipStream;
  if (piped) {
    input = new stream.PassThrough();
    input.pipe(unzipStream);
  }
  for (var offset = 0; offset < archive.length; offset += 8192) {
    input.write(archive.slice(offset, offset + 8192));
  }
  input.end();
}

function expectErrorThenOneClose(t, unzipStream) {
  var errors = 0;
  var closes = 0;

  unzipStream.on('error', function () {
    errors++;
  });
  unzipStream.on('close', function () {
    if (++closes > 1) return;
    t.ok(errors > 0, "'error' before 'close'");
    // leaves time for a 'close' too many
    setTimeout(function () {
      t.equal(closes, 1, "'close' events");
      t.end();
    }, 50);
  });
}

Object.keys(failures).forEach(function (failure) {
  [false, true].forEach(function (piped) {
    var how = piped ? ", piped in" : ", written directly";

    // the two last ones need a directory to extract to
    if (failures[failure].length === 0) {
      test("parse " + failure + how, function (t) {
        var unzipParser = unzip.Parse();
        expectErrorThenOneClose(t, unzipParser);
        unzipParser.on('entry', function (entry) {
          entry.autodrain();
        });

        feed(unzipParser, failures[failure](), piped);
      });
    }

    test("extract " + failure + how, function (t) {
      temp.mkdir('node-unzip-', function (err, dirPath) {
        if (err) {
          throw err;
        }
        var archive = failures[failure](dirPath);
        var unzipExtractor = unzip.Extract({ path: dirPath });
        expectErrorThenOneClose(t, unzipExtractor);

        feed(unzipExtractor, archive, piped);
      });
    });
  });
});

// The entry inflates to more than the stream buffers hold, so its inflater only gets to the end of
// the data, where it is cut short, once the entry is read. The parser is done with the archive long before.
[false, true].forEach(function (piped) {
  test("parse deflate data cut short in an entry that is read late" + (piped ? ", piped in" : ", written directly"), function (t) {
    var contents = Buffer.alloc(1000000);
    var deflated = zlib.deflateRawSync(contents);
    var archive = buildArchive([
      { name: 'cut.bin', data: contents, compressed: deflated.slice(0, deflated.length - 4), sizesKnown: true },
      file('z.txt', true)
    ]);

    var unzipParser = unzip.Parse();
    expectErrorThenOneClose(t, unzipParser);
    unzipParser.on('entry', function (entry) {
      setTimeout(function () {
        entry.autodrain();
      }, 100);
    });

    feed(unzipParser, archive, piped);
  });
});
