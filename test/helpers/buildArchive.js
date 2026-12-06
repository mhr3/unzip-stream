'use strict';

var zlib = require('zlib');

function crc32(buffer) {
  var crc = ~0;
  for (var i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (var bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return ~crc >>> 0;
}

// Builds an archive the way streaming writers do: the local headers carry no sizes
// (and no zip64 extra field), those are only in data descriptors and the central directory.
// Files marked `sizesKnown` have them in the local header instead, and no data descriptor.
// `unsignedDescriptor` leaves out the signature of the data descriptor, `wrongSizeInDescriptor` makes its
// uncompressed size one too many.
// `version` sets the version needed to extract of the local header.
// `encrypted` sets the encryption flag, the data stays as it is.
// `dosDate` and `dosTime` set the modification date and time, `localExtra` the extra field of the local header.
// `method` sets the compression method, the data stays as it is.
function buildArchive(files) {
  var records = [];
  var directory = [];
  var offset = 0;

  files.forEach(function (file) {
    var name = Buffer.from(file.name);
    var compressed = file.stored ? file.data : file.compressed || zlib.deflateRawSync(file.data);
    var crc = crc32(file.data);
    var flags = (file.sizesKnown ? 0 : 0x08) | (file.encrypted ? 0x01 : 0);
    var method = file.method !== undefined ? file.method : file.stored ? 0 : 8;
    var localExtra = file.localExtra || Buffer.alloc(0);

    var header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(file.version || 20, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(file.dosTime || 0, 10);
    header.writeUInt16LE(file.dosDate || 0, 12);
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(localExtra.length, 28);

    var signatureSize = file.unsignedDescriptor ? 0 : 4;
    var descriptor = Buffer.alloc(file.sizesKnown ? 0 : signatureSize + (file.zip64 ? 20 : 12));
    if (file.sizesKnown) {
      header.writeUInt32LE(crc, 14);
      header.writeUInt32LE(compressed.length, 18);
      header.writeUInt32LE(file.data.length, 22);
    } else {
      if (signatureSize) {
        descriptor.writeUInt32LE(0x08074b50, 0);
      }
      descriptor.writeUInt32LE(crc, signatureSize);
      descriptor.writeUInt32LE(compressed.length, signatureSize + 4);
      descriptor.writeUInt32LE(file.data.length + (file.wrongSizeInDescriptor ? 1 : 0), signatureSize + (file.zip64 ? 12 : 8));
    }

    var extra = Buffer.alloc(file.zip64 ? 20 : 0);
    if (file.zip64) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(16, 2);
      extra.writeUInt32LE(file.data.length, 4);
      extra.writeUInt32LE(compressed.length, 12);
    }

    var entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(45, 4);
    entry.writeUInt16LE(file.zip64 ? 45 : 20, 6);
    entry.writeUInt16LE(flags, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(file.zip64 ? 0xffffffff : compressed.length, 20);
    entry.writeUInt32LE(file.zip64 ? 0xffffffff : file.data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt16LE(extra.length, 30);
    entry.writeUInt16LE(file.dosTime || 0, 12);
    entry.writeUInt16LE(file.dosDate || 0, 14);
    entry.writeUInt32LE(offset, 42);

    records.push(header, name, localExtra, compressed, descriptor);
    directory.push(entry, name, extra);
    offset += header.length + name.length + localExtra.length + compressed.length + descriptor.length;
  });

  directory = Buffer.concat(directory);

  var end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat(records.concat(directory, end));
}

module.exports = buildArchive;
