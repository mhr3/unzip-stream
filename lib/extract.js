var fs = require('fs');
var path = require('path');
var util = require('util');
var Transform = require('stream').Transform;
var UnzipStream = require('./unzip-stream');

// Files written at a time. Entries beyond that wait their turn, their data held in stream buffers.
const MAX_OPEN_FILES = 16;

function Extract (opts) {
    if (!(this instanceof Extract))
    return new Extract(opts);

    // 'close' is emitted by _flush, once the entries are written
    Transform.call(this, { emitClose: false });

    this.opts = opts || {};
    this.unzipStream = new UnzipStream(this.opts);
    this.unfinishedEntries = 0;
    this.activeEntries = 0;
    this.queuedEntries = [];
    this.resumeInput = null;
    this.afterFlushWait = false;
    this.createdDirectories = {};

    var self = this;
    this.unzipStream.on('entry', this._processEntry.bind(this));
    this.unzipStream.on('error', function(error) {
        self.emit('error', error);
    });
}

util.inherits(Extract, Transform);

Extract.prototype._transform = function (chunk, encoding, cb) {
    var self = this;
    this.unzipStream.write(chunk, encoding, function (err) {
        // take no more input while entries are waiting to be written
        if (err || self.queuedEntries.length === 0) {
            return cb(err);
        }
        self.resumeInput = cb;
    });
}

Extract.prototype._flush = function (cb) {
    var self = this;

    var allDone = function() {
        process.nextTick(function() { self.emit('close'); });
        cb();
    }

    this.unzipStream.end(function() {
        if (self.unfinishedEntries > 0) {
            self.afterFlushWait = true;
            return self.on('await-finished', allDone);
        }
        allDone();
    });
}

Extract.prototype._processEntry = function (entry) {
    // can't be extracted, the parser has reported why
    if (entry.skip) {
        return;
    }

    this.unfinishedEntries++;

    if (this.activeEntries < MAX_OPEN_FILES) {
        this._extractEntry(entry);
    } else {
        this.queuedEntries.push(entry);
    }
}

Extract.prototype._extractEntry = function (entry) {
    var self = this;
    var destPath = path.join(this.opts.path, entry.path);
    var directory = entry.isDirectory ? destPath : path.dirname(destPath);

    this.activeEntries++;

    var writeFileFn = function() {
        var pipedStream = fs.createWriteStream(destPath);

        pipedStream.on('close', function() {
            self._entryFinished();
        });
        pipedStream.on('error', function (error) {
            self.emit('error', error);
        });
        entry.pipe(pipedStream);
    }

    if (this.createdDirectories[directory] || directory === '.') {
        return writeFileFn();
    }

    // FIXME: calls to mkdir can still be duplicated
    fs.mkdir(directory, { recursive: true }, function(err) {
        if (err) {
            self.emit('error', err);
            entry.autodrain();
            return self._entryFinished();
        }

        self.createdDirectories[directory] = true;

        if (entry.isDirectory) {
            return self._entryFinished();
        }

        writeFileFn();
    });
}

Extract.prototype._entryFinished = function () {
    this.activeEntries--;
    this.unfinishedEntries--;

    if (this.queuedEntries.length > 0) {
        this._extractEntry(this.queuedEntries.shift());
    }
    if (this.queuedEntries.length === 0 && this.resumeInput) {
        var resumeInput = this.resumeInput;
        this.resumeInput = null;
        resumeInput();
    }

    this._notifyAwaiter();
}

Extract.prototype._notifyAwaiter = function() {
    if (this.afterFlushWait && this.unfinishedEntries === 0) {
        this.emit('await-finished');
        this.afterFlushWait = false;
    }
}

module.exports = Extract;