// A worker of the bulk walker: lists the folders it is sent, a batch at a
// time, and answers with one listing per folder (see bulk.js). Started with
// `check` instead, it runs the self-check once and answers true or false.

import { readdirSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { makeLister, selfCheck } from './bulk.js';

const list = makeLister();
const { check, dev } = workerData;
if (check) {
  parentPort.postMessage(selfCheck(list, check.dir, check.calls, check.entries ?? readdirSync(check.dir).length));
} else {
  parentPort.on('message', (paths) => parentPort.postMessage(paths.map((p) => list(p, dev))));
}
