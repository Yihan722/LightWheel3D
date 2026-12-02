import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { solveSurfaceGraph, solveSurfaceGraphSteps } from '../app/src/main/assets/elastic-solve.js';

function sample(){
  // Node 4 is spatially close to the clicked surface but disconnected.
  const positions=new Float64Array([
    0,0,0, .1,0,0, .2,0,0, .3,0,0, .1,0,.001
  ]);
  return {
    positions,parts:new Int32Array([0,0,0,0,1]),
    edgeA:new Int32Array([0,1,2]),edgeB:new Int32Array([1,2,3]),
    edgeCost:new Float64Array([.1,.1,.1]),
    startIds:new Int32Array([0,1]),origin:[0,0,0],radius:.4
  };
}
const expected=solveSurfaceGraph(sample());
// When Web Workers are unavailable, the same solver must yield back to
// requestAnimationFrame instead of processing the entire graph synchronously.
const fallback=solveSurfaceGraphSteps(sample());
assert.equal(fallback.next().done,false,
  'main-thread fallback must yield before finishing even a small graph');
let fallbackResult;
for(let i=0;i<1000;i++){
  const step=fallback.next();
  if(step.done){fallbackResult=step.value;break;}
}
assert.ok(fallbackResult,'cooperative fallback should complete');
assert.deepEqual(Array.from(fallbackResult.weights),Array.from(expected.weights),
  'cooperative fallback must match dedicated Worker output');

assert.equal(expected.weights[4],0,'detached surface must not receive any pull');
assert.ok(expected.weights[0]>expected.weights[3],
  'contact centre must influence more than the outer boundary');
const worker=new Worker(new URL('./elastic-worker-node.mjs',import.meta.url));
try{
  const input=sample();
  const result=await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('Worker response timeout')),10000);
    worker.once('message',message=>{clearTimeout(timeout);resolve(message);});
    worker.once('error',error=>{clearTimeout(timeout);reject(error);});
    worker.postMessage({id:1,payload:input},[
      input.positions.buffer,input.parts.buffer,input.edgeA.buffer,
      input.edgeB.buffer,input.edgeCost.buffer,input.startIds.buffer
    ]);
    assert.equal(input.positions.byteLength,0,
      'large graph buffers must transfer without a redundant copy');
  });
  assert.equal(result.id,1);
  assert.ok(result.result?.weights instanceof Float32Array,
    'Worker response should transfer typed weight results');
  assert.deepEqual(Array.from(result.result.weights),Array.from(expected.weights));
  assert.equal(result.result.controlGroups,expected.controlGroups);
  assert.equal(result.result.affected,expected.affected);
  console.log('PASS: real Node worker executes APK solver, zero-copy input, identical disconnected-surface-safe weights');
}finally{await worker.terminate();}
