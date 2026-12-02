import { solveSurfaceGraph } from './elastic-solve.js';

// A single in-flight task per Worker. The owner terminates this Worker when
// the pointer is released or the model is replaced; stale computations can
// never be applied to the next model.
self.onmessage=(event)=>{
  const {id,payload}=event.data||{};
  try{
    const result=solveSurfaceGraph(payload);
    self.postMessage({id,result},[result.weights.buffer]);
  }catch(error){
    self.postMessage({id,error:String(error?.message||error)});
  }
};
