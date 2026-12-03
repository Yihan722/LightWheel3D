import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as THREE from '../app/src/main/assets/vendor/three.module.js';

// Run the actual JS shipped in the APK, replacing only Three.js's import map.
const source=fs.readFileSync('app/src/main/assets/elastic.js','utf8');
const modulePath='app/src/main/assets/.elastic-ci-test.mjs';
fs.writeFileSync(modulePath,source.replace("from 'three'","from './vendor/three.module.js'"));
let ElasticPull;
try { ({ElasticPull}=await import(pathToFileURL(process.cwd()+'/'+modulePath))); }
finally { fs.unlinkSync(modulePath); }

const canvas={
  getBoundingClientRect(){return {left:0,top:0,width:600,height:800};},
  addEventListener(){},setPointerCapture(){},releasePointerCapture(){}
};
const camera=new THREE.PerspectiveCamera(50,600/800,.01,200);
camera.position.set(0,0,4);
camera.lookAt(0,0,0);
camera.updateProjectionMatrix();
camera.updateMatrixWorld(true);
const pointer=(point,dx=0,dy=0)=> {
  const v=point.clone().project(camera);
  return {
    clientX:(v.x+1)*300+dx,
    clientY:(1-v.y)*400+dy,
    pointerId:1,isPrimary:true,button:0,
    preventDefault(){},stopImmediatePropagation(){}
  };
};
function runPress(model,click,dragPx=50){
  const original=new Map();
  model.traverse(obj=>{if(obj.isMesh)original.set(obj,obj.geometry);});
  const tool=new ElasticPull(canvas,camera,{},()=>model,()=>{});
  tool.setEnabled(true);
  tool.press(pointer(click));
  assert.equal(tool.dragging,true,'surface press must engage');
  for(let i=0;i<1200 && tool.preparing;i++)tool.update(1/60);
  assert.equal(tool.preparing,false,'small geometry should prepare in bounded frames');
  assert.ok(tool.affected>1,'selection must cover a neighborhood');
  tool.move(pointer(click,dragPx,0));
  for(let i=0;i<24;i++) tool.update(1/60);
  assert.ok(tool.delta.length()>0,'drag must deform selected surface');
  return {tool,original};
}
function releaseAndCheck({tool,original}){
  tool.release();
  for(let i=0;i<360 && tool.isActive();i++)tool.update(1/60);
  assert.equal(tool.isActive(),false,'spring should settle and return to original');
  for(const [obj,geometry] of original){
    assert.equal(obj.geometry,geometry,'must restore original geometry object exactly');
  }
}
// Precompile shader variants at idle, not inside the pointer event.
// The mock renderer checks that compileAsync receives only one staging mesh
// with the actual scene's lighting context; it never changes source material.
const prewarmRoot=new THREE.Group();
const prewarmMesh=new THREE.Mesh(new THREE.SphereGeometry(.75,24,20),
  new THREE.MeshStandardMaterial());
prewarmRoot.add(prewarmMesh);
prewarmRoot.updateMatrixWorld(true);
const prewarmOriginalMaterial=prewarmMesh.material;
const prewarmTool=new ElasticPull(canvas,camera,{},()=>prewarmRoot,()=>{});
prewarmTool.warmup(prewarmRoot);
assert.equal(prewarmTool.directMaterials.get(prewarmMesh),undefined,
  'loading a model should not synchronously clone shader variants');
const sceneForCompile=new THREE.Scene();
sceneForCompile.add(new THREE.DirectionalLight());
const compileCalls=[];
const mockParallelRenderer={
  extensions:{get:name=>name==='KHR_parallel_shader_compile'?{}:null},
  compileAsync:(staging,cam,targetScene)=>{
    assert.equal(cam,camera);
    assert.equal(targetScene,sceneForCompile,'compile must use real scene lighting');
    assert.equal(staging.geometry,prewarmMesh.geometry);
    assert.notEqual(staging,prewarmMesh,'live model must not be replaced');
    assert.ok(staging.material!==prewarmOriginalMaterial,
      'precompiled shader variant must differ from source material');
    compileCalls.push(staging);
    return Promise.resolve();
  }
};
assert.equal(prewarmTool.advanceShaderWarmup(mockParallelRenderer,camera,sceneForCompile),true);
assert.equal(prewarmTool.advanceShaderWarmup(mockParallelRenderer,camera,sceneForCompile),false,
  'only one parallel shader compilation may be outstanding');
await Promise.resolve();await Promise.resolve();await Promise.resolve();
assert.equal(prewarmTool.shaderWarmupCompleted,1);
assert.equal(compileCalls.length,1);
assert.equal(prewarmMesh.material,prewarmOriginalMaterial,
  'compilation must not change visible model materials');
const prewarmedEntry=prewarmTool.directMaterials.get(prewarmMesh);
assert.ok(prewarmedEntry?.copies?.length===1);
prewarmTool.setFastGrab(true);prewarmTool.setEnabled(true);
prewarmTool.press(pointer(new THREE.Vector3(0,0,.75)));
for(let i=0;i<400&&prewarmTool.preparing;i++)prewarmTool.update(1/60);
assert.equal(prewarmTool.direct?.entry,prewarmedEntry,
  'first GPU grab must reuse the variant compiled while idle');
prewarmTool.abort();prewarmTool.setEnabled(false);
const prewarmCopiedMaterial=prewarmedEntry.copies[0];
prewarmTool.disposeModel(prewarmRoot);
assert.equal(prewarmTool.directMaterials.get(prewarmMesh),undefined,
  'model disposal must release precompiled material variants');
assert.ok(prewarmCopiedMaterial.isMaterial,
  'compiler should use legitimate Three.js materials');

const unsupportedTool=new ElasticPull(canvas,camera,{},()=>prewarmRoot,()=>{});
unsupportedTool.warmup(prewarmRoot);
assert.equal(unsupportedTool.advanceShaderWarmup({
  extensions:{get:()=>null},compileAsync:()=>{throw Error('must not compile synchronously');}
},camera,sceneForCompile),false);
assert.equal(unsupportedTool.shaderWarmupSupported,false,
  'missing extension must not add shader stalls to general orbit');
assert.equal(unsupportedTool.directMaterials.get(prewarmMesh),undefined,
  'unsupported GPU should not prepare shader clones');

const staleTool=new ElasticPull(canvas,camera,{},()=>prewarmRoot,()=>{});
staleTool.warmup(prewarmRoot);
let finishPrevious;
const delayedCompile={
  extensions:{get:()=>({})},
  compileAsync:()=>new Promise(resolve=>finishPrevious=resolve)
};
staleTool.advanceShaderWarmup(delayedCompile,camera,sceneForCompile);
staleTool.disposeModel(prewarmRoot);
finishPrevious();
await Promise.resolve();await Promise.resolve();await Promise.resolve();
assert.equal(staleTool.shaderWarmupCompleted,0,
  'completion of an obsolete model shader must not mutate new model state');
console.log('PASS: idle shader precompilation reuses variant, skips unsupported GPUs, and discards stale async completions');

// The native touch event must not synchronously traverse/scan any 3D model.
const handlerMesh=new THREE.Mesh(new THREE.SphereGeometry(.5,48,40),
  new THREE.MeshStandardMaterial());
handlerMesh.updateMatrixWorld(true);
const handlerTool=new ElasticPull(canvas,camera,{},()=>handlerMesh,()=>{});
handlerTool.setEnabled(true);
const originalWorldUpdate=handlerMesh.updateMatrixWorld;
const originalVertexReader=handlerMesh.getVertexPosition;
handlerMesh.updateMatrixWorld=()=>{throw new Error('pointerdown traversed scene graph');};
handlerMesh.getVertexPosition=()=>{throw new Error('pointerdown inspected vertices');};
handlerTool.press(pointer(new THREE.Vector3(0,0,.5)));
assert.equal(handlerTool.dragging,true);
assert.equal(handlerTool.preparationFrames,0,
  'first touch must return without even entering the preparation generator');
assert.equal(handlerTool.pickTrianglesTested,0,
  'first touch must not test a single triangle synchronously');
handlerTool.abort();handlerTool.setEnabled(false);
handlerMesh.updateMatrixWorld=originalWorldUpdate;
handlerMesh.getVertexPosition=originalVertexReader;
// Some Android WebViews may dispatch lostpointercapture synchronously.
// Aborting a grab must clear pointer ownership before this event fires.
const captureListeners=[];
const captureCanvas={
  ...canvas,
  addEventListener(type,callback){
    if(type==='lostpointercapture')captureListeners.push(callback);
  },
  releasePointerCapture(id){
    for(const cb of captureListeners)cb({pointerId:id});
  }
};
const captureTool=new ElasticPull(captureCanvas,camera,{},()=>handlerMesh,()=>{});
captureTool.setEnabled(true);
captureTool.press(pointer(new THREE.Vector3(0,0,.5)));
let reentrantRelease=0;
const actualRelease=captureTool.release;
captureTool.release=function(){
  reentrantRelease++;
  return actualRelease.call(this);
};
captureTool.abort();
assert.equal(reentrantRelease,0,
  'abort should not invoke release recursively through lostpointercapture');
assert.equal(captureTool.isActive(),false);
captureTool.setEnabled(false);
// The original behaviour discarded every swipe released before a dense
// surface was ready. A swipe must now finish asynchronously and visibly
// deform, without asking the user to keep a finger held for seconds.
const queuedMesh=new THREE.Mesh(
  new THREE.SphereGeometry(1,48,36),new THREE.MeshStandardMaterial());
queuedMesh.updateMatrixWorld(true);
const queuedTool=new ElasticPull(canvas,camera,{},()=>queuedMesh,()=>{});
queuedTool.setEnabled(true);
const queuedClick=new THREE.Vector3(0,0,1);
queuedTool.press(pointer(queuedClick));
queuedTool.move(pointer(queuedClick,65));
assert.equal(queuedTool.preparing,true);
queuedTool.end(pointer(queuedClick,65));
assert.equal(queuedTool.dragging,false);
assert.equal(queuedTool.pendingReleased,true);
assert.equal(queuedTool.isActive(),true,
  'a swipe released while computing must not be discarded');
let queuedFrames=0;
while(queuedTool.preparing&&queuedFrames++<2000)queuedTool.update(1/60);
assert.equal(queuedTool.preparing,false,'queued swipe should complete');
assert.ok(queuedTool.affected>0,'a queued swipe should still select a surface');
for(let i=0;i<8;i++)queuedTool.update(1/60);
assert.ok(queuedTool.delta.length()>0,'released swipe must visibly deform when ready');
for(let i=0;i<360&&queuedTool.isActive();i++)queuedTool.update(1/60);
assert.equal(queuedTool.isActive(),false,'queued swipe must spring back to source');
queuedTool.setEnabled(false);

const quickTap=new ElasticPull(canvas,camera,{},()=>queuedMesh,()=>{});
quickTap.setEnabled(true);quickTap.press(pointer(queuedClick));
quickTap.end(pointer(queuedClick,0));
assert.equal(quickTap.isActive(),false,'stationary tap must not queue costly work');
quickTap.setEnabled(false);
// Normal orbit viewing must never spend frame time building an elastic BVH.
// BVH work starts only when the user explicitly enables elastic mode; it
// pauses again when normal rotation is restored.
const orbitMesh=new THREE.Mesh(new THREE.PlaneGeometry(2,2,120,120),
  new THREE.MeshStandardMaterial({side:THREE.DoubleSide}));
orbitMesh.updateMatrixWorld(true);
const orbitControls={enabled:true,enableDamping:true,update(){}};
const orbitTool=new ElasticPull(canvas,camera,orbitControls,()=>orbitMesh,()=>{});
orbitTool.warmup(orbitMesh);
for(let i=0;i<60;i++)orbitTool.update(1/60);
assert.equal(orbitTool.indexCache.get(orbitMesh.geometry),undefined,
  'normal orbit frames must not consume idle BVH indexing CPU');
assert.ok(orbitTool.indexBuilder,'BVH generator remains available for later elastic mode');
orbitTool.setEnabled(true);
assert.equal(orbitControls.enabled,false,'elastic mode should lock orbit controls');
for(let i=0;i<3;i++)orbitTool.update(1/60);
assert.ok(orbitTool.indexCache.get(orbitMesh.geometry),
  'enabling elastic mode should allow BVH index construction');
const covered=orbitTool.indexCache.get(orbitMesh.geometry).covered;
orbitTool.setEnabled(false);
assert.equal(orbitControls.enabled,true,'ordinary orbit controls must be restored');
for(let i=0;i<60;i++)orbitTool.update(1/60);
assert.equal(orbitTool.indexCache.get(orbitMesh.geometry).covered,covered,
  'BVH must pause immediately on returning to normal view mode');
orbitTool.setEnabled(true);
for(let i=0;i<5000&&orbitTool.indexBuilder;i++)orbitTool.update(1/60);
assert.equal(orbitTool.indexBuilder,null,
  'paused spatial-index construction must resume when elastic is reenabled');
orbitTool.setEnabled(false);

// Visibility, render drawRange, camera layer and per-group material side
// must agree with what the renderer actually shows.
const hiddenMesh=new THREE.Mesh(new THREE.SphereGeometry(.7,14,12),
  new THREE.MeshStandardMaterial());
const hiddenGroup=new THREE.Group();hiddenGroup.add(hiddenMesh);
hiddenGroup.visible=false;hiddenGroup.updateMatrixWorld(true);
const hiddenTool=new ElasticPull(canvas,camera,{},()=>hiddenGroup,()=>{});
hiddenTool.setEnabled(true);
hiddenTool.press(pointer(new THREE.Vector3(0,0,.7)));
for(let i=0;i<240&&hiddenTool.preparing;i++)hiddenTool.update(1/60);
assert.equal(hiddenTool.affected,0,'parent-hidden meshes must not be pickable');
assert.equal(hiddenTool.hitReady,false);
hiddenTool.setEnabled(false);

const groupGeometry=new THREE.PlaneGeometry(2,2,12,12);
groupGeometry.clearGroups();
groupGeometry.addGroup(0,3,0);
groupGeometry.addGroup(3,3,1);
const grouped=new THREE.Mesh(groupGeometry,[
  new THREE.MeshStandardMaterial({side:THREE.BackSide}),
  new THREE.MeshStandardMaterial({side:THREE.DoubleSide})
]);
grouped.updateMatrixWorld(true);
const faceCenter=face=>{
  const triangle=[0,1,2].map(i=>groupGeometry.index.getX(face*3+i));
  const p=groupGeometry.getAttribute('position');
  return triangle.reduce((sum,id)=>sum.add(new THREE.Vector3().fromBufferAttribute(p,id)),
    new THREE.Vector3()).multiplyScalar(1/3);
};
const groupTool=new ElasticPull(canvas,camera,{},()=>grouped,()=>{});
groupTool.setEnabled(true);
groupTool.press(pointer(faceCenter(0)));
for(let i=0;i<240&&groupTool.preparing;i++)groupTool.update(1/60);
assert.equal(groupTool.hitReady,false,
  'BackSide material group must reject a front-face ray');
groupTool.press(pointer(faceCenter(1)));
for(let i=0;i<240&&groupTool.preparing;i++)groupTool.update(1/60);
assert.equal(groupTool.hitReady,true,
  'second DoubleSide material group must accept a front-face ray');
groupTool.abort();groupTool.setEnabled(false);

groupGeometry.setDrawRange(3,3);
const drawTool=new ElasticPull(canvas,camera,{},()=>grouped,()=>{});
drawTool.setEnabled(true);
drawTool.press(pointer(faceCenter(0)));
for(let i=0;i<240&&drawTool.preparing;i++)drawTool.update(1/60);
assert.equal(drawTool.hitReady,false,
  'triangles outside geometry.drawRange must not be picked');
drawTool.setEnabled(false);

const layerTool=new ElasticPull(canvas,camera,{},()=>grouped,()=>{});
grouped.layers.set(1); // current camera draws only default layer 0
layerTool.setEnabled(true);
layerTool.press(pointer(faceCenter(1)));
for(let i=0;i<240&&layerTool.preparing;i++)layerTool.update(1/60);
assert.equal(layerTool.hitReady,false,'off-camera-layer meshes must not be picked');
layerTool.setEnabled(false);
grouped.layers.set(0);
groupGeometry.setDrawRange(0,Infinity);

// A cold grab must not wait until unrelated large meshes finish
// generating their spatial index. Partial BVH + progressive remainder is
// safer for first-touch latency.
const coldScene=new THREE.Group();
const irrelevant=new THREE.Mesh(new THREE.PlaneGeometry(25,25,256,256),
  new THREE.MeshStandardMaterial());
irrelevant.position.set(500,500,500);
irrelevant.geometry.computeBoundingSphere();
const relevant=new THREE.Mesh(new THREE.SphereGeometry(1,14,12),
  new THREE.MeshStandardMaterial());
coldScene.add(irrelevant,relevant);
coldScene.updateMatrixWorld(true);
const earlyTool=new ElasticPull(canvas,camera,{},()=>coldScene,()=>{});
earlyTool.warmup(coldScene);earlyTool.setEnabled(true);
earlyTool.press(pointer(new THREE.Vector3(0,0,1)));
for(let i=0;i<250&&!earlyTool.hitReady&&earlyTool.preparing;i++)
  earlyTool.update(1/60);
assert.equal(earlyTool.hitReady,true,'relevant small mesh must be picked before unrelated BVH completes');
assert.ok(earlyTool.indexBuilder,'first hit must not await full unrelated index');
earlyTool.abort();earlyTool.setEnabled(false);

// Test A: connected sphere + a separate, spatially close eye/ornament.
const sphere=new THREE.Mesh(new THREE.SphereGeometry(1,64,48),new THREE.MeshStandardMaterial());
const eye=new THREE.Mesh(new THREE.SphereGeometry(.10,12,10),new THREE.MeshStandardMaterial());
eye.position.set(-.16,0,.96);
const character=new THREE.Group();
character.add(sphere,eye);
character.updateMatrixWorld(true);
const grab=new THREE.Vector3(-.44,0,Math.sqrt(1-.44**2));
const cheek=runPress(character,grab,46);
assert.ok(cheek.tool.parts.every(p=>p.mesh===sphere),
  'unattached eye/ornament must not be selected merely by proximity');
assert.ok(cheek.tool.brushRadius<.5,
  'view-scaled contact should remain local on a face');
assert.ok(cheek.tool.controlGroups>0,'the sparse surface needs valid controls');
assert.equal(cheek.tool.controlCellSize,0,
  'sparse surfaces must remain unclustered rather than forced into coarse blobs');
assert.ok(cheek.tool.parts.every(p=>!p.gpu),
  'small deforming patches should use safe CPU fallback');
assert.ok(cheek.tool.lastPreparationTiming?.totalMs>=0,
  'first-contact phase timing must be recorded for diagnostics');
releaseAndCheck(cheek);
cheek.tool.press(pointer(grab));
for(let i=0;i<1200&&cheek.tool.preparing;i++)cheek.tool.update(1/60);
assert.equal(cheek.tool.preparing,false,'repeat hit should complete');
assert.equal(cheek.tool.patchCacheHits,1,
  'repeated static patch must reuse its geodesic influence weights');
assert.ok(cheek.tool.affected>0);
releaseAndCheck(cheek);

// Fast mode now performs analytically weighted GPU deformation. No vertex
// index/weight array is prepared or uploaded for a directly grabbable mesh.
const fastTool=new ElasticPull(canvas,camera,{},()=>character,()=>{});
fastTool.setFastGrab(true);fastTool.setEnabled(true);
const fastOriginalGeometry=sphere.geometry;
const fastOriginalMaterial=sphere.material;
sphere.geometry.computeBoundingSphere();
const fastVertexReader=sphere.getVertexPosition;
sphere.getVertexPosition=()=>{throw new Error('fast brush may not read per-vertex positions');};
fastTool.press(pointer(grab));
let fastFrames=0;
while(fastTool.preparing&&fastFrames++<600)fastTool.update(1/60);
assert.equal(fastTool.preparing,false,'analytic GPU brush should be ready');
assert.ok(fastTool.direct&&fastTool.direct.mesh===sphere,
  'fast mode should target only the exact touched mesh');
assert.equal(fastTool.parts.length,0,
  'GPU direct brush must not enumerate or clone CPU candidate vertices');
assert.equal(fastTool.workerRuns,0,'analytic GPU brush must skip surface graph Worker');
assert.equal(fastTool.controlGroups,0,'analytic brush has no geodesic controls');
assert.equal(eye.material.isMeshStandardMaterial,true,'separate eye material stays intact');
assert.equal(sphere.geometry,fastOriginalGeometry,'GPU direct brush reuses source geometry');
const directShader={uniforms:{},
  vertexShader:'#include <common>\n#include <skinning_vertex>\n#include <project_vertex>'};
fastTool.direct.entry.copies[0].onBeforeCompile(directShader,{});
assert.match(directShader.vertexShader,/directWeight/,
  'direct brush weight must be computed in the vertex shader');
assert.match(directShader.vertexShader,/smoothstep\(0\.38,1\.0,directDistance\)/,
  'GPU falloff must be smooth and limited to the chosen radius');
assert.equal(directShader.uniforms.uDirectRadiusWorld,
  fastTool.direct.entry.uniforms.uDirectRadiusWorld);
assert.equal(fastTool.direct.entry.uniforms.uDirectWorldMode.value,1,
  'exact hit must refine the provisional screen brush to world space');
fastTool.move(pointer(grab,42));
for(let i=0;i<20;i++)fastTool.update(1/60);
assert.ok(fastTool.delta.length()>0,'fast mode must visibly drag');
assert.ok(fastTool.direct.entry.uniforms.uDirectOffset.value.length()>0,
  'per-frame drag must arrive at shader offset uniform');
const shaderCache=fastTool.direct.entry.copies[0];
fastTool.abort();fastTool.setEnabled(false);
assert.equal(sphere.material,fastOriginalMaterial,'fast material must restore exactly');
assert.equal(sphere.geometry,fastOriginalGeometry,'source geometry must remain unmodified');
assert.equal(fastTool.directMaterials.get(sphere).copies[0],shaderCache,
  'direct shader material should remain cached across repeated grabs');
sphere.getVertexPosition=fastVertexReader;

// Provisional mode should respond visually while exact ray picking remains
// unfinished. Surface weight selection itself never scans source vertices.
const previewMesh=new THREE.Mesh(new THREE.SphereGeometry(1,140,98),
  new THREE.MeshStandardMaterial({side:THREE.DoubleSide}));
previewMesh.geometry.computeBoundingSphere();
previewMesh.updateMatrixWorld(true);
const previewMaterial=previewMesh.material;
const previewTool=new ElasticPull(canvas,camera,{},()=>previewMesh,()=>{});
previewTool.setFastGrab(true);previewTool.setEnabled(true);
previewTool.press(pointer(new THREE.Vector3(0,0,1)));
previewTool.move(pointer(new THREE.Vector3(0,0,1),60));
let provisional=false;
for(let i=0;i<8&&previewTool.preparing;i++){
  previewTool.update(1/60);
  if(previewTool.direct&&!previewTool.hitReady){provisional=true;break;}
}
assert.ok(provisional,'GPU preview must activate before progressive triangle raycast finishes');
assert.equal(previewTool.direct.entry.uniforms.uDirectWorldMode.value,0,
  'provisional brush should use screen coordinates');
// The preview spring advances as soon as the provisional shader is installed.
assert.ok(previewTool.direct.entry.uniforms.uDirectOffset.value.length()>0,
  'provisional GPU preview must follow pointer before full hit testing');
assert.equal(previewTool.preparing,true,
  'release regression must test a gesture before ray refinement finishes');
previewTool.end(pointer(new THREE.Vector3(0,0,1),60));
assert.equal(previewTool.preparing,false,
  'released fast gesture should stop expensive exact-ray work immediately');
assert.equal(previewTool.pendingReleased,true,
  'released provisional GPU drag should remain briefly visible before springback');
for(let i=0;i<240&&previewTool.isActive();i++)previewTool.update(1/60);
assert.equal(previewTool.isActive(),false,
  'released provisional GPU drag should restore its shader material automatically');
previewTool.setEnabled(false);
assert.equal(previewMesh.material,previewMaterial,'release must restore source material');

// Test B: two separately imported adjacent mesh objects, with an EXACT shared seam.
const left=new THREE.Mesh(new THREE.PlaneGeometry(1,2,10,20).toNonIndexed(),new THREE.MeshStandardMaterial());
const right=new THREE.Mesh(new THREE.PlaneGeometry(1,2,10,20).toNonIndexed(),new THREE.MeshStandardMaterial());
left.position.x=-.5;right.position.x=.5;
const stitched=new THREE.Group();stitched.add(left,right);
stitched.updateMatrixWorld(true);
const bridge=runPress(stitched,new THREE.Vector3(-.08,0,0),48);
assert.ok(bridge.tool.parts.some(p=>p.mesh===left),'clicked mesh should deform');
assert.ok(bridge.tool.parts.some(p=>p.mesh===right),
  'separately imported, edge-stitched mesh should follow the grab');
releaseAndCheck(bridge);

// Test C: add a remote, oversized object; local brush size is unchanged.
const baselineGroup=new THREE.Group();
baselineGroup.add(new THREE.Mesh(new THREE.SphereGeometry(1,32,24),new THREE.MeshStandardMaterial()));
baselineGroup.updateMatrixWorld(true);
const baseline=new ElasticPull(canvas,camera,{},()=>baselineGroup,()=>{});
baseline.setEnabled(true);baseline.press(pointer(grab));
assert.equal(baseline.dragging,true);
for(let i=0;i<600&&!baseline.hitReady;i++)baseline.update(1/60);
assert.equal(baseline.hitReady,true,'ray intersection should be available after frame-sliced work');
const baselineRadius=baseline.brushRadius;baseline.abort();
const far=new THREE.Mesh(new THREE.BoxGeometry(100,100,100),new THREE.MeshStandardMaterial());
far.position.set(1000,1000,1000);
baselineGroup.add(far);baselineGroup.updateMatrixWorld(true);
baseline.press(pointer(grab));
assert.equal(baseline.dragging,true);
for(let i=0;i<600&&!baseline.hitReady;i++)baseline.update(1/60);
assert.equal(baseline.hitReady,true);
assert.ok(Math.abs(baseline.brushRadius-baselineRadius)<1e-5,
  'irrelevant model size must not expand local deformation brush');
baseline.abort();

// Test D: a second touch during spring-back must immediately start a new pull.
// OrbitControls must never receive canvas touches while elastic mode is enabled.
const touchControls={enabled:true,enableDamping:true,update(){}};
const touchTool=new ElasticPull(canvas,camera,touchControls,()=>character,()=>{});
touchTool.setEnabled(true);
assert.equal(touchControls.enabled,false,'orbit is disabled for the whole elastic mode');
let consumed=0;
function touchAt(position,dx=0) {
  const e=pointer(position,dx,0);
  e.preventDefault=()=>{consumed++;};
  return e;
}
touchTool.press(touchAt(grab));
for(let i=0;i<1200 && touchTool.preparing;i++)touchTool.update(1/60);
assert.equal(touchTool.dragging,true);
touchTool.move(touchAt(grab,40));
for(let i=0;i<16;i++)touchTool.update(1/60);
touchTool.end(touchAt(grab,40));
assert.equal(touchTool.dragging,false);
assert.equal(touchTool.isActive(),true,'previous patch should be springing back');
touchTool.press(touchAt(grab));
assert.equal(touchTool.dragging,true,'immediate retouch must engage, not orbit');
assert.equal(touchControls.enabled,false,'orbit stays disabled during retouch');
touchTool.end(touchAt(grab));
touchTool.setEnabled(false);
assert.equal(touchControls.enabled,true,'orbit is restored on exiting elastic mode');
assert.ok(consumed>=4,'all elastic gestures should be consumed');

// Test E: bounded default regression, plus optional 331K-vertex stress mode.
// ELASTIC_STRESS=1 runs the original large workload when explicitly requested.
const STRESS=process.env.ELASTIC_STRESS==='1';
const DIVISIONS=STRESS?575:255;
const VERTICES=(DIVISIONS+1)*(DIVISIONS+1);
const TRIANGLES=2*DIVISIONS*DIVISIONS;
const dense=new THREE.Mesh(
  new THREE.PlaneGeometry(2.5,2.5,DIVISIONS,DIVISIONS),
  new THREE.MeshStandardMaterial({side:THREE.DoubleSide})
);
dense.updateMatrixWorld(true);
const denseTool=new ElasticPull(canvas,camera,touchControls,()=>dense,()=>{});
denseTool.setEnabled(true);
denseTool.setRadius(.80);
const center=new THREE.Vector3(0,0,0);
denseTool.press(touchAt(center));
assert.equal(denseTool.dragging,true,'dense touch should be accepted');
assert.equal(denseTool.preparing,true,'dense preparation should yield to the UI');
let frames=0;
while(denseTool.preparing&&frames<5000){
  denseTool.update(1/60);
  frames++;
}
assert.equal(denseTool.preparing,false,'dense preparation must finish');
assert.ok(denseTool.affected>(STRESS?45000:7000),'must support a large connected patch');
assert.ok(denseTool.controlCellSize>0,'high-density geometry must use adaptive coarsening');
assert.ok(denseTool.rawControlNodes>denseTool.controlGroups,
  'many original surface nodes should share each coarse control');
assert.ok(denseTool.controlGroups>0&&denseTool.controlGroups<=4096,
  'adaptive control-node count must remain within the fixed 4096 budget');
assert.ok(denseTool.verticesPerControl>(STRESS?10:2),
  'dense geometry should share each control between many fine vertices');
assert.ok(denseTool.parts.length>0 && denseTool.parts.some(p=>p.gpu),
  'dense patches should be dispatched to GPU rather than rewriting full position buffers');
const gpuPart=denseTool.parts.find(p=>p.gpu);
assert.equal(gpuPart.mesh.geometry.getAttribute('position'),
  gpuPart.originalGeometry.getAttribute('position'),
  'GPU path must reuse original positions, without cloning them');
assert.ok(gpuPart.mesh.geometry.getAttribute('elasticWeight').count===VERTICES,
  'GPU weights must cover every vertex of the original mesh');
assert.ok(gpuPart.mesh.geometry.getAttribute('elasticWeight').array.some(v=>v>0),
  'GPU brush has nonzero weights for affected vertices');
assert.notEqual(gpuPart.oldMaterial,dense.material,
  'GPU pull must temporarily use a separate shader material');
assert.equal(gpuPart.mesh.material,gpuPart.newMaterials[0],
  'GPU mesh should use the new elastic shader variant');
const shader={
  uniforms:{},
  vertexShader:'#include <common>\\n#include <begin_vertex>\\n#include <morphtarget_vertex>\\n#include <skinning_vertex>\\n#include <project_vertex>'
    .replaceAll('\\n','\n')
};
gpuPart.newMaterials[0].onBeforeCompile(shader,{});
assert.match(shader.vertexShader,/attribute float elasticWeight;/,
  'shader must declare per-vertex weights');
assert.match(shader.vertexShader,/transformed\.xyz \+= elasticWeight \* uElasticDelta;/,
  'shader must apply world drag after skinning');
assert.equal(shader.uniforms.uElasticDelta,gpuPart.gpuUniform,
  'shader material must share live drag uniform');
denseTool.move(touchAt(center,44));
for(let i=0;i<180;i++)denseTool.update(1/60);
assert.ok(denseTool.delta.length()>0,'dense mesh patch must deform');
assert.ok(gpuPart.gpuUniform.value.lengthSq()>0,
  'per-frame elastic movement should reach the GPU uniform');
const firstShader=gpuPart.newMaterials[0];
denseTool.abort();
assert.equal(denseTool.isActive(),false);
assert.equal(dense.material,gpuPart.oldMaterial,
  'source material should be restored when the pull finishes');
const gpuCache=denseTool.gpuMaterials.get(dense);
assert.ok(gpuCache,'GPU geometry/materials should remain cached between grabs');
assert.ok(gpuCache.attribute.updateRanges.length>0,
  'GPU weight upload should declare bounded update ranges');
assert.ok(gpuCache.attribute.updateRanges.every(r=>r.start>=0&&r.count>0
  &&r.start+r.count<=VERTICES),
  'all GPU update ranges must stay inside original vertex buffer');
assert.equal(gpuCache.copies[0],firstShader,'same shader variant should be reused');
assert.equal(gpuCache.geometry,gpuPart.workingGeometry,
  'GPU weight buffer should be retained without disposing shared position attributes');
assert.equal(dense.geometry.getAttribute('position').count,VERTICES,
  'dense geometry must be preserved');
denseTool.disposeModel(dense);
assert.equal(denseTool.gpuMaterials.get(dense),undefined,
  'GPU cache should be discarded when the original model is removed');
denseTool.setEnabled(false);

// Dense ShaderMaterial cannot use the standard GPU shader injection.
// Its CPU fallback must copy positions incrementally without mutating source
// buffers, and must avoid cloning the entire normal buffer on contact.
const cpuFallbackGeometry=new THREE.PlaneGeometry(2,2,127,127);
const cpuSourcePositions=cpuFallbackGeometry.getAttribute('position');
const cpuNormals=cpuFallbackGeometry.getAttribute('normal');
const cpuBaseline=cpuSourcePositions.array.slice();
const cpuFallbackMesh=new THREE.Mesh(cpuFallbackGeometry,new THREE.ShaderMaterial({
  side:THREE.DoubleSide,
  vertexShader:'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
  fragmentShader:'void main(){gl_FragColor=vec4(1.0);}'
}));
cpuFallbackMesh.updateMatrixWorld(true);
const cpuFallbackTool=new ElasticPull(canvas,camera,{},()=>cpuFallbackMesh,()=>{});
cpuFallbackTool.setFastGrab(true);cpuFallbackTool.setEnabled(true);
cpuFallbackTool.press(touchAt(new THREE.Vector3(0,0,0)));
let cpuFallbackFrames=0;
while(cpuFallbackTool.preparing&&cpuFallbackFrames++<3000)
  cpuFallbackTool.update(1/60);
assert.equal(cpuFallbackTool.preparing,false,'CPU fallback should complete within bounded work');
assert.ok(cpuFallbackTool.parts.length&&cpuFallbackTool.parts.every(p=>!p.gpu),
  'custom shader materials must not be replaced by a standard GPU variant');
const cpuPart=cpuFallbackTool.parts[0];
assert.equal(cpuPart.working.usage,THREE.DynamicDrawUsage,
  'editable CPU buffer should use dynamic GPU upload usage');
assert.notEqual(cpuPart.working.array,cpuSourcePositions.array,
  'CPU fallback should use an independent working position buffer');
assert.equal(cpuPart.workingGeometry.getAttribute('normal'),cpuNormals,
  'large CPU fallback should share untouched normals instead of cloning them');
cpuFallbackTool.move(touchAt(new THREE.Vector3(0,0,0),35));
for(let i=0;i<30;i++)cpuFallbackTool.update(1/60);
assert.deepEqual(cpuSourcePositions.array,cpuBaseline,
  'CPU editing must never modify the source geometry');
cpuFallbackTool.abort();cpuFallbackTool.setEnabled(false);
assert.equal(cpuFallbackMesh.geometry,cpuFallbackGeometry,
  'CPU fallback must restore original source geometry exactly');

// Test F: the former blocking Three.js recursive raycast must never be used.
// Pointerdown should only run a tiny time-bounded slice of the picker.
// In the background, a triangle-chunk index is built incrementally and reused.
let oldRaycast=dense.raycast;
dense.raycast=()=>{throw new Error('Blocking Mesh.raycast on pointerdown is forbidden');};
const coldTool=new ElasticPull(canvas,camera,touchControls,()=>dense,()=>{});
coldTool.setEnabled(true);
const coldStart=performance.now();
coldTool.press(touchAt(center));
const coldPressMs=performance.now()-coldStart;
assert.equal(coldTool.dragging,true);
assert.ok(coldPressMs<250,'first pointerdown must not block a full 660K-triangle scan ('+coldPressMs+'ms)');
for(let i=0;i<5000&&coldTool.preparing;i++)coldTool.update(1/60);
assert.equal(coldTool.preparing,false,'progressive cold picker should finish');
assert.ok(coldTool.pickTrianglesTested>0,'progressive picker must actually inspect triangles');
coldTool.abort();coldTool.setEnabled(false);

const indexedTool=new ElasticPull(canvas,camera,touchControls,()=>dense,()=>{});
indexedTool.warmup(dense);
indexedTool.setEnabled(true);
let idleFrames=0;
while(indexedTool.indexBuilder&&idleFrames<6000){
  indexedTool.update(1/60);idleFrames++;
}
assert.equal(indexedTool.indexBuilder,null,'idle spatial index must eventually complete');
const chunks=indexedTool.indexCache.get(dense.geometry);
assert.ok(chunks&&chunks.complete&&chunks.covered===TRIANGLES,
  'every original face must be covered by a retained AABB chunk');
assert.ok(chunks.tree&&chunks.tree.box.isBox3,
  'idle indexing must build the hierarchical chunk BVH');
assert.ok(chunks.tree.children&&chunks.tree.children.length<=8,
  'BVH fanout should be bounded for fast localized ray traversal');
indexedTool.setEnabled(true);
indexedTool.setRadius(.80);
indexedTool.press(touchAt(center));
for(let i=0;i<5000&&indexedTool.preparing;i++)indexedTool.update(1/60);
assert.equal(indexedTool.preparing,false,'indexed picker and connected patch should prepare');
assert.ok(indexedTool.affected>0);
assert.ok(indexedTool.pickTrianglesTested<10000,
  'indexed hit testing should inspect only nearby triangle chunks, not the full dense mesh');
assert.ok(indexedTool.parts.some(part=>
  indexedTool.indexCache.get(part.originalGeometry)?.tree===chunks.tree),
  'original source geometry must retain its cached hierarchy while GPU pull uses a temporary geometry');
indexedTool.move(touchAt(center,40));
for(let i=0;i<24;i++)indexedTool.update(1/60);
assert.ok(indexedTool.delta.length()>0,'indexed picker must still allow actual deformation');
indexedTool.abort();indexedTool.setEnabled(false);
dense.raycast=oldRaycast;

// Test G: skinned mesh broadphase must follow the actual bone pose.
// A static bind-pose BVH cannot be used once the skeleton moves.
const rigGeometry=new THREE.PlaneGeometry(2,2,64,64);
const rigCount=rigGeometry.attributes.position.count;
const skinIDs=new Uint16Array(rigCount*4);
const skinWeights=new Float32Array(rigCount*4);
for(let v=0;v<rigCount;v++)skinWeights[v*4]=1;
rigGeometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(skinIDs,4));
rigGeometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(skinWeights,4));
const rigBone=new THREE.Bone();
const rig=new THREE.SkinnedMesh(rigGeometry,
  new THREE.MeshStandardMaterial({side:THREE.DoubleSide}));
rig.add(rigBone);
rig.bind(new THREE.Skeleton([rigBone]));
rig.updateMatrixWorld(true);
rig.skeleton.update();
const rigTool=new ElasticPull(canvas,camera,touchControls,()=>rig,()=>{});
rigTool.warmup(rig);
rigTool.setEnabled(true);
let rigWarmup=0;
while(rigTool.indexBuilder&&rigWarmup++<1000)rigTool.update(1/60);
assert.equal(rigTool.indexBuilder,null,'skinned mesh index must complete incrementally');
assert.ok(rigTool.indexCache.get(rig.geometry)?.withBones,
  'indexed skin must retain per-chunk contributing bones');
rigTool.setEnabled(true);
rigTool.press(touchAt(center));
for(let i=0;i<800 && rigTool.preparing;i++)rigTool.update(1/60);
assert.equal(rigTool.preparing,false,'skinned mesh must be selectable');
assert.ok(rigTool.affected>0,'bind-pose skin must have a pullable region');
assert.equal(rigTool.poseIndexBuilds,1,'first pose must build one conservative index');
rigTool.abort();
rigTool.press(touchAt(center));
for(let i=0;i<800 && rigTool.preparing;i++)rigTool.update(1/60);
assert.ok(rigTool.affected>0);
assert.equal(rigTool.poseIndexBuilds,1,
  'second grab without a changed skeleton must reuse the same pose index');
rigTool.abort();
rigBone.position.x=.60;
rig.updateMatrixWorld(true);
rig.skeleton.update();
const movedPoint=new THREE.Vector3(.60,0,0);
rigTool.press(touchAt(movedPoint));
for(let i=0;i<800 && rigTool.preparing;i++)rigTool.update(1/60);
assert.equal(rigTool.preparing,false,'moved bone patch should remain selectable');
assert.ok(rigTool.affected>0,'skinned pick must follow the moved bone geometry');
assert.equal(rigTool.poseIndexBuilds,2,
  'changed bone matrices must invalidate and rebuild pose bounds');
assert.ok(rigTool.pickTrianglesTested<rigGeometry.index.count/3,
  'bone-pose chunk bounds must skip triangles away from the hit');
rigTool.abort();
// A large bone translation can move the real mesh entirely outside its
// source geometry.boundingSphere. The bind sphere must never cull it.
rigGeometry.computeBoundingSphere();
rigBone.position.x=2.5;
rig.updateMatrixWorld(true);rig.skeleton.update();
camera.position.set(2.5,0,4);
camera.lookAt(new THREE.Vector3(2.5,0,0));
camera.updateMatrixWorld(true);
const remoteSkinPoint=new THREE.Vector3(2.5,0,0);
rigTool.press(touchAt(remoteSkinPoint));
for(let i=0;i<1200&&rigTool.preparing;i++)rigTool.update(1/60);
assert.equal(rigTool.preparing,false,'far-moved skin must prepare');
assert.ok(rigTool.affected>0,
  'bind-pose sphere must not reject a bone-moved visible mesh');
rigTool.abort();rigTool.setEnabled(false);
camera.position.set(0,0,4);
camera.lookAt(0,0,0);camera.updateMatrixWorld(true);

// The provisional screen-space brush should also work for skinned models
// without doing any expensive bone-posed bound calculation in pointerdown.
rigBone.position.x=0;
rig.updateMatrixWorld(true);rig.skeleton.update();
rig.geometry.computeBoundingSphere();
const rigPreview=new ElasticPull(canvas,camera,{},()=>rig,()=>{});
rigPreview.setFastGrab(true);rigPreview.setEnabled(true);
rigPreview.press(touchAt(new THREE.Vector3(0,0,0)));
rigPreview.move(touchAt(new THREE.Vector3(0,0,0),45));
for(let i=0;i<8&&!rigPreview.direct;i++)rigPreview.update(1/60);
assert.ok(rigPreview.direct&&rigPreview.direct.mesh===rig,
  'skinned model should support a provisional shader brush using cached bounds');
assert.ok(rigPreview.previewUsed>0,
  'skinned preview should avoid waiting for the full bone-aware exact hit');
rigPreview.abort();rigPreview.setEnabled(false);
// Test H: the main-thread generator actually hands graph work to a Worker,
// and aborting during a pending Worker operation must terminate it.
const workerState={created:0,terminated:0,posted:0};
class BlockingMockWorker {
  constructor(url,options){
    assert.match(String(url),/elastic-worker\.js$/);
    assert.equal(options.type,'module');
    workerState.created++;
  }
  postMessage(data,transfers){
    workerState.posted++;
    assert.ok(data.payload.positions instanceof Float64Array);
    assert.equal(transfers.length,6,'all graph arrays should be transferred');
  }
  terminate(){workerState.terminated++;}
}
const previousWorker=globalThis.Worker;
globalThis.Worker=BlockingMockWorker;
try{
  const pendingTool=new ElasticPull(canvas,camera,touchControls,()=>sphere,()=>{});
  pendingTool.setEnabled(true);
  const waitingPoint=new THREE.Vector3(0,0,1);
  pendingTool.press(pointer(waitingPoint));
  for(let i=0;i<1800 && !pendingTool.workerJob && pendingTool.preparing;i++){
    pendingTool.update(1/60);
  }
  assert.ok(pendingTool.workerJob,'worker graph solving must be reached');
  assert.equal(pendingTool.workerRuns,1);
  pendingTool.abort();
  assert.equal(workerState.created,1);
  assert.equal(workerState.posted,1);
  assert.equal(workerState.terminated,1,'aborted worker must be terminated');
  assert.equal(pendingTool.workerCanceled,1);
  assert.equal(pendingTool.isActive(),false);
  pendingTool.setEnabled(false);
}finally{
  if(previousWorker===undefined)delete globalThis.Worker;
  else globalThis.Worker=previousWorker;
}
console.log('PASS: browser Worker graph dispatch and cancellation of stale touch work');

console.log('PASS: skinned conservative chunk bounds, repeated pose cache, movement-sensitive reindexing ('+rigTool.poseIndexBuilds+' pose builds)');

console.log('PASS: progressive cold ray picking ('+Math.round(coldPressMs)+'ms initial handler), '+chunks.chunks.length+' cached triangle groups, '+indexedTool.pickTrianglesTested+' triangles checked on indexed grab, '+idleFrames+' idle indexing frames');
console.log('PASS: connected surfaces, separated eye, rapid touches, '+VERTICES+' vertices, GPU/CPU fallback checks, <=4096 adaptive controls ('+frames+' preparation frames; stress='+STRESS+')');
