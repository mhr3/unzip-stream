'use strict';

// Runs each test file in a process of its own, one after the other, and shows the output of those that fail.
// Files to run can be given as arguments, the default is every file in the test directory.

var childProcess = require('child_process');
var fs = require('fs');
var path = require('path');

// a file that takes longer is stuck
var TIMEOUT = 60000;

var testDir = path.join(__dirname, '..');
var files = process.argv.slice(2);
if (files.length === 0) {
  files = fs.readdirSync(testDir).filter(function (name) {
    return /\.js$/.test(name);
  }).sort().map(function (name) {
    return path.join(testDir, name);
  });
}

var failed = 0;

function run(index) {
  if (index === files.length) {
    console.log('\n# ' + (files.length - failed) + ' of ' + files.length + ' test files passed');
    process.exitCode = failed > 0 ? 1 : 0;
    return;
  }

  var name = path.relative(process.cwd(), files[index]);
  var output = [];
  var timedOut = false;
  var started = Date.now();

  var child = childProcess.spawn(process.execPath, [files[index]], { stdio: ['ignore', 'pipe', 'pipe'] });
  var timer = setTimeout(function () {
    timedOut = true;
    child.kill('SIGKILL');
  }, TIMEOUT);

  child.stdout.on('data', function (chunk) {
    output.push(chunk);
  });
  child.stderr.on('data', function (chunk) {
    output.push(chunk);
  });
  child.on('close', function (code) {
    clearTimeout(timer);

    if (code === 0) {
      console.log('ok ' + name + ' (' + (Date.now() - started) + ' ms)');
    } else {
      failed++;
      console.log('not ok ' + name + (timedOut ? ' (timed out)' : ''));
      console.log(Buffer.concat(output).toString().replace(/^/gm, '    '));
    }
    run(index + 1);
  });
}

run(0);
