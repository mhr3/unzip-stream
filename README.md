# unzip-stream [![Build Status](https://github.com/mhr3/unzip-stream/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/mhr3/unzip-stream/actions/workflows/ci.yml)

Streaming cross-platform unzip tool written in node.js.

This package is based on [unzip](https://github.com/EvanOxfeld/node-unzip) (and its fork [unzipper](https://github.com/ZJONSSON/node-unzipper)) and provides simple APIs for parsing and extracting zip files. It uses new streaming engine which allows it to process also files which would fail with unzip.
There are no dependencies - inflation is handled by node.js's built in zlib support.

Please note that the zip file format isn't really meant to be processed by streaming, though this library should succeed in most cases, if you do have complete zip file available, you should consider using other libraries which read zip files from the end - as originally intended (for example [yauzl](https://github.com/thejoshwolfe/yauzl) or [decompress-zip](https://github.com/bower/decompress-zip)).

## Installation

```bash
$ npm install unzip-stream
```

Requires node.js 10.12 or newer.

## Quick Examples

### Parse zip file contents

Process each zip file entry or pipe entries to another stream.

__Important__: If you do not intend to consume an entry stream's raw data, call autodrain() to dispose of the entry's
contents. Otherwise the stream will get stuck.

```javascript
fs.createReadStream('path/to/archive.zip')
  .pipe(unzip.Parse())
  .on('entry', function (entry) {
    var filePath = entry.path;
    var type = entry.type; // 'Directory' or 'File'
    var size = entry.size; // might be undefined in some archives
    var lastModified = entry.lastModified; // a Date, undefined if the archive has none
    if (filePath === "this IS the file I'm looking for") {
      entry.pipe(fs.createWriteStream('output/path'));
    } else {
      entry.autodrain();
    }
  });
```

`entry.lastModified` comes from the unix timestamp of the entry if the archive stores one. Otherwise it is the MS-DOS date and time every entry has, which have a resolution of 2 seconds and no time zone, and are taken as local time.

`Parse` emits the 'close' event once, when no more of the archive will be parsed: at its end, or after an 'error' event. By then the data of every entry has been inflated, so an 'error' for corrupt data comes before it. An entry that is neither read nor drained can hold 'close' back for good. Entries can still be on their way to whoever reads them at that point: to know when your processing is done, wait for the streams the entries were piped into, for example for their 'finish' events.

Entries that can't be extracted (encrypted ones, ones compressed with anything but deflate, or ones that need an unsupported zip version) are reported with an 'error' event, unless the `onSkippedEntry` option is set (see below). They are still emitted, with `skip` set to `true` and no content.

### Parse zip by piping entries downstream

If you `pipe` from unzip-stream the downstream components will receive each `entry` for further processing.   This allows for clean pipelines transforming zipfiles into unzipped data.

Example using `stream.Transform`:

```js
fs.createReadStream('path/to/archive.zip')
  .pipe(unzip.Parse())
  .pipe(stream.Transform({
    objectMode: true,
    transform: function(entry,e,cb) {
      var filePath = entry.path;
      var type = entry.type; // 'Directory' or 'File'
      var size = entry.size;
      if (filePath === "this IS the file I'm looking for") {
        entry.pipe(fs.createWriteStream('output/path'))
          .on('finish',cb);
      } else {
        entry.autodrain();
        cb();
      }
    }
  }
  }));
```

### Extract to a directory
```javascript
fs.createReadStream('path/to/archive.zip').pipe(unzip.Extract({ path: 'output/path' }));
```

Extract emits the 'close' event once, when it is done writing: after the archive is fully extracted, or after an 'error' event once the files in progress are closed. An 'error' event before 'close' tells that the extraction is incomplete. Do NOT use the 'finish' event, which can be emitted before the writing finishes.

### Extra options
The `Parse` and `Extract` methods allow passing an object with `decodeString` property which will be used to decode non-utf8 file names in the archive. If not specified a fallback will be used.
```javascript
let parser = unzip.Parse({ decodeString: (buffer) => { return iconvLite.decode(buffer, 'iso-8859-2'); } });
input.pipe(parser).pipe(...);
```

An 'error' event stops input that is piped in: node unpipes the source, so the rest of the archive is not read. The entry in progress ends where it is, and 'close' follows. To carry on after entries that can't be extracted, pass an `onSkippedEntry` function. It is called with the entry and an `Error` giving the reason, and no 'error' event is emitted for that entry.
```javascript
let skipped = [];
fs.createReadStream('path/to/archive.zip')
  .pipe(unzip.Extract({ path: 'output/path', onSkippedEntry: (entry, error) => { skipped.push(entry.path); } }))
  .on('close', () => { console.log('done, skipped', skipped); });
```

### Change history

- 0.4.0
  - Requires node.js 10.12 or newer, and has no dependencies any more
  - `Parse` and `Extract` emit 'close' exactly once, also after an 'error' event
  - `Parse` emits 'close' only once the data of every entry has been inflated, so an entry that is neither read nor drained can hold it back
  - `Extract` writes at most 16 files at a time, instead of running out of file descriptors on archives with many files
  - Entries that can't be extracted end right away, and the new `onSkippedEntry` option lets you carry on after them
  - Entries compressed with anything but deflate are skipped with an error. This includes Deflate64, which used to work for some data and fail for the rest
  - Entries with a null character in their file name are rejected with an error
  - Deflated entries end where their compressed data ends, whatever the data looks like
  - Data descriptors are accepted without their signature after deflated entries, and have to give the right uncompressed size
  - Added `entry.lastModified`
  - Archives that name their OS in the zip version they need are no longer refused
  - Malformed extra fields no longer crash the parser, and a unicode path extra field no longer takes in the fields after it
- 0.3.0 - Added full support for Zip64
- 0.2.3 - Fix compatibility with node4
- 0.2.2 - Better handling of unicode file names
- 0.2.0 - Make Extract() emit 'close' only once all files are written
- 0.1.2 - Deal with non-zip64 files larger than 4GB
- 0.1.0 - Implemented new streaming engine

### What's missing?

Currently ZIP files up to version 4.5 are supported (which includes Zip64 support - archives with 4GB+ files). Entries have to be stored or deflated; other compression methods (bzip2, LZMA, Deflate64 and so on) are not supported. There's no support for encrypted (password protected) zips, or symlinks. An entry that is stored without compression and followed by a data descriptor needs the descriptor to have its signature.
