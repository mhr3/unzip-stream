'use strict';

var stream = require('stream');
var util = require('util');
var zlib = require('zlib');
var MatcherStream = require('./matcher-stream');
var Entry = require('./entry');

const states = {
    STREAM_START:                         0,
    START:                                1,
    LOCAL_FILE_HEADER:                    2,
    LOCAL_FILE_HEADER_SUFFIX:             3,
    FILE_DATA:                            4,
    FILE_DATA_END:                        5,
    DATA_DESCRIPTOR:                      6,
    CENTRAL_DIRECTORY_FILE_HEADER:        7,
    CENTRAL_DIRECTORY_FILE_HEADER_SUFFIX: 8,
    CDIR64_END:                           9,
    CDIR64_END_DATA_SECTOR:               10,
    CDIR64_LOCATOR:                       11,
    CENTRAL_DIRECTORY_END:                12,
    CENTRAL_DIRECTORY_END_COMMENT:        13,
    TRAILING_JUNK:                        14,

    ERROR: 99
}

const FOUR_GIGS = 4294967296;

const SIG_LOCAL_FILE_HEADER  = 0x04034b50;
const SIG_DATA_DESCRIPTOR    = 0x08074b50;
const SIG_CDIR_RECORD        = 0x02014b50;
const SIG_CDIR64_RECORD_END  = 0x06064b50;
const SIG_CDIR64_LOCATOR_END = 0x07064b50;
const SIG_CDIR_RECORD_END    = 0x06054b50;

// without the signature, which is optional
const DATA_DESCRIPTOR_SIZE   = 12;
const DATA_DESCRIPTOR64_SIZE = 20;
// padding the START state tolerates in front of a signature
const MAX_PADDING = 28;
// what it takes to tell the descriptor layouts apart: the largest one plus the signature of the record following it
const DATA_DESCRIPTOR_LOOKAHEAD = 4 + DATA_DESCRIPTOR64_SIZE + MAX_PADDING + 4;

// mirrors what the START state accepts: a known signature, possibly after some padding
function isRecordAt(data, offset) {
    for (var end = offset + MAX_PADDING; offset < end && data.readUInt16LE(offset) !== 0x4b50; offset++);

    switch (data.readUInt32LE(offset)) {
        case SIG_LOCAL_FILE_HEADER:
        case SIG_CDIR_RECORD:
        case SIG_CDIR64_RECORD_END:
        case SIG_CDIR64_LOCATOR_END:
        case SIG_CDIR_RECORD_END:
            return true;
        default:
            return false;
    }
}

// a number holds these exactly only up to 2^53
function readUInt64LE(data, offset) {
    return data.readUInt32LE(offset) + data.readUInt32LE(offset + 4) * FOUR_GIGS;
}

// An MS-DOS date and time carry no time zone, so they are taken as local time.
function dosDateTime(date, time) {
    var month = (date >> 5) & 0x0f;
    var day = date & 0x1f;
    if (month === 0 || day === 0) {
        // not a date, the archive has none
        return undefined;
    }
    return new Date(1980 + (date >> 9), month - 1, day, time >> 11, (time >> 5) & 0x3f, (time & 0x1f) * 2);
}

function UnzipStream(options) {
    if (!(this instanceof UnzipStream)) {
        return new UnzipStream(options);
    }

    stream.Transform.call(this);

    this.options = options || {};
    this.data = Buffer.alloc(0);
    this.state = states.STREAM_START;
    this.skippedBytes = 0;
    this.parsedEntity = null;
    this.outStreamInfo = {};
}

util.inherits(UnzipStream, stream.Transform);

UnzipStream.prototype.processDataChunk = function (chunk) {
    var requiredLength;

    switch (this.state) {
        case states.STREAM_START:
        case states.START:
            requiredLength = 4;
            break;
        case states.LOCAL_FILE_HEADER:
            requiredLength = 26;
            break;
        case states.LOCAL_FILE_HEADER_SUFFIX:
            requiredLength = this.parsedEntity.fileNameLength + this.parsedEntity.extraFieldLength;
            break;
        case states.DATA_DESCRIPTOR:
            requiredLength = DATA_DESCRIPTOR_LOOKAHEAD;
            break;
        case states.CENTRAL_DIRECTORY_FILE_HEADER:
            requiredLength = 42;
            break;
        case states.CENTRAL_DIRECTORY_FILE_HEADER_SUFFIX:
            requiredLength = this.parsedEntity.fileNameLength + this.parsedEntity.extraFieldLength + this.parsedEntity.fileCommentLength;
            break;
        case states.CDIR64_END:
            requiredLength = 52;
            break;
        case states.CDIR64_END_DATA_SECTOR:
            requiredLength = this.parsedEntity.centralDirectoryRecordSize - 44;
            break;
        case states.CDIR64_LOCATOR:
            requiredLength = 16;
            break;
        case states.CENTRAL_DIRECTORY_END:
            requiredLength = 18;
            break;
        case states.CENTRAL_DIRECTORY_END_COMMENT:
            requiredLength = this.parsedEntity.commentLength;
            break;
        case states.FILE_DATA:
            return 0;
        case states.FILE_DATA_END:
            return 0;
        case states.TRAILING_JUNK:
            if (this.options.debug) console.log("found", chunk.length, "bytes of TRAILING_JUNK");
            return chunk.length;
        default:
            return chunk.length;
    }

    var chunkLength = chunk.length;
    if (chunkLength < requiredLength) {
        return 0;
    }

    switch (this.state) {
        case states.STREAM_START:
        case states.START:
            var signature = chunk.readUInt32LE(0);
            switch (signature) {
                case SIG_LOCAL_FILE_HEADER:
                    this.state = states.LOCAL_FILE_HEADER;
                    break;
                case SIG_CDIR_RECORD:
                    this.state = states.CENTRAL_DIRECTORY_FILE_HEADER;
                    break;
                case SIG_CDIR64_RECORD_END:
                    this.state = states.CDIR64_END;
                    break;
                case SIG_CDIR64_LOCATOR_END:
                    this.state = states.CDIR64_LOCATOR;
                    break;
                case SIG_CDIR_RECORD_END:
                    this.state = states.CENTRAL_DIRECTORY_END;
                    break;
                default:
                    var isStreamStart = this.state === states.STREAM_START;
                    if (!isStreamStart && (signature & 0xffff) !== 0x4b50 && this.skippedBytes < 26) {
                        // we'll allow a padding of max 28 bytes
                        var remaining = signature;
                        var toSkip = 4;
                        for (var i = 1; i < 4 && remaining !== 0; i++) {
                            remaining = remaining >>> 8;
                            if ((remaining & 0xff) === 0x50) {
                                toSkip = i;
                                break;
                            }
                        }
                        this.skippedBytes += toSkip;
                        if (this.options.debug) console.log('Skipped', this.skippedBytes, 'bytes');
                        return toSkip;
                    }
                    this.state = states.ERROR;
                    var errMsg = isStreamStart ? "Not a valid zip file" : "Invalid signature in zip file";
                    if (this.options.debug) {
                        var sig = chunk.readUInt32LE(0);
                        var asString;
                        try { asString = chunk.slice(0, 4).toString(); } catch (e) {}
                        console.log("Unexpected signature in zip file: 0x" + sig.toString(16), '"' + asString + '", skipped', this.skippedBytes, 'bytes');
                    }
                    this.emit("error", new Error(errMsg));
                    return chunk.length;
            }
            this.skippedBytes = 0;
            return requiredLength;

        case states.LOCAL_FILE_HEADER:
            this.parsedEntity = this._readFile(chunk);
            this.state = states.LOCAL_FILE_HEADER_SUFFIX;

            return requiredLength;

        case states.LOCAL_FILE_HEADER_SUFFIX:
            var entry = new Entry();
            var isUtf8 = (this.parsedEntity.flags & 0x800) !== 0;
            entry.path = this._decodeString(chunk.slice(0, this.parsedEntity.fileNameLength), isUtf8);
            var extraDataBuffer = chunk.slice(this.parsedEntity.fileNameLength, this.parsedEntity.fileNameLength + this.parsedEntity.extraFieldLength);
            var extra = this._readExtraFields(extraDataBuffer);
            if (extra && extra.parsed) {
                if (extra.parsed.path && !isUtf8) {
                    entry.path = extra.parsed.path;
                }
                if (Number.isFinite(extra.parsed.uncompressedSize) && this.parsedEntity.uncompressedSize === FOUR_GIGS-1) {
                    this.parsedEntity.uncompressedSize = extra.parsed.uncompressedSize;
                }
                if (Number.isFinite(extra.parsed.compressedSize) && this.parsedEntity.compressedSize === FOUR_GIGS-1) {
                    this.parsedEntity.compressedSize = extra.parsed.compressedSize;
                }
            }
            this.parsedEntity.extra = extra.parsed || {};
            // an extra field with unix times is exact, where the archive has one
            entry.lastModified = this.parsedEntity.extra.mtime
                || dosDateTime(this.parsedEntity.lastModifiedDate, this.parsedEntity.lastModifiedTime);

            if (this.options.debug) {
                const debugObj = Object.assign({}, this.parsedEntity, {
                    path: entry.path,
                    flags: '0x' + this.parsedEntity.flags.toString(16),
                    extraFields: extra && extra.debug
                });
                console.log("decoded LOCAL_FILE_HEADER:", JSON.stringify(debugObj, null, 2));
            }
            // node throws on such a path wherever it is used, out of reach of an error handler
            var isPathValid = entry.path.indexOf('\0') === -1;
            var skipError = this._prepareOutStream(this.parsedEntity, entry, isPathValid);

            if (isPathValid) {
                this.emit("entry", entry);
            }

            this.state = states.FILE_DATA;

            // not deferred, or it could arrive after the stream has finished
            if (skipError) {
                if (this.options.onSkippedEntry) {
                    this.options.onSkippedEntry(entry, skipError);
                } else {
                    this.emit("error", skipError);
                }
            }

            return requiredLength;

        case states.DATA_DESCRIPTOR:
            // the inflater has told where the data ends, so the descriptor is found without its signature too
            var info = this.outStreamInfo;
            var zip64Mode = this.parsedEntity.extra.zip64Mode;
            // what the inflater has put out: handed on already, or still in its buffer
            var uncompressedSize = info.inflated + info.stream.readableLength;
            var descriptorSize = (chunk.readUInt32LE(0) === SIG_DATA_DESCRIPTOR && this._matchDataDescriptor(chunk, info.written, uncompressedSize, zip64Mode, 4))
                || this._matchDataDescriptor(chunk, info.written, uncompressedSize, zip64Mode, 0);
            if (!descriptorSize) {
                this.state = states.ERROR;
                this.emit("error", new Error("Invalid data descriptor in zip file"));
                return chunk.length;
            }
            this.state = states.START;

            return descriptorSize;

        case states.CENTRAL_DIRECTORY_FILE_HEADER:
            this.parsedEntity = this._readCentralDirectoryEntry(chunk);
            this.state = states.CENTRAL_DIRECTORY_FILE_HEADER_SUFFIX;

            return requiredLength;

        case states.CENTRAL_DIRECTORY_FILE_HEADER_SUFFIX:
            // got file name in chunk[0..]
            var isUtf8 = (this.parsedEntity.flags & 0x800) !== 0;
            var path = this._decodeString(chunk.slice(0, this.parsedEntity.fileNameLength), isUtf8);
            var extraDataBuffer = chunk.slice(this.parsedEntity.fileNameLength, this.parsedEntity.fileNameLength + this.parsedEntity.extraFieldLength);
            var extra = this._readExtraFields(extraDataBuffer);
            if (extra && extra.parsed && extra.parsed.path && !isUtf8) {
                path = extra.parsed.path;
            }
            this.parsedEntity.extra = extra.parsed;

            var isUnix = ((this.parsedEntity.versionMadeBy & 0xff00) >> 8) === 3;
            var unixAttrs, isSymlink;
            if (isUnix) {
                unixAttrs = this.parsedEntity.externalFileAttributes >>> 16;
                var fileType = unixAttrs >>> 12;
                isSymlink = (fileType & 0o12) === 0o12; // __S_IFLNK
            }
            if (this.options.debug) {
                const debugObj = Object.assign({}, this.parsedEntity, {
                    path: path,
                    flags: '0x' + this.parsedEntity.flags.toString(16),
                    unixAttrs: unixAttrs && '0' + unixAttrs.toString(8),
                    isSymlink: isSymlink,
                    extraFields: extra.debug,
                });
                console.log("decoded CENTRAL_DIRECTORY_FILE_HEADER:", JSON.stringify(debugObj, null, 2));
            }
            this.state = states.START;

            return requiredLength;

        case states.CDIR64_END:
            this.parsedEntity = this._readEndOfCentralDirectory64(chunk);
            if (this.options.debug) {
                console.log("decoded CDIR64_END_RECORD:", this.parsedEntity);
            }
            this.state = states.CDIR64_END_DATA_SECTOR;

            return requiredLength;

        case states.CDIR64_END_DATA_SECTOR:
            this.state = states.START;

            return requiredLength;

        case states.CDIR64_LOCATOR:
            // ignore, nothing interesting
            this.state = states.START;

            return requiredLength;

        case states.CENTRAL_DIRECTORY_END:
            this.parsedEntity = this._readEndOfCentralDirectory(chunk);
            if (this.options.debug) {
                console.log("decoded CENTRAL_DIRECTORY_END:", this.parsedEntity);
            }
            this.state = states.CENTRAL_DIRECTORY_END_COMMENT;

            return requiredLength;

        case states.CENTRAL_DIRECTORY_END_COMMENT:
            if (this.options.debug) {
                console.log("decoded CENTRAL_DIRECTORY_END_COMMENT:", chunk.slice(0, requiredLength).toString());
            }
            this.state = states.TRAILING_JUNK;

            return requiredLength;

        case states.ERROR:
            return chunk.length; // discard

        default:
            console.log("didn't handle state #", this.state, "discarding");
            return chunk.length;
    }
}

UnzipStream.prototype._prepareOutStream = function (vars, entry, isPathValid) {
    var self = this;

    var isDirectory = vars.uncompressedSize === 0 && /[\/\\]$/.test(entry.path);
    // protect against malicious zip files which want to extract to parent dirs
    entry.path = entry.path.replace(/(?<=^|[/\\]+)[.][.]+(?=[/\\]+|$)/g, ".");
    entry.type = isDirectory ? 'Directory' : 'File';
    entry.isDirectory = isDirectory;

    var fileSizeKnown = !(vars.flags & 0x08);
    if (fileSizeKnown) {
        entry.size = vars.uncompressedSize;
    }

    // the low byte is the version, some archives put the host system into the high byte
    var versionNeeded = vars.versionsNeededToExtract & 0xff;
    var isVersionSupported = versionNeeded <= 45;
    var isEncrypted = (vars.flags & 0x01) || (vars.flags & 0x40);
    var isSkipped = isEncrypted || !isVersionSupported || !isPathValid;
    var isCompressed = vars.compressionMethod > 0;
    // deflate marks its own end, so the inflater tells where the data of an entry of unknown size ends
    var selfTerminated = !fileSizeKnown && isCompressed && !isSkipped;

    this.outStreamInfo = {
        stream: null,
        limit: fileSizeKnown ? vars.compressedSize : -1,
        written: 0,
        selfTerminated: selfTerminated
    };

    if (!fileSizeKnown && !selfTerminated) {
        var pattern = Buffer.alloc(4);
        pattern.writeUInt32LE(SIG_DATA_DESCRIPTOR, 0);
        var zip64Mode = vars.extra.zip64Mode;
        var searchPattern = {
            pattern: pattern,
            requiredExtraSize: DATA_DESCRIPTOR_LOOKAHEAD - 4
        }

        var matcherStream = new MatcherStream(searchPattern, function (matchedChunk, sizeSoFar) {
            // an aborted entry is only drained
            if (self.state !== states.FILE_DATA) { return; }

            // what is stored is as long as it was to begin with, for the entries skipped here that isn't known
            var uncompressedSize = (isCompressed || isSkipped) ? undefined : sizeSoFar;
            var descriptorSize = self._matchDataDescriptor(matchedChunk, sizeSoFar, uncompressedSize, zip64Mode, 4);
            if (!descriptorSize) { return; }

            self.state = states.FILE_DATA_END;
            if (self.data.length > 0) {
                self.data = Buffer.concat([matchedChunk.slice(descriptorSize), self.data]);
            } else {
                self.data = matchedChunk.slice(descriptorSize);
            }

            return true;
        });
        this.outStreamInfo.stream = matcherStream;
    } else if (fileSizeKnown) {
        this.outStreamInfo.stream = new stream.PassThrough();
    }

    if (isSkipped) {
        var message = !isPathValid ? ("File name contains a null character: " + JSON.stringify(entry.path))
            : isEncrypted ? "Encrypted files are not supported!"
            : ("Zip version " + Math.floor(versionNeeded / 10) + "." + versionNeeded % 10 + " is not supported");

        // still handed out, but without content
        entry.skip = true;
        entry.end();

        // try to skip over this entry
        this.outStreamInfo.stream.pipe(new Entry().autodrain());
        return new Error(message);
    }

    if (isCompressed) {
        var inflater = zlib.createInflateRaw();
        var input = this.outStreamInfo.stream;
        inflater.on('error', function (err) {
            // nothing usable comes out of the inflater any more: its entry ends here, and what is still on its way in is dropped
            inflater.unpipe(entry);
            entry.end();
            if (input) {
                input.resume();
            }
            self.abort();
            self.emit('error', err);
        });
        inflater.pipe(entry);
        if (selfTerminated) {
            var info = this.outStreamInfo;
            info.stream = inflater;
            // counted to check the data descriptor against
            info.inflated = 0;
            inflater.on('data', function (chunk) {
                info.inflated += chunk.length;
            });
        } else {
            this.outStreamInfo.stream.pipe(inflater);
        }
        this.outStreamInfo.source = inflater;
    } else {
        this.outStreamInfo.stream.pipe(entry);
        this.outStreamInfo.source = this.outStreamInfo.stream;
    }
    this.outStreamInfo.entry = entry;

    if (this._drainAllEntries) {
        entry.autodrain();
    }
}

// Gives up on the archive: the entry in progress ends where it is and the rest of the input is discarded.
UnzipStream.prototype.abort = function () {
    var info = this.outStreamInfo;
    if (this.state === states.FILE_DATA && info.entry) {
        info.source.unpipe(info.entry);
        info.entry.end();
        // what was already written for it still has to go somewhere
        info.source.resume();
        info.stream.resume();
    }
    this.state = states.ERROR;
}

UnzipStream.prototype._readFile = function (data) {
    return {
        versionsNeededToExtract: data.readUInt16LE(0),
        flags: data.readUInt16LE(2),
        compressionMethod: data.readUInt16LE(4),
        lastModifiedTime: data.readUInt16LE(6),
        lastModifiedDate: data.readUInt16LE(8),
        crc32: data.readUInt32LE(10),
        compressedSize: data.readUInt32LE(14),
        uncompressedSize: data.readUInt32LE(18),
        fileNameLength: data.readUInt16LE(22),
        extraFieldLength: data.readUInt16LE(24)
    };
}

UnzipStream.prototype._readExtraFields = function (data) {
    var extra = {};
    var result = { parsed: extra };
    if (this.options.debug) {
        result.debug = [];
    }
    var index = 0;
    // a field starts with a 4 byte header
    while (index + 4 <= data.length) {
        var vars = {
            extraId: data.readUInt16LE(index),
            extraSize: data.readUInt16LE(index + 2)
        };

        index += 4;

        var fieldType = undefined;
        switch (vars.extraId) {
            case 0x0001:
                fieldType = "Zip64 extended information extra field";
                // the field holds only the sizes that don't fit into the header
                var available = Math.min(vars.extraSize, data.length - index);
                if (available >= 8) {
                    extra.uncompressedSize = readUInt64LE(data, index);
                }
                if (available >= 16) {
                    extra.compressedSize = readUInt64LE(data, index + 8);
                }
                extra.zip64Mode = true;
                break;
            case 0x000a:
                fieldType = "NTFS extra field";
                break;
            case 0x5455:
                fieldType = "extended timestamp";
                var timestampFields = data.readUInt8(index);
                var offset = 1;
                if (vars.extraSize >= offset + 4 && timestampFields & 1) {
                    extra.mtime = new Date(data.readUInt32LE(index + offset) * 1000);
                    offset += 4;
                }
                if (vars.extraSize >= offset + 4 && timestampFields & 2) {
                    extra.atime = new Date(data.readUInt32LE(index + offset) * 1000);
                    offset += 4;
                }
                if (vars.extraSize >= offset + 4 && timestampFields & 4) {
                    extra.ctime = new Date(data.readUInt32LE(index + offset) * 1000);
                }
                break;
            case 0x7075:
                fieldType = "Info-ZIP Unicode Path Extra Field";
                var fieldVer = data.readUInt8(index);
                if (fieldVer === 1) {
                    var offset = 1;
                    // TODO: should be checking this against our path buffer
                    var nameCrc32 = data.readUInt32LE(index + offset);
                    offset += 4;
                    var pathBuffer = data.slice(index + offset);
                    extra.path = pathBuffer.toString();
                }
                break;
            case 0x000d:
            case 0x5855:
                fieldType = vars.extraId === 0x000d ? "PKWARE Unix" : "Info-ZIP UNIX (type 1)";
                var offset = 0;
                if (vars.extraSize >= 8) {
                    var atime = new Date(data.readUInt32LE(index + offset) * 1000);
                    offset += 4;
                    var mtime = new Date(data.readUInt32LE(index + offset) * 1000);
                    offset += 4;
                    extra.atime = atime;
                    extra.mtime = mtime;

                    if (vars.extraSize >= 12) {
                        var uid = data.readUInt16LE(index + offset);
                        offset += 2;
                        var gid = data.readUInt16LE(index + offset);
                        offset += 2;
                        extra.uid = uid;
                        extra.gid = gid;
                    }
                }
                break;
            case 0x7855:
                fieldType = "Info-ZIP UNIX (type 2)";
                var offset = 0;
                if (vars.extraSize >= 4) {
                    var uid = data.readUInt16LE(index + offset);
                    offset += 2;
                    var gid = data.readUInt16LE(index + offset);
                    offset += 2;
                    extra.uid = uid;
                    extra.gid = gid;
                }
                break;
            case 0x7875:
                fieldType = "Info-ZIP New Unix";
                var offset = 0;
                var extraVer = data.readUInt8(index);
                offset += 1;
                if (extraVer === 1) {
                    var uidSize = data.readUInt8(index + offset);
                    offset += 1;
                    if (uidSize <= 6) {
                        extra.uid = data.readUIntLE(index + offset, uidSize);
                    }
                    offset += uidSize;

                    var gidSize = data.readUInt8(index + offset);
                    offset += 1;
                    if (gidSize <= 6) {
                        extra.gid = data.readUIntLE(index + offset, gidSize);
                    }
                }
                break;
            case 0x756e:
                fieldType = "ASi Unix";
                var offset = 0;
                if (vars.extraSize >= 14) {
                    var crc = data.readUInt32LE(index + offset);
                    offset += 4;
                    var mode = data.readUInt16LE(index + offset);
                    offset += 2;
                    var sizdev = data.readUInt32LE(index + offset);
                    offset += 4;
                    var uid = data.readUInt16LE(index + offset);
                    offset += 2;
                    var gid = data.readUInt16LE(index + offset);
                    offset += 2;
                    extra.mode = mode;
                    extra.uid = uid;
                    extra.gid = gid;
                    if (vars.extraSize > 14) {
                        var start = index + offset;
                        var end = index + vars.extraSize - 14;
                        var symlinkName = this._decodeString(data.slice(start, end));
                        extra.symlink = symlinkName;
                    }
                }
                break;
        }

        if (this.options.debug) {
            result.debug.push({
                extraId: '0x' + vars.extraId.toString(16),
                description: fieldType,
                data: data.slice(index, index + vars.extraSize).inspect()
            });
        }

        index += vars.extraSize;
    }

    return result;
}

// Returns the size of the data descriptor at the start of data, or 0 if it isn't one.
// signatureSize is 4 for a descriptor that starts with the signature and 0 for one that doesn't.
// uncompressedSize is undefined where it isn't known.
//
// The signature can also occur in file data, so the compressed size has to match and a known
// record has to follow. Streamed zip64 archives may declare zip64 only in the central directory,
// therefore the layout with 8 byte sizes is always tried.
UnzipStream.prototype._matchDataDescriptor = function (data, compressedSize, uncompressedSize, zip64Mode, signatureSize) {
    // the sizes come after the crc
    var sizeOffset = signatureSize + 4;
    var size64 = signatureSize + DATA_DESCRIPTOR64_SIZE;
    var size32 = signatureSize + DATA_DESCRIPTOR_SIZE;

    var fits64 = readUInt64LE(data, sizeOffset) === compressedSize && isRecordAt(data, size64);
    // archives with 4GiB+ files without zip64 store truncated sizes
    var fits32 = !zip64Mode && data.readUInt32LE(sizeOffset) === compressedSize % FOUR_GIGS && isRecordAt(data, size32);

    if (uncompressedSize !== undefined) {
        // the layout in which both sizes are right is the one
        if (fits64 && readUInt64LE(data, sizeOffset + 8) === uncompressedSize) {
            return size64;
        }
        if (fits32 && data.readUInt32LE(sizeOffset + 4) === uncompressedSize % FOUR_GIGS) {
            return size32;
        }
        // a descriptor with its signature and a wrong uncompressed size has always been accepted, one without is new
        if (signatureSize === 0) {
            return 0;
        }
    }

    return fits64 ? size64 : fits32 ? size32 : 0;
}

UnzipStream.prototype._readCentralDirectoryEntry = function (data) {
    return {
        versionMadeBy: data.readUInt16LE(0),
        versionsNeededToExtract: data.readUInt16LE(2),
        flags: data.readUInt16LE(4),
        compressionMethod: data.readUInt16LE(6),
        lastModifiedTime: data.readUInt16LE(8),
        lastModifiedDate: data.readUInt16LE(10),
        crc32: data.readUInt32LE(12),
        compressedSize: data.readUInt32LE(16),
        uncompressedSize: data.readUInt32LE(20),
        fileNameLength: data.readUInt16LE(24),
        extraFieldLength: data.readUInt16LE(26),
        fileCommentLength: data.readUInt16LE(28),
        diskNumber: data.readUInt16LE(30),
        internalFileAttributes: data.readUInt16LE(32),
        externalFileAttributes: data.readUInt32LE(34),
        offsetToLocalFileHeader: data.readUInt32LE(38)
    };
}

UnzipStream.prototype._readEndOfCentralDirectory64 = function (data) {
    return {
        centralDirectoryRecordSize: readUInt64LE(data, 0),
        versionMadeBy: data.readUInt16LE(8),
        versionsNeededToExtract: data.readUInt16LE(10),
        diskNumber: data.readUInt32LE(12),
        diskNumberWithCentralDirectoryStart: data.readUInt32LE(16),
        centralDirectoryEntries: readUInt64LE(data, 20),
        totalCentralDirectoryEntries: readUInt64LE(data, 28),
        sizeOfCentralDirectory: readUInt64LE(data, 36),
        offsetToStartOfCentralDirectory: readUInt64LE(data, 44)
    };
}

UnzipStream.prototype._readEndOfCentralDirectory = function (data) {
    return {
        diskNumber: data.readUInt16LE(0),
        diskStart: data.readUInt16LE(2),
        centralDirectoryEntries: data.readUInt16LE(4),
        totalCentralDirectoryEntries: data.readUInt16LE(6),
        sizeOfCentralDirectory: data.readUInt32LE(8),
        offsetToStartOfCentralDirectory: data.readUInt32LE(12),
        commentLength: data.readUInt16LE(16)
    };
}

const cp437 = '\u0000☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼ !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~⌂ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

UnzipStream.prototype._decodeString = function (buffer, isUtf8) {
    if (isUtf8) {
        return buffer.toString('utf8');
    }
    // allow passing custom decoder
    if (this.options.decodeString) {
        return this.options.decodeString(buffer);
    }
    let result = "";
    for (var i=0; i<buffer.length; i++) {
        result += cp437[buffer[i]];
    }
    return result;
}

UnzipStream.prototype._parseOrOutput = function (encoding, cb) {
    var consume;
    while ((consume = this.processDataChunk(this.data)) > 0) {
        this.data = this.data.slice(consume);
        if (this.data.length === 0) break;
    }

    if (this.state === states.FILE_DATA) {
        if (this.outStreamInfo.limit >= 0) {
            var remaining = this.outStreamInfo.limit - this.outStreamInfo.written;
            var packet;
            if (remaining < this.data.length) {
                packet = this.data.slice(0, remaining);
                this.data = this.data.slice(remaining);
            } else {
                packet = this.data;
                this.data = Buffer.alloc(0);
            }

            this.outStreamInfo.written += packet.length;
            if (this.outStreamInfo.limit === this.outStreamInfo.written) {
                this.state = states.START;

                this.outStreamInfo.stream.end(packet, encoding, cb);
            } else {
                this.outStreamInfo.stream.write(packet, encoding, cb);
            }
        } else if (this.outStreamInfo.selfTerminated) {
            var packet = this.data;
            this.data = Buffer.alloc(0);

            this.outStreamInfo.written += packet.length;
            var inflater = this.outStreamInfo.stream;
            var onWritten = () => {
                inflater.removeListener('error', onWritten);

                // the inflater leaves input unconsumed only past the end of the deflate stream
                var unconsumed = this.outStreamInfo.written - inflater.bytesWritten;
                if (this.state !== states.FILE_DATA || unconsumed === 0) {
                    return cb();
                }

                this.outStreamInfo.written = inflater.bytesWritten;
                this.data = packet.slice(packet.length - unconsumed);
                this.state = states.DATA_DESCRIPTOR;
                inflater.end(cb);
            };
            // a failed write doesn't call back
            inflater.once('error', onWritten);
            inflater.write(packet, encoding, onWritten);
        } else {
            var packet = this.data;
            this.data = Buffer.alloc(0);

            this.outStreamInfo.written += packet.length;
            var outputStream = this.outStreamInfo.stream;
            outputStream.write(packet, encoding, () => {
                if (this.state === states.FILE_DATA_END) {
                    this.state = states.START;
                    return outputStream.end(cb);
                }
                cb();
            });
        }
        // we've written to the output stream, letting that write deal with the callback
        return;
    }

    cb();
}

UnzipStream.prototype.drainAll = function () {
    this._drainAllEntries = true;
}

UnzipStream.prototype._transform = function (chunk, encoding, cb) {
    var self = this;
    if (self.data.length > 0) {
        self.data = Buffer.concat([self.data, chunk]);
    } else {
        self.data = chunk;
    }

    var startDataLength = self.data.length;
    var done = function () {
        if (self.data.length > 0 && self.data.length < startDataLength) {
            startDataLength = self.data.length;
            self._parseOrOutput(encoding, done);
            return;
        }
        cb();
    };
    self._parseOrOutput(encoding, done);
}

UnzipStream.prototype._flush = function (cb) {
    var self = this;
    if (self.data.length > 0) {
        var pending = self.data.length;
        self._parseOrOutput('buffer', function () {
            if (self.data.length >= pending) {
                // nothing more is coming to complete the record
                return cb(new Error("Stream finished in an invalid state, uncompression failed"));
            }
            if (self.data.length > 0) return setImmediate(function () { self._flush(cb); });
            cb();
        });

        return;
    }

    if (self.state === states.FILE_DATA) {
        // the input ended in the middle of an entry, which has to end as well
        self.abort();
        return cb(new Error("Stream finished in an invalid state, uncompression failed"));
    }

    setImmediate(cb);
}

module.exports = UnzipStream;
