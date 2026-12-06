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

    // 'close' is emitted once no more input is coming and the entries are written
    Transform.call(this, { emitClose: false });

    this.opts = opts || {};
    this.unzipStream = new UnzipStream(this.opts);
    this.unfinishedEntries = 0;
    this.activeEntries = 0;
    this.queuedEntries = [];
    this.resumeInput = null;
    this.hadError = false;
    this.inputDone = false;
    this.afterInput = null;
    this.closeEmitted = false;
    this.createdDirectories = {};

    var self = this;
    this.unzipStream.on('entry', this._processEntry.bind(this));
    this.unzipStream.on('error', function(error) {
        self._emitError(error);
    });
    // a piped source unpipes on 'error', so no more input is coming
    this.on('unpipe', function() {
        if (self.hadError) {
            self.unzipStream.abort();
            self._inputEnded();
        }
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
    var flushed = false;

    var done = function() {
        if (flushed) return;
        flushed = true;
        self._inputEnded(cb);
    }

    // input that ends where it shouldn't gives an 'error' instead
    this.unzipStream.once('error', done);
    this.unzipStream.once('flushed', done);
    this.unzipStream.end();
}

Extract.prototype._inputEnded = function (afterInput) {
    this.inputDone = true;
    if (afterInput) {
        this.afterInput = afterInput;
    }
    this._closeWhenDone();
}

Extract.prototype._closeWhenDone = function () {
    if (!this.inputDone || this.unfinishedEntries > 0) return;

    if (!this.closeEmitted) {
        var self = this;
        this.closeEmitted = true;
        process.nextTick(function() { self.emit('close'); });
    }
    if (this.afterInput) {
        var afterInput = this.afterInput;
        this.afterInput = null;
        afterInput();
    }
}

Extract.prototype._emitError = function (error) {
    this.hadError = true;
    this.emit('error', error);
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
        var finished = false;

        // older node versions emit no 'close' when the file can't be opened
        var finish = function() {
            if (finished) return;
            finished = true;
            self._entryFinished();
        }

        pipedStream.on('close', finish);
        pipedStream.on('error', function (error) {
            self._emitError(error);
            // the rest of the entry has nowhere to go
            entry.resume();
            finish();
        });
        entry.pipe(pipedStream);
    }

    if (this.createdDirectories[directory] || directory === '.') {
        return writeFileFn();
    }

    // FIXME: calls to mkdir can still be duplicated
    fs.mkdir(directory, { recursive: true }, function(err) {
        if (err) {
            self._emitError(err);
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

    this._closeWhenDone();
}

module.exports = Extract;