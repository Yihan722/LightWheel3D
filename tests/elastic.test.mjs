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
releaseAndCheck(cheek);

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
assert.equal(baseline.dragging,true);const baselineRadius=baseline.brushRadius;baseline.abort();
const far=new THREE.Mesh(new THREE.BoxGeometry(100,100,100),new THREE.MeshStandardMaterial());
far.position.set(1000,1000,1000);
baselineGroup.add(far);baselineGroup.updateMatrixWorld(true);
baseline.press(pointer(grab));
assert.equal(baseline.dragging,true);
assert.ok(Math.abs(baseline.brushRadius-baselineRadius)<1e-5,
  'irrelevant model size must not expand local deformation brush');
baseline.abort();

console.log('PASS: local surface brush, detached eye protection, UV seam welding, cross-mesh boundary continuity, spring restoration, large model independence');
