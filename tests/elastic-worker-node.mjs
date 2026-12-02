import { parentPort } from 'node:worker_threads';
// Emulate the browser Worker postMessage API while importing the exact
// worker script packaged inside the Android APK.
globalThis.self={onmessage:null,postMessage:(data,transfers)=>parentPort.postMessage(data,transfers)};
await import('../app/src/main/assets/elastic-worker.js');
parentPort.on('message',data=>self.onmessage?.({data}));
