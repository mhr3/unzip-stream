var Transform = require('stream').Transform;
var util = require('util');
var UnzipStream = require('./unzip-stream');

function ParserStream(opts) {
    if (!(this instanceof ParserStream)) {
        return new ParserStream(opts);
    }

    var transformOpts = opts || {};
    // 'close' is emitted once no more input is coming
    Transform.call(this, { readableObjectMode: true, emitClose: false });

    this.opts = opts || {};
    this.unzipStream = new UnzipStream(this.opts);
    this.hadError = false;
    this.closeEmitted = false;

    var self = this;
    this.unzipStream.on('entry', function(entry) {
        self.push(entry);
    });
    this.unzipStream.on('error', function(error) {
        self.hadError = true;
        self.emit('error', error);
    });
    // a piped source unpipes on 'error', so no more input is coming
    this.on('unpipe', function() {
        if (self.hadError) {
            self.unzipStream.abort();
            self._closeOnce();
        }
    });
}

util.inherits(ParserStream, Transform);

ParserStream.prototype._transform = function (chunk, encoding, cb) {
    this.unzipStream.write(chunk, encoding, cb);
}

ParserStream.prototype._flush = function (cb) {
    var self = this;
    var flushed = false;

    var done = function() {
        if (flushed) return;
        flushed = true;
        self._closeOnce();
        cb();
    }

    // input that ends where it shouldn't gives an 'error' instead
    this.unzipStream.once('error', done);
    this.unzipStream.once('flushed', done);
    this.unzipStream.end();
}

ParserStream.prototype._closeOnce = function () {
    if (this.closeEmitted) return;
    this.closeEmitted = true;

    var self = this;
    process.nextTick(function() { self.emit('close'); });
}

ParserStream.prototype.on = function(eventName, fn) {
    if (eventName === 'entry') {
        return Transform.prototype.on.call(this, 'data', fn);
    }
    return Transform.prototype.on.call(this, eventName, fn);
}

ParserStream.prototype.drainAll = function () {
    this.unzipStream.drainAll();
    return this.pipe(new Transform({ objectMode: true, transform: function (d, e, cb) { cb(); } }));
}

module.exports = ParserStream;
