// Temporary elastic surface pulling: the source model is never overwritten.
// Influence is based on world-space proximity, spanning nearby mesh objects.
// This is a visual inspection tool, not a soft-body physical simulation.
import * as THREE from 'three';
import { solveSurfaceGraphSteps } from './elastic-solve.js';

/**
 * Surface-space selection for the soft grab.
 * Weld duplicated UV-seam vertices *within* each mesh, walk triangle edges
 * rather than through empty space, and bridge two different mesh objects
 * only across a genuinely shared, aligned boundary edge.
 */
function* buildSurfacePatch(parts, hit, origin, radius, solve){
  const q=Math.max(1e-7,radius*0.001);
  const xyzKey=p=>[Math.round(p.x/q),Math.round(p.y/q),Math.round(p.z/q)].join(',');
  const nodes=[];
  const addNode=(pos,key,part)=>{
    const n={pos:pos.clone(),key,part,neighbors:new Map(),distance:Infinity};
    nodes.push(n);return nodes.length-1;
  };
  const link=(a,b,weight)=>{
    if(a===undefined||b===undefined||a===b)return;
    if(!(weight>=0)||!Number.isFinite(weight))return;
    const aa=nodes[a].neighbors,bb=nodes[b].neighbors;
    aa.set(b,Math.min(weight,aa.get(b)??Infinity));
    bb.set(a,Math.min(weight,bb.get(a)??Infinity));
  };
  const seamEdges=new Map();
  let totalTriangles=0;
  for(let partId=0;partId<parts.length;partId++){
    const part=parts[partId];
    const mesh=part.mesh;
    const index=part.workingGeometry.index;
    const positions=part.workingGeometry.getAttribute('position');
    const nVertices=positions.count;
    const localWeld=new Map(),nodeByIndex=new Map();
    part.surfaceIds=nodeByIndex;
    const tmp=new THREE.Vector3();
    let scannedVertices=0;
    const vertexBatch=part.mesh.isSkinnedMesh?64:256;
    for(const item of part.selected){
      if((++scannedVertices % vertexBatch)===0) yield;
      mesh.getVertexPosition(item.i,tmp);
      tmp.applyMatrix4(mesh.matrixWorld);
      const key=xyzKey(tmp);
      let nodeId=localWeld.get(key);
      if(nodeId===undefined){
        nodeId=addNode(tmp,key,partId);
        localWeld.set(key,nodeId);
      }
      nodeByIndex.set(item.i,nodeId);
    }
    const edges=new Map();
    const faceCount=index?Math.floor(index.count/3):Math.floor(nVertices/3);
    // AABB chunk pruning avoids walking hundreds of thousands of unrelated
    // triangles after the idle-built broadphase has become available.
    const ranges=nearbyIndexedRanges(part,origin,radius);
    for(const [first,last] of ranges){
      totalTriangles+=last-first;
      for(let f=first;f<last;f++){
        if((f % 128)===0)yield;
        const a=index?index.getX(f*3):f*3;
        const b=index?index.getX(f*3+1):f*3+1;
        const c=index?index.getX(f*3+2):f*3+2;
        const ids=[nodeByIndex.get(a),nodeByIndex.get(b),nodeByIndex.get(c)];
        for(const [i,j] of [[0,1],[1,2],[2,0]]){
          const na=ids[i],nb=ids[j];
          if(na===undefined||nb===undefined||na===nb)continue;
          const pa=nodes[na].pos,pb=nodes[nb].pos;
          link(na,nb,pa.distanceTo(pb));
          const low=Math.min(na,nb),high=Math.max(na,nb);
          const localKey=low+':'+high;
          const prev=edges.get(localKey);
          if(prev){prev.count++;continue;}
          edges.set(localKey,{a:na,b:nb,count:1});
        }
      }
    }
    // A boundary edge is an edge belonging to only one triangle after
    // within-mesh UV-seam welding.
    let edgeProcessed=0;
    for(const edge of edges.values()){
      if((++edgeProcessed%128)===0)yield;
      if(edge.count!==1)continue;
      const a=nodes[edge.a],b=nodes[edge.b];
      const seamKey=a.key<b.key?a.key+'|'+b.key:b.key+'|'+a.key;
      const list=seamEdges.get(seamKey)||[];
      list.push({partId,a:edge.a,b:edge.b});
      seamEdges.set(seamKey,list);
    }
  }
  let seamCount=0;
  for(const group of seamEdges.values()){
    if((++seamCount % 32)===0) yield;
    if(group.length<2)continue;
    for(let i=0;i<group.length;i++){
      for(let j=i+1;j<group.length;j++){
        if((j%32)===0)yield;
        const a=group[i],b=group[j];
        if(a.partId===b.partId)continue;
        // Both endpoints must match, never merely lie close to another shell.
        const a0=nodes[a.a],a1=nodes[a.b],b0=nodes[b.a],b1=nodes[b.b];
        const mapA=a0.key===b0.key?[a.a,a.b]:a0.key===b1.key?[a.b,a.a]:null;
        if(!mapA)continue;
        // Require similar surface normals at both sides of the join.
        const na=_averageSelectedNormal(parts[a.partId],a.a,a.b,nodes);
        const nb=_averageSelectedNormal(parts[b.partId],b.a,b.b,nodes);
        if(na&&nb&&na.dot(nb)<0.65)continue;
        if(a0.key===b0.key){link(a.a,b.a,0);link(a.b,b.b,0);}
        else{link(a.a,b.b,0);link(a.b,b.a,0);}
      }
    }
  }
  // Transfer only the surface graph to the worker; original Three.js
  // meshes, textures and attributes stay owned by the render thread.
  const startPart=parts.find(p=>p.mesh===hit.object);
  if(!startPart)return 0;
  const startIds=[hit.face.a,hit.face.b,hit.face.c]
    .map(i=>startPart.surfaceIds.get(i)).filter(i=>i!==undefined);
  if(!startIds.length)return 0;
  const positions=new Float64Array(nodes.length*3);
  const partIds=new Int32Array(nodes.length);
  const edgeFrom=[],edgeTo=[],edgeWeights=[];
  for(let i=0;i<nodes.length;i++){
    if((i%256)===0)yield;
    const node=nodes[i];
    positions[i*3]=node.pos.x;
    positions[i*3+1]=node.pos.y;
    positions[i*3+2]=node.pos.z;
    partIds[i]=node.part;
    for(const [j,length] of node.neighbors){
      if(j<=i)continue;
      edgeFrom.push(i);edgeTo.push(j);edgeWeights.push(length);
    }
  }
  // Avoid a large synchronous .from() conversion right before the
  // Worker handoff. Populate transferable typed arrays in budgeted slices.
  const edgeA=new Int32Array(edgeFrom.length),edgeB=new Int32Array(edgeFrom.length);
  const edgeCost=new Float64Array(edgeFrom.length);
  for(let i=0;i<edgeFrom.length;i++){
    edgeA[i]=edgeFrom[i];edgeB[i]=edgeTo[i];edgeCost[i]=edgeWeights[i];
    if((i%512)===0)yield;
  }
  const graph={
    positions,parts:partIds,edgeA,edgeB,edgeCost,
    startIds:Int32Array.from(new Set(startIds)),
    origin:[origin.x,origin.y,origin.z],radius
  };
  const result=yield* solve(graph);
  if(!result)return 0;
  let affected=0;
  for(const part of parts){
    const kept=[];
    let checked=0;
    for(const item of part.selected){
      if((++checked%1024)===0)yield;
      const nodeId=part.surfaceIds.get(item.i);
      item.weight=nodeId===undefined?0:result.weights[nodeId];
      if(item.weight>.0001)kept.push(item);
    }
    part.selected=kept;
    affected+=kept.length;
    delete part.surfaceIds;
  }
  parts.controlGroups=result.controlGroups;
  parts.controlCellSize=result.cellSize;
  parts.rawControlNodes=result.rawCount;
  parts.verticesPerControl=affected/Math.max(1,result.controlGroups);

  return affected;
}
function _averageSelectedNormal(part,idA,idB,nodes){
  // Keep boundary bridging conservative; a missing normal permits joining
  // only because coincident full edges already provide a strong constraint.
  const geometry=part.workingGeometry;
  const normal=geometry.getAttribute('normal');
  if(!normal)return null;
  const key1=nodes[idA].key,key2=nodes[idB].key;
  const n=new THREE.Vector3(),t=new THREE.Vector3();
  let count=0;
  const normalMatrix=new THREE.Matrix3().getNormalMatrix(part.mesh.matrixWorld);
  for(const item of part.selected){
    const index=part.surfaceIds.get(item.i);
    if(index===undefined)continue;
    const k=nodes[index].key;
    if(k!==key1&&k!==key2)continue;
    t.fromBufferAttribute(normal,item.i).applyMatrix3(normalMatrix).normalize();
    n.add(t);count++;
    if(count>=8)break;
  }
  return count?n.normalize():null;
}

// Re-use UVs, index and morph targets; duplicate only the data that changes.
// This avoids duplicating every texture attribute of large imported models.
function editableGeometry(source,position,cloneNormals=true){
  const geometry=new THREE.BufferGeometry();
  if(source.index)geometry.setIndex(source.index);
  for(const [key,attribute] of Object.entries(source.attributes)){
    geometry.setAttribute(key,key==='position'?position:
      key==='normal'&&cloneNormals?attribute.clone():attribute);
  }
  geometry.morphAttributes=source.morphAttributes;
  geometry.morphTargetsRelative=source.morphTargetsRelative;
  geometry.drawRange.start=source.drawRange.start;
  geometry.drawRange.count=source.drawRange.count;
  for(const group of source.groups)geometry.addGroup(group.start,group.count,group.materialIndex);
  if(source.boundingBox)geometry.boundingBox=source.boundingBox.clone();
  if(source.boundingSphere)geometry.boundingSphere=source.boundingSphere.clone();
  return geometry;
}

// Progressive CPU broadphase. Each static mesh keeps small local-space
// bounding boxes for groups of triangles. Building is spread across frames;
// picks still work while an index is incomplete by scanning the remaining tail.
function triangleVertices(geometry,face,a,b,c,outIds=null) {
  const ids=geometry.index;
  const p=geometry.getAttribute('position');
  const i0=ids?ids.getX(face*3):face*3;
  const i1=ids?ids.getX(face*3+1):face*3+1;
  const i2=ids?ids.getX(face*3+2):face*3+2;
  a.fromBufferAttribute(p,i0);b.fromBufferAttribute(p,i1);c.fromBufferAttribute(p,i2);
  if(outIds){outIds[0]=i0;outIds[1]=i1;outIds[2]=i2;}
}
function isStaticSurface(mesh){
  return mesh.isMesh && !mesh.isSkinnedMesh &&
    !mesh.geometry?.morphAttributes?.position?.length;
}
function visibleInScene(node){
  for(let current=node;current;current=current.parent){
    if(!current.visible)return false;
  }
  return true;
}
function isIndexedSkin(mesh){
  const geo=mesh.geometry;
  return mesh.isSkinnedMesh && mesh.skeleton?.bones?.length>0 &&
    geo?.attributes?.skinIndex && geo?.attributes?.skinWeight &&
    !geo?.morphAttributes?.position?.length;
}
function isIndexableSurface(mesh){
  return isStaticSurface(mesh)||isIndexedSkin(mesh);
}
// Conservative bone-local bounds for each source triangle chunk.
// A skinned vertex is a nonnegative weighted sum of its contributing bone
// transforms, so a union of each participating bone's transformed source
// bounding box contains the skinned result, without inspecting every vertex.
function* buildSkinnedPoseIndex(mesh,base){
  mesh.updateMatrixWorld(true);
  mesh.skeleton.update();
  const boneMatrices=mesh.skeleton.boneMatrices;
  const result={chunks:[],covered:base.covered,complete:false,tree:null};
  const bone=new THREE.Matrix4(),work=new THREE.Matrix4();
  const bound=new THREE.Box3();
  let k=0;
  for(const chunk of base.chunks){
    const box=new THREE.Box3().makeEmpty();
    for(const boneId of chunk.bones||[]){
      bone.fromArray(boneMatrices,boneId*16);
      work.copy(mesh.bindMatrixInverse).multiply(bone).multiply(mesh.bindMatrix);
      bound.copy(chunk.box).applyMatrix4(work);
      box.union(bound);
    }
    // Missing or degenerate weights fall back to the whole-mesh scan:
    // never silently discard triangles because of an uncertain bound.
    // Vertices with zero/invalid skin weights may remain at bind position.
    // Including that box avoids false negatives on irregular imported rigs.
    box.union(chunk.box);
    result.chunks.push({start:chunk.start,end:chunk.end,box});
    yield;
  }
  yield* buildChunkHierarchy(result);
  result.complete=true;
  return result;
}
// Build a multi-level conservative spatial hierarchy over the 384-triangle
// leaf groups. Construct incrementally after the model is visible; unlike
// an all-at-once BVH build, no single construction frame does unbounded work.
function* buildChunkHierarchy(index){
  let layer=index.chunks.map(chunk=>({box:chunk.box,chunk,children:null}));
  while(layer.length>1){
    const next=[];
    for(let i=0;i<layer.length;i+=8){
      const children=layer.slice(i,i+8);
      const bounds=new THREE.Box3().makeEmpty();
      for(const child of children)bounds.union(child.box);
      next.push({box:bounds,children,chunk:null});
      if((i%256)===0)yield;
    }
    layer=next;
  }
  index.tree=layer[0]||null;
}
function* visitChunkTree(index,intersects){
  // Generator form allows early traversal/limited allocation for queries.
  // All emitted leaves are guaranteed conservative (no missed triangles).
  if(!index.tree){
    for(const chunk of index.chunks)if(intersects(chunk.box))yield chunk;
    return;
  }
  const stack=[index.tree];
  while(stack.length){
    const node=stack.pop();
    if(!intersects(node.box))continue;
    if(node.chunk){yield node.chunk;continue;}
    for(let i=node.children.length-1;i>=0;i--)stack.push(node.children[i]);
  }
}
function nearbyIndexedRanges(part,point,radius){
  const index=part.chunkIndex;
  const geometry=part.originalGeometry||part.workingGeometry;
  const count=geometry.index?Math.floor(geometry.index.count/3):
    Math.floor(geometry.getAttribute('position').count/3);
  if(!index)return [[0,count]];
  const inverse=part.mesh.matrixWorld.clone().invert();
  const localPoint=point.clone().applyMatrix4(inverse);
  // An operator-norm upper bound prevents missing nearby surfaces under
  // nonuniform scale, rotation or shear; identity transforms stay exact.
  const e=inverse.elements;
  const maxCol=Math.max(
    Math.abs(e[0])+Math.abs(e[1])+Math.abs(e[2]),
    Math.abs(e[4])+Math.abs(e[5])+Math.abs(e[6]),
    Math.abs(e[8])+Math.abs(e[9])+Math.abs(e[10]));
  const maxRow=Math.max(
    Math.abs(e[0])+Math.abs(e[4])+Math.abs(e[8]),
    Math.abs(e[1])+Math.abs(e[5])+Math.abs(e[9]),
    Math.abs(e[2])+Math.abs(e[6])+Math.abs(e[10]));
  const localRadius=radius*Math.sqrt(maxCol*maxRow);
  const result=[];
  for(const chunk of visitChunkTree(index,box=>box.distanceToPoint(localPoint)<=localRadius)){
    result.push([chunk.start,chunk.end]);
  }
  if(index.covered<count)result.push([index.covered,count]);
  return result;
}


// Fast GPU path: the source position/normal/UV buffers stay unchanged.
// Only a single scalar influence attribute is uploaded once per grab.
// Screen-space spring motion becomes one vec3 uniform per frame.
// Three.js BufferAttribute supports partial bufferSubData uploads through
// addUpdateRange(). Group edited vertices into small contiguous ranges,
// avoiding full-size GPU weight uploads for repeated local grabs.
function* markWeightUpdateRanges(attribute,oldIndices,newItems,total){
  if(typeof attribute.clearUpdateRanges!=='function' ||
     typeof attribute.addUpdateRange!=='function'){
    attribute.needsUpdate=true;
    return;
  }
  attribute.clearUpdateRanges();
  const bucketSize=256,changed=new Set();
  let k=0;
  for(const i of oldIndices){
    changed.add(Math.floor(i/bucketSize));
    if((++k%2048)===0)yield;
  }
  for(const item of newItems){
    changed.add(Math.floor(item.i/bucketSize));
    if((++k%2048)===0)yield;
  }
  const buckets=[...changed].sort((a,b)=>a-b);
  if(!buckets.length)return;
  const ranges=[];
  let begin=buckets[0],end=begin;
  for(let i=1;i<buckets.length;i++){
    if(buckets[i]<=end+1){end=buckets[i];continue;}
    ranges.push([begin*bucketSize,Math.min(total,(end+1)*bucketSize)-begin*bucketSize]);
    begin=end=buckets[i];
  }
  ranges.push([begin*bucketSize,Math.min(total,(end+1)*bucketSize)-begin*bucketSize]);
  const changedCount=ranges.reduce((n,r)=>n+r[1],0);
  // Keep GL submission overhead bounded; if the update spans most of
  // the buffer, one full upload is cheaper than many tiny ranges.
  if(ranges.length>24||changedCount>total*.68){
    attribute.addUpdateRange(0,total);
  }else{
    for(const [start,count] of ranges)attribute.addUpdateRange(start,count);
  }
  attribute.needsUpdate=true;
}
function supportsGpuPull(mesh){
  const materials=Array.isArray(mesh.material)?mesh.material:[mesh.material];
  return materials.length>0 && materials.every(mat=>
    mat && mat.isMaterial &&
    !mat.isShaderMaterial && !mat.isRawShaderMaterial &&
    !mat.isMeshToonMaterial && !mat.isMeshMatcapMaterial &&
    (mat.isMeshStandardMaterial || mat.isMeshPhysicalMaterial ||
     mat.isMeshPhongMaterial || mat.isMeshLambertMaterial ||
     mat.isMeshBasicMaterial || mat.isMeshNormalMaterial));
}
function addGpuElasticShader(material,deltaUniform){
  const copy=material.clone();
  const before=copy.onBeforeCompile;
  const oldKey=copy.customProgramCacheKey;
  copy.onBeforeCompile=function(shader,renderer){
    if(typeof before==='function')before.call(this,shader,renderer);
    if(!shader.vertexShader.includes('#include <skinning_vertex>') ||
       !shader.vertexShader.includes('#include <common>'))return;
    shader.uniforms.uElasticDelta=deltaUniform;
    shader.vertexShader=shader.vertexShader.replace('#include <common>',
      '#include <common>\nattribute float elasticWeight;\nuniform vec3 uElasticDelta;');
    shader.vertexShader=shader.vertexShader.replace('#include <skinning_vertex>',
      '#include <skinning_vertex>\ntransformed.xyz += elasticWeight * uElasticDelta;');
  };
  copy.customProgramCacheKey=function(){
    return (typeof oldKey==='function'?oldKey.call(this):'')+'|elastic-weight-v1';
  };
  copy.needsUpdate=true;
  return copy;
}


// Vertex shader evaluates influence from the untouched original position.
// No per-vertex weights, CPU scans, uploaded attributes, or geometry copies
// are required. A provisional screen-space brush is refined to a world-space
// brush once the progressive exact ray test completes.
function addDirectBrushShader(material,uniforms){
  const copy=material.clone();
  const before=copy.onBeforeCompile;
  const oldKey=copy.customProgramCacheKey;
  copy.onBeforeCompile=function(shader,renderer){
    if(typeof before==='function')before.call(this,shader,renderer);
    if(!shader.vertexShader.includes('#include <common>')||
       !shader.vertexShader.includes('#include <skinning_vertex>'))return;
    Object.assign(shader.uniforms,uniforms);
    shader.vertexShader=shader.vertexShader.replace('#include <common>',
      '#include <common>\n'+
      'uniform vec2 uDirectPointNdc;\n'+
      'uniform vec2 uDirectViewport;\n'+
      'uniform float uDirectRadiusPx;\n'+
      'uniform float uDirectRadiusWorld;\n'+
      'uniform float uDirectWorldMode;\n'+
      'uniform vec3 uDirectHitWorld;\n'+
      'uniform vec3 uDirectOffset;\n');
    shader.vertexShader=shader.vertexShader.replace('#include <skinning_vertex>',
      '#include <skinning_vertex>\n'+
      'vec4 directClip = projectionMatrix * modelViewMatrix * vec4(transformed,1.0);\n'+
      'vec2 directPixels = (directClip.xy / max(1e-5,directClip.w) - uDirectPointNdc) * uDirectViewport * 0.5;\n'+
      'float directScreen = length(directPixels);\n'+
      'float directWorld = length((modelMatrix * vec4(transformed,1.0)).xyz - uDirectHitWorld);\n'+
      'float directDistance = mix(directScreen / max(uDirectRadiusPx,1.0), directWorld / max(uDirectRadiusWorld,1e-7), uDirectWorldMode);\n'+
      'float directWeight = 1.0 - smoothstep(0.38,1.0,directDistance);\n'+
      'transformed.xyz += uDirectOffset * directWeight;\n');
  };
  copy.customProgramCacheKey=function(){
    return (typeof oldKey==='function'?oldKey.call(this):'')+'|direct-brush-v1';
  };
  copy.needsUpdate=true;
  return copy;
}

export class ElasticPull {
  constructor(canvas,camera,controls,getModel,notify){
    this.canvas=canvas;this.camera=camera;this.controls=controls;
    this.getModel=getModel;this.notify=notify;
    this.enabled=false;this.dragging=false;this.pointerId=null;
    this.preparing=false;this.preparation=null;
    this.radiusRatio=.38;this.strength=1;
    this.fastGrab=false;
    this.parts=[];this.delta=new THREE.Vector3();this.target=new THREE.Vector3();
    this.velocity=new THREE.Vector3();this.raycaster=new THREE.Raycaster();
    this.ndc=new THREE.Vector2();this.start=new THREE.Vector3();this.plane=new THREE.Plane();
    this.brushRadius=1;this.affected=0;this.controlGroups=0;this.controlCellSize=0;this.rawControlNodes=0;this.verticesPerControl=0;this.sweep=null;this.sweeps=0;
    this.preparationFrames=0;
    this.preparationTiming=null;this.lastPreparationTiming=null;
    this.maxPreparationSliceMs=0;
    // Keep shader variants per mesh so repeated grabs do not recompile GPU
    // programs. disposeModel() releases them when a model is removed.
    this.gpuMaterials=new WeakMap();
    this.directMaterials=new WeakMap();
    this.direct=null;
    this.shaderWarmup=null;
    this.shaderWarmupGeneration=0;
    this.shaderWarmupCompleted=0;
    this.shaderWarmupFailures=0;
    this.shaderWarmupSupported=null;
    this.directUsed=0;
    this.previewUsed=0;
    this.activeModel=null;
    this.indexCache=new WeakMap();
    this.poseIndexCache=new WeakMap();
    this.poseIndexBuilds=0;
    this.patchCache=null;
    this.patchCacheHits=0;
    this.workerJob=null;this.workerRuns=0;this.workerCanceled=0;this.workerCompleted=0;
    this.indexBuilder=null;
    this.warmupFrames=0;
    this.hitReady=false;
    this.lastPointer=null;
    this.pressPointer=null;
    this.pendingReleased=false;
    this.pendingHoldSeconds=0;
    this.pickTrianglesTested=0;
    this.wasDamping=controls?.enableDamping;
    for(const event of ['pointerdown','pointermove','pointerup','pointercancel']){
      const fn=event==='pointerdown'?this.press.bind(this):event==='pointermove'?this.move.bind(this):this.end.bind(this);
      canvas.addEventListener(event,fn,true);
    }
    canvas.addEventListener('lostpointercapture',e=>{
      if(this.pointerId===e.pointerId)this.release();
    },true);
  }
  disposeModel(model){
    if(!model)return;
    // An asynchronously compiling shader must never be allowed to advance
    // the queue for a model that has already been discarded.
    if(this.shaderWarmup?.model===model){
      this.shaderWarmupGeneration++;
      this.shaderWarmup=null;
    }
    model.traverse(mesh=>{
      const entry=this.gpuMaterials.get(mesh);
      if(entry){
        for(const material of entry.copies)material.dispose();
        if(entry.geometry)entry.geometry.dispose();
        this.gpuMaterials.delete(mesh);
      }
      const direct=this.directMaterials.get(mesh);
      if(direct){
        for(const material of direct.copies)material.dispose();
        this.directMaterials.delete(mesh);
      }
    });
    if(this.activeModel===model)this.activeModel=null;
    if(this.patchCache?.model===model)this.patchCache=null;
  }
  warmup(model){
    if(this.activeModel && this.activeModel!==model)this.disposeModel(this.activeModel);
    this.activeModel=model;
    // Never put full triangle indexing on the load/open path.
    this.indexBuilder=this.buildIndex(model);
    this.warmupFrames=0;
    this.prepareShaderWarmup(model);
  }
  *buildIndex(model){
    const meshes=[];
    model.traverse(mesh=>{
      if(isIndexableSurface(mesh)&&visibleInScene(mesh)&&mesh.geometry?.getAttribute('position')){
        meshes.push(mesh);
      }
    });
    for(const mesh of meshes){
      const geo=mesh.geometry;
      if(this.indexCache.has(geo))continue;
      const faces=geo.index?Math.floor(geo.index.count/3):
        Math.floor(geo.getAttribute('position').count/3);
      if(!faces)continue;
      const skin=geo.getAttribute('skinIndex'),weights=geo.getAttribute('skinWeight');
      const withBones=!!(skin&&weights);
      const index={chunks:[],covered:0,complete:false,withBones};
      this.indexCache.set(geo,index);
      const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3();
      const ids=new Int32Array(3);
      // Bone-weight reads are much more expensive than static vertices.
      // 96 triangles per idle slice bounds even large-rig startup work.
      const chunkFaces=withBones?96:192;
      for(let start=0;start<faces;start+=chunkFaces){
        const end=Math.min(start+chunkFaces,faces);
        const box=new THREE.Box3().makeEmpty();
        const boneSet=withBones?new Set():null;
        for(let i=start;i<end;i++){
          triangleVertices(geo,i,a,b,c,ids);
          box.expandByPoint(a);box.expandByPoint(b);box.expandByPoint(c);
          if(boneSet){
            for(let corner=0;corner<3;corner++){
              const id=ids[corner];
              for(let slot=0;slot<4;slot++){
                const weight=slot===0?weights.getX(id):slot===1?weights.getY(id):
                  slot===2?weights.getZ(id):weights.getW(id);
                if(weight<=0)continue;
                const index=slot===0?skin.getX(id):slot===1?skin.getY(id):
                  slot===2?skin.getZ(id):skin.getW(id);
                if(Number.isFinite(index))boneSet.add(index);
              }
            }
          }
        }
        index.chunks.push({start,end,box,bones:boneSet?[...boneSet]:null});
        index.covered=end;
        yield;
      }
      yield* buildChunkHierarchy(index);
      index.complete=true;
      // Precompute the rest-pose bounds while idle, before the first touch.
      if(withBones&&mesh.skeleton)yield* this.skinnedPoseIndex(mesh,index);
    }
  }
  advanceIndex(budgetMs=1.2){
    if(!this.indexBuilder)return;
    const started=performance.now();
    let count=0;
    while(this.indexBuilder&&count++<64){
      const step=this.indexBuilder.next();
      if(step.done){this.indexBuilder=null;break;}
      if(performance.now()-started>=budgetMs)break;
    }
  }
  *skinnedPoseIndex(mesh,base){
    if(!base?.complete||!base.withBones)return null;
    mesh.skeleton.update();
    const matrices=mesh.skeleton.boneMatrices;
    const previous=this.poseIndexCache.get(mesh);
    const invBind=mesh.bindMatrixInverse.elements;
    const bind=mesh.bindMatrix.elements;
    if(previous&&previous.base===base&&previous.matrices.length===matrices.length){
      let same=true;
      for(let i=0;i<matrices.length;i++){
        if(previous.matrices[i]!==matrices[i]){same=false;break;}
      }
      if(same){
        for(let i=0;i<16;i++){
          if(previous.invBind[i]!==invBind[i]||previous.bind[i]!==bind[i]){
            same=false;break;
          }
        }
      }
      if(same)return previous.index;
    }
    const index=yield* buildSkinnedPoseIndex(mesh,base);
    this.poseIndexCache.set(mesh,{
      base,matrices:new Float32Array(matrices),
      invBind:Float64Array.from(invBind),bind:Float64Array.from(bind),
      index
    });
    this.poseIndexBuilds++;
    return index;
  }
  // This avoids Three.js's unbounded intersectObject(model, true), which
  // synchronously checks every triangle on pointerdown for dense models.
  *pickSurface(model,worldRay){
    let best=null;
    let bestDistance=Infinity;
    const objects=[];
    model.traverse(mesh=>{
      if(mesh.isMesh&&visibleInScene(mesh)&&mesh.layers.test(this.camera.layers)&&mesh.geometry?.getAttribute('position'))
        objects.push(mesh);
    });
    const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3();
    const localPoint=new THREE.Vector3(),worldPoint=new THREE.Vector3();
    const normal=new THREE.Vector3(),edge1=new THREE.Vector3(),edge2=new THREE.Vector3();
    const faceIds=new Int32Array(3);
    let tested=0;
    for(const mesh of objects){
      const geometry=mesh.geometry;
      // Skip entire objects before doing triangle work.
      if(geometry.boundingSphere&&isStaticSurface(mesh)){
        const sphere=geometry.boundingSphere.clone().applyMatrix4(mesh.matrixWorld);
        if(!worldRay.intersectsSphere(sphere))continue;
      }
      const inverse=mesh.matrixWorld.clone().invert();
      const ray=worldRay.clone().applyMatrix4(inverse);
      // A cold hit on an already loaded model would otherwise scan all
      // unindexed triangles over hundreds of frames. Continue idle indexing
      // alongside the pending gesture, then use the completed hierarchy.
      // Do not block a cold touch until the BVH of the whole model finishes.
      // Existing chunks are indexed; the still-unindexed tail is examined in
      // bounded frames, while normal background indexing continues.
      const baseChunks=this.indexCache.get(geometry);
      const chunks=isIndexedSkin(mesh)?
        yield* this.skinnedPoseIndex(mesh,baseChunks):baseChunks;
      const total=geometry.index?Math.floor(geometry.index.count/3):
        Math.floor(geometry.getAttribute('position').count/3);
      const ranges=[];
      if(chunks){
        for(const ch of visitChunkTree(chunks,box=>ray.intersectsBox(box))){
          ranges.push([ch.start,ch.end]);
        }
        if(chunks.covered<total)ranges.push([chunks.covered,total]);
      }else ranges.push([0,total]);
      const multiMaterial=Array.isArray(mesh.material);
      const sides=multiMaterial?mesh.material:[mesh.material];
      const sections=multiMaterial?
        geometry.groups.slice().sort((a,b)=>a.start-b.start):null;
      // Three.js renders an array of materials only through groups.
      if(multiMaterial&&!sections.length)continue;
      let sectionIndex=0;
      const drawStart=geometry.drawRange.start;
      const drawEnd=drawStart+geometry.drawRange.count;
      for(const [from,to] of ranges){
        for(let face=from;face<to;face++){
          if((++tested%(mesh.isSkinnedMesh?32:128))===0)yield;
          const drawPosition=face*3;
          if(drawPosition<drawStart||drawPosition+3>drawEnd)continue;
          // Respect the material group of *this* triangle. Previously the
          // first material governed every face, even when other groups were
          // BackSide, DoubleSide, or invisible.
          let material=sides[0];
          if(sections){
            while(sectionIndex<sections.length&&
                  sections[sectionIndex].start+sections[sectionIndex].count<=drawPosition)
              sectionIndex++;
            const section=sections[sectionIndex];
            if(!section||drawPosition<section.start)continue;
            material=sides[section.materialIndex];
          }
          if(!material||material.visible===false)continue;
          const side=material.side??THREE.FrontSide;
          triangleVertices(geometry,face,a,b,c,faceIds);
          const i0=faceIds[0],i1=faceIds[1],i2=faceIds[2];
          if(mesh.isSkinnedMesh || geometry.morphAttributes?.position?.length){
            mesh.getVertexPosition(i0,a);
            mesh.getVertexPosition(i1,b);
            mesh.getVertexPosition(i2,c);
          }
          const hit=side===THREE.BackSide?
            ray.intersectTriangle(c,b,a,true,localPoint):
            ray.intersectTriangle(a,b,c,side!==THREE.DoubleSide,localPoint);
          if(!hit)continue;
          worldPoint.copy(hit).applyMatrix4(mesh.matrixWorld);
          const distance=worldPoint.distanceTo(worldRay.origin);
          if(distance>=bestDistance||distance<0.00000001)continue;
          edge1.subVectors(b,a);edge2.subVectors(c,a);
          normal.crossVectors(edge1,edge2).normalize();
          bestDistance=distance;
          best={object:mesh,point:worldPoint.clone(),
            face:{a:i0,b:i1,c:i2,normal:normal.clone()},distance};
        }
      }
      yield;
    }
    this.pickTrianglesTested=tested;
    return best;
  }
  *pickAndPrepare(model,ray){
    // Install a zero-vertex-scan screen-space preview before expensive exact
    // triangle picking. The exact pick later corrects the chosen mesh and
    // switches the brush to world-space influence.
    if(this.fastGrab)yield* this.previewByBounds(model,ray);
    const hit=yield* this.pickSurface(model,ray);
    if(this.preparationTiming)
      this.preparationTiming.pickMs=performance.now()-this.preparationTiming.started;
    if(!hit){
      this.restoreDirect();
      this.notify('표면을 찾지 못했습니다. 모델을 터치해 주세요.');
      return false;
    }
    this.camera.getWorldDirection(_tmpDir);
    const depth=Math.max(.0001,hit.point.clone().sub(this.camera.position).dot(_tmpDir));
    const height=Math.max(1,this.canvas.getBoundingClientRect().height);
    const fov=this.camera.isPerspectiveCamera?
      THREE.MathUtils.degToRad(this.camera.fov):Math.PI/3;
    const worldPerPx=this.camera.isOrthographicCamera?
      (this.camera.top-this.camera.bottom)/height:
      2*depth*Math.tan(fov/2)/height;
    this.brushRadius=Math.max(worldPerPx*65*(this.radiusRatio/.38),1e-7);
    this.start.copy(hit.point);
    this.plane.setFromNormalAndCoplanarPoint(_tmpDir,this.start);
    this.hitReady=true;
    if(this.fastGrab&&supportsGpuPull(hit.object)){
      // Fast mode needs no CPU candidate vertex scan, graph topology, worker,
      // or GPU attribute upload: the vertex shader computes its own weights.
      this.setDirectMesh(hit.object,hit);
      this.directUsed++;
      this.affected=-1; // analytic shader, no per-vertex enumeration
      if(this.lastPointer)this.updateTarget(this.lastPointer);
      return true;
    }
    this.restoreDirect();
    if(this.lastPointer)this.updateTarget(this.lastPointer);
    return yield* this.prepare(model,hit);
  }
  updateTarget(e){
    if(!this.hitReady){
      if(this.direct)this.previewTarget(e);
      return;
    }
    const ray=this.pointerRay(e);
    if(!ray)return;
    const p=ray.intersectPlane(this.plane,new THREE.Vector3());
    if(!p)return;
    this.target.copy(p).sub(this.start).multiplyScalar(this.strength);
    const limit=this.brushRadius*.24;
    if(this.target.length()>limit)this.target.setLength(limit);
  }

  // A provisional brush is selected only from existing bounds. Computing
  // new geometry bounds on pointerdown would recreate the original stall.
  *previewByBounds(model,ray){
    const meshes=[];
    model.traverse(mesh=>{
      if(mesh.isMesh&&visibleInScene(mesh)&&
         mesh.layers.test(this.camera.layers)&&
         supportsGpuPull(mesh)&&
         (mesh.boundingSphere||mesh.geometry.boundingSphere||mesh.geometry.boundingBox))
        meshes.push(mesh);
    });
    const sphere=new THREE.Sphere();
    const point=new THREE.Vector3();
    let best=null,bestDistance=Infinity;
    for(let i=0;i<meshes.length;i++){
      if((i&31)===0)yield;
      const mesh=meshes[i],geo=mesh.geometry;
      // Some SkinnedMesh instances expose a current-pose bounding sphere.
      // Prefer it; otherwise use existing bind-pose bounds as a temporary
      // approximation only. Never compute high-density skin bounds here.
      if(mesh.boundingSphere)sphere.copy(mesh.boundingSphere);
      else if(geo.boundingSphere)sphere.copy(geo.boundingSphere);
      else geo.boundingBox.getBoundingSphere(sphere);
      sphere.applyMatrix4(mesh.matrixWorld);
      if(!ray.intersectSphere(sphere,point))continue;
      const dist=point.distanceTo(ray.origin);
      if(dist<bestDistance){bestDistance=dist;best={mesh,point:point.clone()};}
    }
    if(best && this.preparing && this.dragging && !this.direct){
      this.setDirectMesh(best.mesh,null,best.point);
      this.previewUsed++;
      if(this.lastPointer)this.updateTarget(this.lastPointer);
    }
  }
  // Create cached shader variants independently from any pointer event.
  // Shader warmup calls this in idle frames, so the first touch reuses clones.
  prepareDirectMaterial(mesh){
    if(!supportsGpuPull(mesh))return null;
    const material=this.direct?.mesh===mesh?this.direct.materials:mesh.material;
    const originals=Array.isArray(material)?material:[material];
    let entry=this.directMaterials.get(mesh);
    if(!entry||entry.originals.length!==originals.length||
       !originals.every((m,i)=>entry.originals[i]===m)){
      if(entry)for(const m of entry.copies)m.dispose();
      const uniforms={
        uDirectPointNdc:{value:new THREE.Vector2()},
        uDirectViewport:{value:new THREE.Vector2()},
        uDirectRadiusPx:{value:65},
        uDirectRadiusWorld:{value:1},
        uDirectWorldMode:{value:0},
        uDirectHitWorld:{value:new THREE.Vector3()},
        uDirectOffset:{value:new THREE.Vector3()}
      };
      const copies=originals.map(mat=>addDirectBrushShader(mat,uniforms));
      entry={originals:originals.slice(),copies,uniforms};
      this.directMaterials.set(mesh,entry);
    }
    return entry;
  }
  prepareShaderWarmup(model){
    // Shader compilation is a user-visible CPU/GPU cost. The queue is
    // consumed only during genuinely idle rendering, one mesh per tick.
    this.shaderWarmupGeneration++;
    this.shaderWarmupCompleted=0;this.shaderWarmupFailures=0;
    if(!model){this.shaderWarmup=null;return;}
    const meshes=[];
    model.traverse(mesh=>{
      if(mesh.isMesh&&visibleInScene(mesh)&&supportsGpuPull(mesh))
        meshes.push(mesh);
    });
    this.shaderWarmup={model,queue:meshes,cursor:0,pending:false,
      generation:this.shaderWarmupGeneration};
  }
  advanceShaderWarmup(renderer,camera,scene){
    const job=this.shaderWarmup;
    if(!job||job.pending||this.enabled||this.isActive())return false;
    if(job.cursor>=job.queue.length)return false;
    // Where the parallel compile extension is missing, compileAsync could
    // block the UI. Do not add synchronous shader work to normal orbit.
    if(typeof renderer?.compileAsync!=='function'||!renderer.extensions?.get?.('KHR_parallel_shader_compile')){
      this.shaderWarmupSupported=false;
      this.shaderWarmup=null;
      return false;
    }
    this.shaderWarmupSupported=true;
    const mesh=job.queue[job.cursor++];
    if(!mesh||!supportsGpuPull(mesh))return false;
    const entry=this.prepareDirectMaterial(mesh);
    if(!entry)return false;
    job.pending=true;
    const staging=mesh.clone(false);
    staging.material=Array.isArray(mesh.material)?entry.copies:entry.copies[0];
    // The third argument uses the actual light/environment configuration,
    // so the compiled program matches the real scene rather than a blank
    // staging scene. The staging mesh is never added to the live scene.
    let compile;
    try{compile=renderer.compileAsync(staging,camera,scene);}
    catch(error){
      job.pending=false;
      this.shaderWarmupFailures++;
      console.warn('Elastic shader warmup failed:',error);
      return false;
    }
    Promise.resolve(compile).then(()=>{
      if(this.shaderWarmup===job && job.generation===this.shaderWarmupGeneration)
        this.shaderWarmupCompleted++;
    }).catch(error=>{
      if(this.shaderWarmup===job && job.generation===this.shaderWarmupGeneration){
        this.shaderWarmupFailures++;
        console.warn('Elastic shader warmup failed:',error);
      }
    }).finally(()=>{
      if(this.shaderWarmup===job&&job.generation===this.shaderWarmupGeneration)
        job.pending=false;
    });
    return true;
  }
  setDirectMesh(mesh,hit=null,approxPoint=null){
    if(!supportsGpuPull(mesh))return false;
    if(this.direct?.mesh!==mesh)this.restoreDirect();
    const material=this.direct?.mesh===mesh?this.direct.materials:mesh.material;
    const entry=this.prepareDirectMaterial(mesh);
    if(!entry)return false;
    const rect=this.canvas.getBoundingClientRect();
    const press=this.pressPointer||this.lastPointer;
    if(press&&rect.width&&rect.height){
      entry.uniforms.uDirectPointNdc.value.set(
        (press.clientX-rect.left)/rect.width*2-1,
        1-(press.clientY-rect.top)/rect.height*2);
    }
    entry.uniforms.uDirectViewport.value.set(rect.width,rect.height);
    entry.uniforms.uDirectRadiusPx.value=65*(this.radiusRatio/.38);
    const center=hit?.point||approxPoint;
    if(center)entry.uniforms.uDirectHitWorld.value.copy(center);
    entry.uniforms.uDirectWorldMode.value=hit?1:0;
    if(hit)entry.uniforms.uDirectRadiusWorld.value=this.brushRadius;
    if(!this.direct){
      this.direct={
        mesh,materials:material,castShadow:mesh.castShadow,
        oldFrustumCulled:mesh.frustumCulled,entry,
        invWorld3:new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert(),
        approxPoint:(approxPoint||center)?.clone()||new THREE.Vector3()
      };
      mesh.material=Array.isArray(material)?entry.copies:entry.copies[0];
      mesh.castShadow=false;
      mesh.frustumCulled=false;
    }else{
      this.direct.entry=entry;
      if(approxPoint)this.direct.approxPoint.copy(approxPoint);
    }
    return true;
  }
  restoreDirect(){
    if(!this.direct)return;
    const d=this.direct;
    d.mesh.material=d.materials;
    d.mesh.castShadow=d.castShadow;
    d.mesh.frustumCulled=d.oldFrustumCulled;
    d.entry.uniforms.uDirectOffset.value.set(0,0,0);
    this.direct=null;
  }
  previewTarget(pointer){
    if(!this.direct||!this.pressPointer||!pointer)return;
    const rect=this.canvas.getBoundingClientRect();
    if(!rect.height)return;
    this.camera.getWorldDirection(_tmpDir);
    const depth=Math.max(.001,
      this.direct.approxPoint.clone().sub(this.camera.position).dot(_tmpDir));
    const px=this.camera.isOrthographicCamera?
      (this.camera.top-this.camera.bottom)/rect.height:
      2*depth*Math.tan(THREE.MathUtils.degToRad(this.camera.fov)/2)/rect.height;
    const dx=pointer.clientX-this.pressPointer.clientX;
    const dy=this.pressPointer.clientY-pointer.clientY;
    const e=this.camera.matrixWorld.elements;
    this.target.set(e[0]*dx+e[4]*dy,
      e[1]*dx+e[5]*dy,e[2]*dx+e[6]*dy);
    this.target.multiplyScalar(px*this.strength);
    const limit=px*65*(this.radiusRatio/.38)*.24;
    if(this.target.length()>limit)this.target.setLength(limit);
  }
  setEnabled(value){
    const next=!!value;
    if(this.enabled===next)return;
    this.enabled=next;
    // A disabled OrbitControls instance cannot eat the first swipe after
    // a previous elastic patch starts rebounding or while it is preparing.
    if(this.controls){
      this.controls.enabled=!next;
      this.controls.enableDamping=next?false:this.wasDamping;
      this.controls.update?.();
    }
    if(!next)this.abort();
  }
  setFastGrab(value){
    const next=!!value;
    if(this.fastGrab===next)return;
    if(this.isActive())this.abort();
    this.fastGrab=next;this.patchCache=null;
  }
  setRadius(value){this.radiusRatio=Math.max(.08,Math.min(.80,Number(value)||.38));}
  setStrength(value){this.strength=Math.max(.25,Math.min(2,Number(value)||1));}
  isActive(){return this.dragging||this.preparing||this.parts.length>0||!!this.direct;}
  stopEvent(e){e.preventDefault?.();e.stopImmediatePropagation?.();}
  pointerRay(e){
    const r=this.canvas.getBoundingClientRect();
    if(!r.width||!r.height)return null;
    this.ndc.set((e.clientX-r.left)/r.width*2-1,1-(e.clientY-r.top)/r.height*2);
    this.raycaster.setFromCamera(this.ndc,this.camera);
    return this.raycaster.ray;
  }
  press(e){
    if(!this.enabled)return;
    this.stopEvent(e); // ALWAYS own canvas touches while elastic mode is active.
    if(!e.isPrimary||e.button!==0||this.dragging)return;
    // Repeated touch during spring-back starts the next pull immediately.
    // No gap in which a canvas touch becomes an OrbitControls gesture.
    if(this.preparing||this.parts.length)this.abort();
    const model=this.getModel();
    if(!model||!this.pointerRay(e))return;
    // Rendering has already updated scene matrices. Avoid a forced
    // recursive world-matrix traversal in the pointer event handler.
    // The following animation frame performs any required updates.
    const ray=this.raycaster.ray.clone();
    this.dragging=true;this.pointerId=e.pointerId;
    this.hitReady=false;
    this.pressPointer={clientX:e.clientX,clientY:e.clientY};
    this.lastPointer={clientX:e.clientX,clientY:e.clientY};
    this.pendingReleased=false;
    this.pendingHoldSeconds=0;
    this.target.set(0,0,0);this.delta.set(0,0,0);this.velocity.set(0,0,0);
    this.preparing=true;
    this.preparationFrames=0;
    this.maxPreparationSliceMs=0;
    this.preparationTiming={started:performance.now()};
    this.preparation=this.pickAndPrepare(model,ray);
    try{this.canvas.setPointerCapture?.(e.pointerId);}catch(_){}
    // Do not execute even one geometry scan from pointerdown itself.
    // Begin the budgeted work from the following render frame.
  }
  *solveGraph(graph){
    if(typeof Worker!=='function')return yield* solveSurfaceGraphSteps(graph);
    let worker;
    try{
      worker=new Worker(new URL('./elastic-worker.js',import.meta.url),{
        type:'module',name:'LightWheel3D Elastic'
      });
    }catch(error){
      console.warn('Elastic Worker unavailable:',error);
      return yield* solveSurfaceGraphSteps(graph);
    }
    const job={worker,done:false,result:null,error:null};
    this.workerRuns++;
    this.workerJob=job;
    worker.onmessage=e=>{
      if(this.workerJob!==job)return;
      if(e.data?.error)job.error=e.data.error;
      else job.result=e.data?.result;
      job.done=true;
    };
    worker.onerror=e=>{
      if(this.workerJob!==job)return;
      job.error=e.message||'Worker failed to load or execute';
      job.done=true;
    };
    worker.onmessageerror=()=>{
      if(this.workerJob!==job)return;
      job.error='Worker response could not be decoded';
      job.done=true;
    };
    try{
      worker.postMessage({id:this.workerRuns,payload:graph},[
        graph.positions.buffer,graph.parts.buffer,
        graph.edgeA.buffer,graph.edgeB.buffer,graph.edgeCost.buffer,
        graph.startIds.buffer
      ]);
    }catch(error){
      worker.terminate();
      this.workerJob=null;
      throw new Error('표면 분석 데이터 전송 실패: '+error.message);
    }
    while(!job.done&&this.workerJob===job)yield;
    if(this.workerJob!==job)return null;
    this.workerJob=null;
    worker.terminate();
    if(job.error)throw new Error('표면 분석 Worker 실패: '+job.error);
    this.workerCompleted++;
    return job.result;
  }
  lookupPatch(model,hit,radius){
    const cache=this.patchCache;
    if(!cache||cache.model!==model||cache.hitMesh!==hit.object||
       cache.fastGrab!==this.fastGrab)return null;
    if(Math.abs(cache.radius-radius)>radius*.02)return null;
    if(cache.origin.distanceToSquared(hit.point)>(radius*.025)**2)return null;
    if(cache.hitNormal.dot(hit.face.normal)<.99)return null;
    // A cache hit requires identical source meshes, geometry versions,
    // visibility and transforms. Never reuse skin/morph-dependent patches.
    for(const state of cache.sceneState){
      const mesh=state.mesh;
      if(mesh.geometry!==state.geometry||visibleInScene(mesh)!==state.visible||
         mesh.matrixWorld.equals(state.matrix)===false ||
         mesh.geometry.getAttribute('position')?.version!==state.version)return null;
    }
    return cache;
  }
  rememberPatch(model,hit,radius){
    let dynamic=false;
    const sceneState=[];
    model.traverse(mesh=>{
      if(!mesh.isMesh)return;
      if(mesh.isSkinnedMesh||mesh.geometry?.morphAttributes?.position?.length){
        dynamic=true;return;
      }
      sceneState.push({mesh,geometry:mesh.geometry,
        matrix:mesh.matrixWorld.clone(),visible:visibleInScene(mesh),
        version:mesh.geometry.getAttribute('position')?.version});
    });
    if(dynamic){this.patchCache=null;return;}
    this.patchCache={model,origin:hit.point.clone(),radius,
      fastGrab:this.fastGrab,
      hitMesh:hit.object,hitNormal:hit.face.normal.clone(),sceneState,
      affected:this.affected,controlGroups:this.controlGroups,
      controlCellSize:this.controlCellSize,rawControlNodes:this.rawControlNodes,
      verticesPerControl:this.verticesPerControl,
      parts:this.parts.map(p=>({mesh:p.mesh,originalGeometry:p.originalGeometry,
        selected:p.selected,oldFrustumCulled:p.oldFrustumCulled}))};
  }
  *prepare(model,hit){
    const radius=this.brushRadius,rSq=radius*radius;
    // The inverse-transpose, not rotation extraction, is required under
    // non-uniform model scale (common for imported FBX characters).
    const hitNormal=hit.face.normal.clone().applyMatrix3(
      new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize();
    this.parts=[];
    const cached=this.lookupPatch(model,hit,radius);
    if(cached){
      this.patchCacheHits++;
      this.parts=cached.parts.map(p=>({
        mesh:p.mesh,originalGeometry:p.originalGeometry,
        workingGeometry:p.originalGeometry,selected:p.selected,
        invWorld3:new THREE.Matrix3().setFromMatrix4(p.mesh.matrixWorld).invert(),
        skin:false,chunkIndex:this.indexCache.get(p.originalGeometry),
        oldFrustumCulled:p.oldFrustumCulled
      }));
      this.affected=cached.affected;
      this.controlGroups=cached.controlGroups;
      this.controlCellSize=cached.controlCellSize;
      this.rawControlNodes=cached.rawControlNodes;
      this.verticesPerControl=cached.verticesPerControl;
    }else{
    let candidates=0;
    const meshes=[];
    model.traverse(mesh=>{if(mesh.isMesh&&visibleInScene(mesh)&&mesh.layers.test(this.camera.layers)&&mesh.geometry?.attributes?.position)meshes.push(mesh);});
    for(const mesh of meshes){
      // Fast mode only deforms the actually touched mesh. Unrelated nearby
      // eyes, hair, clothing and accessories remain unchanged without any
      // expensive inter-mesh seam or geodesic graph reconstruction.
      if(this.fastGrab&&mesh!==hit.object)continue;
      if(!this.enabled||(!this.dragging&&!this.pendingReleased))return false;
      const source=mesh.geometry,position=source.getAttribute('position');
      // Bounding boxes can be expensive for large skinned meshes. Use cached
      // bounding spheres where available; skip full geometry bounds recomputation.
      // The source bounding sphere belongs to the bind/rest pose; animated
      // bones and morph targets can move actual vertices far outside it.
      if(isStaticSurface(mesh)&&source.boundingSphere){
        const bs=source.boundingSphere.clone().applyMatrix4(mesh.matrixWorld);
        if(bs.distanceToPoint(this.start)>radius)continue;
      }
      const invWorld3=new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert();
      const normal=source.getAttribute('normal');
      const normalMat=new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
      const test=new THREE.Vector3(),v=new THREE.Vector3(),n=new THREE.Vector3();
      const skin=mesh.isSkinnedMesh&&typeof mesh.applyBoneTransform==='function';
      const selected=[];
      const chunkIndex=isIndexedSkin(mesh)?
        yield* this.skinnedPoseIndex(mesh,this.indexCache.get(source)):
        isStaticSurface(mesh)?this.indexCache.get(source):null;
      // For a warmed static mesh, inspect only vertices referenced by
      // triangles whose precomputed bounding boxes touch the brush.
      // The original full scan remains as a correctness fallback.
      let candidateIds=null;
      if(chunkIndex?.complete){
        candidateIds=new Set();
        const partLike={mesh,originalGeometry:source,chunkIndex};
        for(const [from,to] of nearbyIndexedRanges(partLike,this.start,radius)){
          for(let face=from;face<to;face++){
            if((face%64)===0)yield;
            const a=source.index?source.index.getX(face*3):face*3;
            const b=source.index?source.index.getX(face*3+1):face*3+1;
            const c=source.index?source.index.getX(face*3+2):face*3+2;
            candidateIds.add(a);candidateIds.add(b);candidateIds.add(c);
          }
        }
      }
      const iterator=candidateIds||{
        *[Symbol.iterator](){for(let i=0;i<position.count;i++)yield i;}
      };
      let checked=0;
      const scanBatch=mesh.isSkinnedMesh||source.morphAttributes?.position?.length?64:256;
      for(const i of iterator){
        if((++checked%scanBatch)===0)yield;
        mesh.getVertexPosition(i,v);
        test.copy(v).applyMatrix4(mesh.matrixWorld).sub(this.start);
        const dsq=test.lengthSq();
        if(dsq>=rSq||test.dot(hitNormal)<-radius*.45)continue;
        if(normal&&isStaticSurface(mesh)){
          // Bind-pose vertex normals do not follow animated bone rotation
          // or morph targets. Filtering animated surface points against
          // these stale normals produces false negatives.
          n.fromBufferAttribute(normal,i).applyMatrix3(normalMat).normalize();
          if(n.dot(hitNormal)<-.35)continue;
        }
        let influence=1;
        if(this.fastGrab){
          const t=THREE.MathUtils.clamp((Math.sqrt(dsq)/radius-.38)/.62,0,1);
          influence=1-t*t*t*(t*(t*6-15)+10);
          if(influence<=.0001)continue;
        }
        selected.push({i,weight:influence});
      }
      if(!selected.length)continue;
      candidates+=selected.length;
      this.parts.push({mesh,originalGeometry:source,workingGeometry:source,
        selected,invWorld3,skin,chunkIndex,oldFrustumCulled:mesh.frustumCulled});
      yield;
    }
    if(!candidates){
      this.notify('표면 정점을 찾지 못했습니다. 모델을 확대하거나 접촉 범위를 넓혀보세요.');
      return false;
    }
    if(this.preparationTiming)
      this.preparationTiming.candidatesMs=performance.now()-this.preparationTiming.started-
        (this.preparationTiming.pickMs||0);
    if(this.fastGrab){
      // The common interaction path does not reconstruct a surface graph at
      // all: the selected mesh already has bounded, smooth brush weights.
      this.affected=candidates;
      this.controlGroups=0;this.controlCellSize=0;
      this.rawControlNodes=0;this.verticesPerControl=0;
      if(this.preparationTiming)this.preparationTiming.graphMs=0;
      this.rememberPatch(model,hit,radius);
    }else{
      // Precision mode is available for stitched multi-mesh boundaries.
      const connected=yield* buildSurfacePatch(this.parts,hit,this.start,radius,
        graph=>this.solveGraph(graph));
      if(this.preparationTiming)
        this.preparationTiming.graphMs=performance.now()-this.preparationTiming.started-
          (this.preparationTiming.pickMs||0)-(this.preparationTiming.candidatesMs||0);
      this.controlGroups=this.parts.controlGroups||0;
      this.controlCellSize=this.parts.controlCellSize||0;
      this.rawControlNodes=this.parts.rawControlNodes||0;
      this.verticesPerControl=this.parts.verticesPerControl||0;
      this.parts=this.parts.filter(part=>part.selected.length);
      if(!connected){
        this.notify('연결된 표면을 찾지 못했습니다. 모델을 확대하거나 접촉 범위를 넓혀보세요.');
        return false;
      }
      this.affected=connected;
      this.rememberPatch(model,hit,radius);
    }
    }
    for(const part of this.parts){
      const source=part.originalGeometry;
      const sourcePosition=source.getAttribute('position');
      // Large patches are driven by GPU vertex displacement. Original
      // geometry buffers are not modified, and the CPU spring updates only
      // a vec3 uniform rather than all the vertex positions each frame.
      // A small brush on a huge mesh must not clone the *entire* position
      // and normal buffers. Use GPU when either the patch or model is large.
      if((part.selected.length>=3000||sourcePosition.count>=16000) &&
         supportsGpuPull(part.mesh)){
        const originals=part.mesh.material;
        const materials=Array.isArray(originals)?originals:[originals];
        let cached=this.gpuMaterials.get(part.mesh);
        if(!cached || cached.source!==source || cached.originals.length!==materials.length ||
           !materials.every((material,i)=>cached.originals[i]===material)){
          if(cached){
            for(const material of cached.copies)material.dispose();
            cached.geometry.dispose();
          }
          const weight=new Float32Array(sourcePosition.count);
          const geometry=editableGeometry(source,sourcePosition,false);
          const attribute=new THREE.BufferAttribute(weight,1);
          attribute.setUsage(THREE.DynamicDrawUsage);
          geometry.setAttribute('elasticWeight',attribute);
          const uniform={value:new THREE.Vector3()};
          const copies=materials.map(mat=>addGpuElasticShader(mat,uniform));
          cached={source,originals:materials.slice(),copies,uniform,
            geometry,weight,attribute,weightedIndices:[]};
          this.gpuMaterials.set(part.mesh,cached);
        }
        // The previous and incoming patches jointly define the dirty range.
        // Keep previous IDs until range calculation completes.
        yield* markWeightUpdateRanges(cached.attribute,cached.weightedIndices,
          part.selected,sourcePosition.count);
        let cleared=0;
        for(const id of cached.weightedIndices){
          cached.weight[id]=0;
          if((++cleared%1024)===0)yield;
        }
        cached.weightedIndices.length=0;
        let n=0;
        for(const item of part.selected){
          if((++n%1024)===0)yield;
          cached.weight[item.i]=item.weight;
          cached.weightedIndices.push(item.i);
        }
        cached.uniform.value.set(0,0,0);
        const geometry=cached.geometry;
        const copies=cached.copies;
        part.oldMaterial=originals;
        part.newMaterials=copies;
        part.gpuUniform=cached.uniform;
        part.gpu=true;
        part.workingGeometry=geometry;
        part.mesh.geometry=geometry;
        part.mesh.material=Array.isArray(originals)?copies:copies[0];
        // Shadow depth can lag behind shader-only displacement; avoid
        // casting a false static shadow while pulling, restore afterward.
        part.oldCastShadow=part.mesh.castShadow;
        part.mesh.castShadow=false;
        part.mesh.frustumCulled=false;
        yield;
        continue;
      }
      let original,working;
      // Nonstandard materials cannot use the GPU brush shader. Copy the
      // CPU position buffer in small slices, never through an all-at-once
      // BufferAttribute.clone() or TypedArray.slice() on pointer contact.
      const directFloat=sourcePosition.array instanceof Float32Array &&
        !sourcePosition.isInterleavedBufferAttribute &&
        sourcePosition.itemSize===3&&!sourcePosition.normalized;
      if(directFloat){
        original=sourcePosition.array;
        const copied=new Float32Array(original.length);
        for(let i=0;i<copied.length;i+=4096){
          copied.set(original.subarray(i,Math.min(copied.length,i+4096)),i);
          yield;
        }
        working=new THREE.BufferAttribute(copied,3);
      }else{
        const packed=new Float32Array(sourcePosition.count*3);
        for(let i=0;i<sourcePosition.count;i++){
          if((i%512)===0)yield;
          packed[i*3]=sourcePosition.getX(i);
          packed[i*3+1]=sourcePosition.getY(i);
          packed[i*3+2]=sourcePosition.getZ(i);
        }
        original=packed;
        const copied=new Float32Array(packed.length);
        for(let i=0;i<packed.length;i+=4096){
          copied.set(packed.subarray(i,Math.min(packed.length,i+4096)),i);
          yield;
        }
        working=new THREE.BufferAttribute(copied,3);
      }
      working.setUsage(THREE.DynamicDrawUsage);
      // Full normal-attribute cloning is unnecessary for large CPU fallback:
      // lighting uses the original approximate normals as on the GPU path.
      const geometry=editableGeometry(source,working,sourcePosition.count<3000);
      part.workingGeometry=geometry;
      part.original=original;
      part.working=working;
      part.mesh.geometry=geometry;
      part.mesh.frustumCulled=false;
      yield;
      if(part.skin){
        const base=new THREE.Vector3(),mx=new THREE.Matrix3();
        const worldLinear=new THREE.Matrix3().setFromMatrix4(part.mesh.matrixWorld);
        let k=0;
        for(const item of part.selected){
          if((++k%512)===0)yield;
          base.fromBufferAttribute(working,item.i);
          const a=part.mesh.applyBoneTransform(item.i,base.clone());
          const bx=part.mesh.applyBoneTransform(item.i,base.clone().add(_axisX)).sub(a);
          const by=part.mesh.applyBoneTransform(item.i,base.clone().add(_axisY)).sub(a);
          const bz=part.mesh.applyBoneTransform(item.i,base.clone().add(_axisZ)).sub(a);
          // Rows are the transformed x/y/z axes.
          mx.set(bx.x,by.x,bz.x,bx.y,by.y,bz.y,bx.z,by.z,bz.z);
          mx.premultiply(worldLinear);
          item.inverse=Math.abs(mx.determinant())>1e-10?mx.clone().invert():part.invWorld3;
        }
      }
    }
    if(this.preparationTiming){
      this.preparationTiming.meshReadyMs=performance.now()-this.preparationTiming.started-
        (this.preparationTiming.pickMs||0)-(this.preparationTiming.candidatesMs||0)-
        (this.preparationTiming.graphMs||0);
    }
    return true;
  }
  advancePreparation(budgetMs=3.5){
    if(!this.preparing||!this.preparation)return;
    // No repeated toast requiring the finger to remain held. A completed
    // swipe is retained while the async job finishes.
    this.preparationFrames++;
    const start=performance.now();
    let count=0;
    try{
      while(this.preparation&&count++<128){
        const result=this.preparation.next();
        if(result.done){
          const cost=performance.now()-start;
          this.maxPreparationSliceMs=Math.max(this.maxPreparationSliceMs,cost);
          if(this.preparationTiming){
            const t=this.preparationTiming;
            this.lastPreparationTiming={
              totalMs:Math.round(performance.now()-t.started),
              pickMs:Math.round(t.pickMs||0),
              scanMs:Math.round(t.candidatesMs||0),
              graphMs:Math.round(t.graphMs||0),
              meshMs:Math.round(t.meshReadyMs||0),
              frames:this.preparationFrames,
              maxSliceMs:Math.round(this.maxPreparationSliceMs*10)/10
            };
            if(this.lastPreparationTiming.totalMs>400)
              console.info('[LightWheel3D] First grab stages (ms)',this.lastPreparationTiming);
          }
          this.preparation=null;this.preparing=false;
          if(!result.value)this.cleanup();
          else if(this.pendingReleased){
            // A fast swipe was released while its high-density graph was
            // being solved. Apply the saved displacement briefly, then spring
            // back without requiring the user to hold a finger for seconds.
            if(this.hitReady&&this.lastPointer)this.updateTarget(this.lastPointer);
            this.pendingHoldSeconds=.26;
          }
          return;
        }
        if(performance.now()-start>=budgetMs){
          this.maxPreparationSliceMs=Math.max(this.maxPreparationSliceMs,performance.now()-start);
          return;
        }
      }
      this.maxPreparationSliceMs=Math.max(this.maxPreparationSliceMs,performance.now()-start);
    }catch(e){
      console.error('Elastic preparation:',e);
      this.notify('고밀도 표면 처리 오류: '+e.message);
      this.abort();
    }
  }
  move(e){
    if(!this.enabled)return;
    this.stopEvent(e);
    if(!this.dragging||e.pointerId!==this.pointerId)return;
    this.lastPointer={clientX:e.clientX,clientY:e.clientY};
    this.updateTarget(this.lastPointer);
  }
  end(e){
    if(!this.enabled)return;
    this.stopEvent(e);
    if(!this.dragging||e.pointerId!==this.pointerId)return;
    this.lastPointer={clientX:e.clientX,clientY:e.clientY};
    if(this.hitReady)this.updateTarget(this.lastPointer);
    else if(this.direct)this.previewTarget(this.lastPointer);
    this.release();
    try{this.canvas.releasePointerCapture?.(e.pointerId);}catch(_){}
  }
  release(){
    if(!this.dragging)return;
    const start=this.pressPointer,last=this.lastPointer;
    const swipe=!!(start&&last&&Math.hypot(last.clientX-start.clientX,
      last.clientY-start.clientY)>=6);
    this.dragging=false;this.pointerId=null;
    if(this.preparing){
      if(!swipe){this.abort();return;}
      if(this.fastGrab&&this.direct){
        // Once a short gesture has ended, continuing a multi-second exact
        // raycast serves no purpose. Preserve the already visible GPU pull,
        // then spring back without keeping a finger held or running an
        // expensive background correction after the gesture is finished.
        this.preparation=null;
        this.preparing=false;
        this.pendingReleased=true;
        this.pendingHoldSeconds=.22;
        return;
      }
      this.pendingReleased=true;
      // Precision mode still completes its connected-surface analysis.
      return;
    }
    this.target.set(0,0,0);
  }
  advanceDirect(dt){
    if(!this.direct)return;
    const step=Math.max(.001,Math.min(.05,dt||.016));
    this.velocity.addScaledVector(_spring.copy(this.target).sub(this.delta),110*step);
    this.velocity.multiplyScalar(Math.exp(-16*step));
    this.delta.addScaledVector(this.velocity,step);
    this.direct.entry.uniforms.uDirectOffset.value.copy(this.delta)
      .applyMatrix3(this.direct.invWorld3);
  }
  update(dt){
    // Normal viewing must not pay any elastic-preparation CPU cost.
    // Keep the lazy generator parked until the user enables elastic mode.
    // This is important for dense models where the BVH needs many slices.
    if(!this.enabled&&!this.isActive())return;
    // Once elastic is enabled, advance its spatial index in bounded slices.
    // A pending touch also needs this index, so do not suspend it then.
    if(this.enabled&&this.indexBuilder&&++this.warmupFrames>1){
      this.advanceIndex(this.preparing?.9:.6);
    }
    if(this.preparing){
      this.advancePreparation(1.8);
      if(this.preparing){
        // The provisional GPU brush remains responsive while the exact
        // surface picker is scanning thousands of triangles in slices.
        if(this.direct)this.advanceDirect(dt);
        return;
      }
    }
    if(this.direct){
      const step=Math.max(.001,Math.min(.05,dt||.016));
      if(this.pendingReleased){
        this.pendingHoldSeconds-=step;
        if(this.pendingHoldSeconds<=0){
          this.pendingReleased=false;
          this.target.set(0,0,0);
        }
      }
      this.advanceDirect(dt);
      const limit=Math.max(.00001,this.brushRadius);
      if(!this.dragging&&!this.pendingReleased &&
        this.delta.length()<limit*.0004 &&
        this.velocity.length()<limit*.006){
        this.cleanup();
      }
      return;
    }
    if(!this.parts.length)return;
    const step=Math.max(.001,Math.min(.05,dt||.016));
    if(this.pendingReleased){
      this.pendingHoldSeconds-=step;
      if(this.pendingHoldSeconds<=0){
        this.pendingReleased=false;
        this.target.set(0,0,0);
      }
    }
    this.velocity.addScaledVector(_spring.copy(this.target).sub(this.delta),110*step);
    this.velocity.multiplyScalar(Math.exp(-16*step));
    this.delta.addScaledVector(this.velocity,step);
    // The GPU path uses the same damped spring, without CPU vertex uploads.
    for(const part of this.parts){
      if(part.gpu)part.gpuUniform.value.copy(this.delta).applyMatrix3(part.invWorld3);
    }
    if(!this.dragging&&this.delta.length()<this.brushRadius*.0004
       &&this.velocity.length()<this.brushRadius*.006){
      this.cleanup();return;
    }
    if(!this.sweep){
      if(this.appliedDelta&&this.appliedDelta.distanceToSquared(this.delta)<this.brushRadius*this.brushRadius*1e-10)return;
      this.sweep={part:0,item:0,delta:this.delta.clone()};
    }
    const sweep=this.sweep,started=performance.now();
    let count=0;
    while(sweep.part<this.parts.length&&count<4096){
      const part=this.parts[sweep.part];
      if(part.gpu){sweep.part++;sweep.item=0;continue;}
      const list=part.selected,arr=part.working.array,original=part.original;
      const local=part.deltaLocal||(part.deltaLocal=new THREE.Vector3());
      if(!part.skin)local.copy(sweep.delta).applyMatrix3(part.invWorld3);
      while(sweep.item<list.length&&count<4096){
        const item=list[sweep.item++],index=item.i*3,weight=item.weight;
        if(part.skin)local.copy(sweep.delta).applyMatrix3(item.inverse);
        arr[index]=original[index]+local.x*weight;
        arr[index+1]=original[index+1]+local.y*weight;
        arr[index+2]=original[index+2]+local.z*weight;
        count++;
        if((count%512)===0 && performance.now()-started>=2.8)break;
      }
      part.working.needsUpdate=true;
      if(sweep.item>=list.length){
        // Smaller meshes update normals from actual triangles. For very large
        // meshes, avoid blocking the UI with full-geometry normal scans.
        if(part.workingGeometry.getAttribute('normal')&&part.working.count<3000
           &&(this.sweeps%2)===0){
          part.workingGeometry.computeVertexNormals();
        }
        sweep.part++;
        sweep.item=0;
      }
      if(performance.now()-started>=2.8)break;
    }
    if(sweep.part>=this.parts.length){
      this.appliedDelta=sweep.delta;
      this.sweep=null;
      this.sweeps++;
    }
  }
  cleanup(){
    this.restoreDirect();
    if(this.workerJob){
      this.workerJob.worker.terminate();
      this.workerJob=null;
      this.workerCanceled++;
    }
    this.preparation=null;this.preparing=false;this.sweep=null;this.appliedDelta=null;
    this.hitReady=false;this.lastPointer=null;this.pressPointer=null;
    this.pendingReleased=false;this.pendingHoldSeconds=0;
    for(const p of this.parts){
      if(p.gpu){
        p.mesh.material=p.oldMaterial;
        p.mesh.castShadow=p.oldCastShadow;
        // Shader materials are cached per mesh for subsequent pulls.
        // disposeModel() disposes the retained variants on model removal.
      }
      if(p.workingGeometry!==p.originalGeometry){
        p.mesh.geometry=p.originalGeometry;
        // GPU geometry is cached across successive grabs, and its source
        // buffers are shared. Disposing it here would force costly reuploads.
        if(!p.gpu)p.workingGeometry.dispose();
      }
      p.mesh.frustumCulled=p.oldFrustumCulled;
    }
    this.parts=[];this.affected=0;this.controlGroups=0;this.controlCellSize=0;this.rawControlNodes=0;this.verticesPerControl=0;this.sweeps=0;this.preparationFrames=0;
    this.delta.set(0,0,0);this.target.set(0,0,0);this.velocity.set(0,0,0);
    this.dragging=false;this.pointerId=null;
  }
  abort(){
    // Clear ownership before releasing capture: lostpointercapture may fire
    // synchronously on some WebViews. Otherwise its release() callback could
    // re-enter abort() while the old pointer ID is still active.
    const oldPointer=this.pointerId;
    this.pointerId=null;
    if(oldPointer!==null){
      try{this.canvas.releasePointerCapture?.(oldPointer);}catch(_){}
    }
    this.cleanup();
  }
}

const _tmpDir=new THREE.Vector3();
const _spring=new THREE.Vector3();
const _axisX=new THREE.Vector3(1,0,0);
const _axisY=new THREE.Vector3(0,1,0);
const _axisZ=new THREE.Vector3(0,0,1);
