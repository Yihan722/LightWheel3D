// Temporary elastic surface pulling: the source model is never overwritten.
// Influence is based on world-space proximity, spanning nearby mesh objects.
// This is a visual inspection tool, not a soft-body physical simulation.
import * as THREE from 'three';

/**
 * Surface-space selection for the soft grab.
 * Weld duplicated UV-seam vertices *within* each mesh, walk triangle edges
 * rather than through empty space, and bridge two different mesh objects
 * only across a genuinely shared, aligned boundary edge.
 */
function* buildSurfacePatch(parts, hit, origin, radius){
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
    for(const item of part.selected){
      if((++scannedVertices % 1024)===0) yield;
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
        if((f % 1024)===0)yield;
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
    for(const edge of edges.values()){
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
    if((++seamCount % 128)===0) yield;
    if(group.length<2)continue;
    for(let i=0;i<group.length;i++){
      for(let j=i+1;j<group.length;j++){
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
  // Keep only the surface connected to the clicked triangle. Spatially
  // overlapping eyes, teeth, clothing, and decorations remain independent.
  const startPart=parts.find(p=>p.mesh===hit.object);
  if(!startPart)return 0;
  const startIds=[hit.face.a,hit.face.b,hit.face.c]
    .map(i=>startPart.surfaceIds.get(i)).filter(i=>i!==undefined);
  if(!startIds.length)return 0;
  const reachable=new Uint8Array(nodes.length);
  const queue=[];
  for(const id of new Set(startIds)){
    if(!reachable[id]){reachable[id]=1;queue.push(id);}
  }
  for(let at=0;at<queue.length;at++){
    if((at%2048)===0)yield;
    for(const other of nodes[queue[at]].neighbors.keys()){
      if(!reachable[other]){reachable[other]=1;queue.push(other);}
    }
  }

  // Adaptive surface-LOD: never let the geodesic solver exceed 4096
  // controls, even if the imported skin has hundreds of thousands of vertices.
  // Vertices remain intact. Increasing complexity means more real vertices
  // share each control; interpolation below keeps the actual surface smooth.
  const MAX_CONTROLS=4096;
  const rawCount=queue.length;
  let groups,rawToGroup,cellSize=0;
  for(let level=0;level<20;level++){
    cellSize=rawCount<=MAX_CONTROLS?0:
      radius*Math.sqrt(Math.PI/MAX_CONTROLS)*1.10*Math.pow(1.55,level);
    const parent=new Int32Array(nodes.length); parent.fill(-1);
    const rank=new Uint8Array(nodes.length);
    const bx=new Int32Array(nodes.length),by=new Int32Array(nodes.length),bz=new Int32Array(nodes.length);
    const find=id=>{
      while(parent[id]!==id){
        parent[id]=parent[parent[id]];
        id=parent[id];
      }
      return id;
    };
    const unite=(a,b)=>{
      let x=find(a),y=find(b);
      if(x===y)return;
      if(rank[x]<rank[y]){const t=x;x=y;y=t;}
      parent[y]=x;
      if(rank[x]===rank[y])rank[x]++;
    };
    for(let i=0;i<queue.length;i++){
      if((i%2048)===0)yield;
      const id=queue[i],p=nodes[id].pos;
      parent[id]=id;
      if(cellSize){
        bx[id]=Math.round((p.x-origin.x)/cellSize);
        by[id]=Math.round((p.y-origin.y)/cellSize);
        bz[id]=Math.round((p.z-origin.z)/cellSize);
      }
    }
    if(cellSize){
      for(let k=0;k<queue.length;k++){
        if((k%1024)===0)yield;
        const id=queue[k],node=nodes[id];
        for(const [other,len] of node.neighbors){
          if(other<=id||!reachable[other])continue;
          const sameCell=bx[id]===bx[other]&&by[id]===by[other]&&bz[id]===bz[other];
          if(!sameCell)continue;
          // Only merge across actual triangle edges or verified zero-cost
          // stitched mesh boundaries. Never merge by coordinates alone.
          if(node.part===nodes[other].part||len===0)unite(id,other);
        }
      }
    }
    const rootIds=new Map();
    groups=[];
    rawToGroup=new Int32Array(nodes.length);rawToGroup.fill(-1);
    for(let k=0;k<queue.length;k++){
      if((k%2048)===0)yield;
      const id=queue[k],root=find(id);
      let g=rootIds.get(root);
      if(g===undefined){
        g=groups.length;
        rootIds.set(root,g);
        groups.push({pos:new THREE.Vector3(),count:0,neighbors:new Map(),distance:Infinity});
      }
      rawToGroup[id]=g;
      groups[g].pos.add(nodes[id].pos);
      groups[g].count++;
    }
    if(groups.length<=MAX_CONTROLS)break;
  }
  for(const g of groups)g.pos.divideScalar(g.count);
  const groupLink=(a,b,cost)=>{
    if(a===b)return;
    const g=groups[a].neighbors,h=groups[b].neighbors;
    if(cost<(g.get(b)??Infinity))g.set(b,cost);
    if(cost<(h.get(a)??Infinity))h.set(a,cost);
  };
  for(let k=0;k<queue.length;k++){
    if((k%1024)===0)yield;
    const id=queue[k],ga=rawToGroup[id];
    for(const [other,len] of nodes[id].neighbors){
      if(other<=id||!reachable[other])continue;
      const gb=rawToGroup[other];
      if(ga===gb)continue;
      // Travel between coarse patch centroids; coincident stitched edges
      // have zero cost, so both sides of a seam deform continuously.
      const cost=len===0?0:groups[ga].pos.distanceTo(groups[gb].pos);
      groupLink(ga,gb,cost);
    }
  }
  // Dijkstra on the bounded control graph, not on all source vertices.
  const heap=[];
  const push=(id,dist)=>{
    let i=heap.length;heap.push({id,dist});
    while(i){const p=(i-1)>>1;if(heap[p].dist<=dist)break;heap[i]=heap[p];i=p;}
    heap[i]={id,dist};
  };
  const pop=()=>{
    const root=heap[0],last=heap.pop();
    if(heap.length){
      let i=0;
      while(true){
        const l=i*2+1,r=l+1;
        if(l>=heap.length)break;
        const child=r<heap.length&&heap[r].dist<heap[l].dist?r:l;
        if(last.dist<=heap[child].dist)break;
        heap[i]=heap[child];i=child;
      }
      heap[i]=last;
    }
    return root;
  };
  for(const rawId of new Set(startIds)){
    const id=rawToGroup[rawId];
    if(id<0)continue;
    const d=nodes[rawId].pos.distanceTo(origin);
    if(d<groups[id].distance){groups[id].distance=d;push(id,d);}
  }
  let heapSteps=0;
  while(heap.length){
    if((++heapSteps%512)===0)yield;
    const top=pop(),g=groups[top.id];
    if(top.dist>g.distance+1e-7)continue;
    if(top.dist>radius)break;
    for(const [other,len] of g.neighbors){
      const d=top.dist+len;
      if(d<radius&&d<groups[other].distance){
        groups[other].distance=d;push(other,d);
      }
    }
  }
  let affected=0;
  for(const part of parts){
    const kept=[];
    let count=0;
    for(const item of part.selected){
      if((++count%1024)===0)yield;
      const nodeId=part.surfaceIds.get(item.i);
      const gid=nodeId===undefined?-1:rawToGroup[nodeId];
      if(gid<0)continue;
      const g=groups[gid];
      if(!Number.isFinite(g.distance))continue;
      // Project the fine vertex's position relative to its coarse control.
      // A continuous correction removes flat/blocky boundaries without
      // letting nearby but disconnected surfaces influence one another.
      const radial=nodes[nodeId].pos.distanceTo(origin)-g.pos.distanceTo(origin);
      const correction=cellSize?
        THREE.MathUtils.clamp(radial,-cellSize*1.8,cellSize*1.8):0;
      const d=Math.max(0,g.distance+correction)/radius;
      if(d>=1)continue;
      const t=THREE.MathUtils.clamp((d-.38)/.62,0,1);
      const smooth=t*t*t*(t*(t*6-15)+10);
      item.weight=1-smooth;
      if(item.weight>.0001)kept.push(item);
    }
    part.selected=kept;
    affected+=kept.length;
    delete part.surfaceIds;
  }
  parts.controlGroups=groups.length;
  parts.controlCellSize=cellSize;
  parts.rawControlNodes=rawCount;
  parts.verticesPerControl=affected/Math.max(1,groups.length);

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
    if((++k%8)===0)yield;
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
function markWeightUpdateRanges(attribute,oldIndices,newItems,total){
  if(typeof attribute.clearUpdateRanges!=='function' ||
     typeof attribute.addUpdateRange!=='function'){
    attribute.needsUpdate=true;
    return;
  }
  attribute.clearUpdateRanges();
  const bucketSize=256,changed=new Set();
  for(const i of oldIndices)changed.add(Math.floor(i/bucketSize));
  for(const item of newItems)changed.add(Math.floor(item.i/bucketSize));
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

export class ElasticPull {
  constructor(canvas,camera,controls,getModel,notify){
    this.canvas=canvas;this.camera=camera;this.controls=controls;
    this.getModel=getModel;this.notify=notify;
    this.enabled=false;this.dragging=false;this.pointerId=null;
    this.preparing=false;this.preparation=null;
    this.radiusRatio=.38;this.strength=1;
    this.parts=[];this.delta=new THREE.Vector3();this.target=new THREE.Vector3();
    this.velocity=new THREE.Vector3();this.raycaster=new THREE.Raycaster();
    this.ndc=new THREE.Vector2();this.start=new THREE.Vector3();this.plane=new THREE.Plane();
    this.brushRadius=1;this.affected=0;this.controlGroups=0;this.controlCellSize=0;this.rawControlNodes=0;this.verticesPerControl=0;this.sweep=null;this.sweeps=0;
    this.preparationFrames=0;
    // Keep shader variants per mesh so repeated grabs do not recompile GPU
    // programs. disposeModel() releases them when a model is removed.
    this.gpuMaterials=new WeakMap();
    this.activeModel=null;
    this.indexCache=new WeakMap();
    this.poseIndexCache=new WeakMap();
    this.poseIndexBuilds=0;
    this.patchCache=null;
    this.patchCacheHits=0;
    this.indexBuilder=null;
    this.warmupFrames=0;
    this.hitReady=false;
    this.lastPointer=null;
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
    model.traverse(mesh=>{
      const entry=this.gpuMaterials.get(mesh);
      if(!entry)return;
      for(const material of entry.copies)material.dispose();
      if(entry.geometry)entry.geometry.dispose();
      this.gpuMaterials.delete(mesh);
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
  }
  *buildIndex(model){
    const meshes=[];
    model.traverse(mesh=>{
      if(isIndexableSurface(mesh)&&mesh.visible&&mesh.geometry?.getAttribute('position')){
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
      for(let start=0;start<faces;start+=384){
        const end=Math.min(start+384,faces);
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
      if(mesh.isMesh&&mesh.visible&&mesh.geometry?.getAttribute('position'))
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
      if(geometry.boundingSphere&&!mesh.isSkinnedMesh){
        const sphere=geometry.boundingSphere.clone().applyMatrix4(mesh.matrixWorld);
        if(!worldRay.intersectsSphere(sphere))continue;
      }
      const inverse=mesh.matrixWorld.clone().invert();
      const ray=worldRay.clone().applyMatrix4(inverse);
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
      const sides=Array.isArray(mesh.material)?mesh.material:[mesh.material];
      const material=sides.find(Boolean);
      const side=material?.side??THREE.FrontSide;
      for(const [from,to] of ranges){
        for(let face=from;face<to;face++){
          if((++tested%256)===0)yield;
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
    const hit=yield* this.pickSurface(model,ray);
    if(!hit){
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
    if(this.lastPointer)this.updateTarget(this.lastPointer);
    return yield* this.prepare(model,hit);
  }
  updateTarget(e){
    if(!this.hitReady)return;
    const ray=this.pointerRay(e);
    if(!ray)return;
    const p=ray.intersectPlane(this.plane,new THREE.Vector3());
    if(!p)return;
    this.target.copy(p).sub(this.start).multiplyScalar(this.strength);
    const limit=this.brushRadius*.24;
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
  setRadius(value){this.radiusRatio=Math.max(.08,Math.min(.80,Number(value)||.38));}
  setStrength(value){this.strength=Math.max(.25,Math.min(2,Number(value)||1));}
  isActive(){return this.dragging||this.preparing||this.parts.length>0;}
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
    model.updateMatrixWorld(true);
    const ray=this.raycaster.ray.clone();
    this.dragging=true;this.pointerId=e.pointerId;
    this.hitReady=false;
    this.lastPointer={clientX:e.clientX,clientY:e.clientY};
    this.target.set(0,0,0);this.delta.set(0,0,0);this.velocity.set(0,0,0);
    this.preparing=true;
    this.preparationFrames=0;
    this.preparation=this.pickAndPrepare(model,ray);
    try{this.canvas.setPointerCapture?.(e.pointerId);}catch(_){}
    this.advancePreparation(1.5);
  }
  lookupPatch(model,hit,radius){
    const cache=this.patchCache;
    if(!cache||cache.model!==model||cache.hitMesh!==hit.object)return null;
    if(Math.abs(cache.radius-radius)>radius*.02)return null;
    if(cache.origin.distanceToSquared(hit.point)>(radius*.025)**2)return null;
    if(cache.hitNormal.dot(hit.face.normal)<.99)return null;
    // A cache hit requires identical source meshes, geometry versions,
    // visibility and transforms. Never reuse skin/morph-dependent patches.
    for(const state of cache.sceneState){
      const mesh=state.mesh;
      if(mesh.geometry!==state.geometry||mesh.visible!==state.visible||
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
        matrix:mesh.matrixWorld.clone(),visible:mesh.visible,
        version:mesh.geometry.getAttribute('position')?.version});
    });
    if(dynamic){this.patchCache=null;return;}
    this.patchCache={model,origin:hit.point.clone(),radius,
      hitMesh:hit.object,hitNormal:hit.face.normal.clone(),sceneState,
      affected:this.affected,controlGroups:this.controlGroups,
      controlCellSize:this.controlCellSize,rawControlNodes:this.rawControlNodes,
      verticesPerControl:this.verticesPerControl,
      parts:this.parts.map(p=>({mesh:p.mesh,originalGeometry:p.originalGeometry,
        selected:p.selected,oldFrustumCulled:p.oldFrustumCulled}))};
  }
  *prepare(model,hit){
    const radius=this.brushRadius,rSq=radius*radius;
    const hitNormal=hit.face.normal.clone().transformDirection(
      new THREE.Matrix4().extractRotation(hit.object.matrixWorld)).normalize();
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
    model.traverse(mesh=>{if(mesh.isMesh&&mesh.visible&&mesh.geometry?.attributes?.position)meshes.push(mesh);});
    for(const mesh of meshes){
      if(!this.enabled||!this.dragging)return false;
      const source=mesh.geometry,position=source.getAttribute('position');
      // Bounding boxes can be expensive for large skinned meshes. Use cached
      // bounding spheres where available; skip full geometry bounds recomputation.
      if(source.boundingSphere){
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
            if((face%512)===0)yield;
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
      for(const i of iterator){
        if((++checked%768)===0)yield;
        mesh.getVertexPosition(i,v);
        test.copy(v).applyMatrix4(mesh.matrixWorld).sub(this.start);
        const dsq=test.lengthSq();
        if(dsq>=rSq||test.dot(hitNormal)<-radius*.45)continue;
        if(normal){
          n.fromBufferAttribute(normal,i).applyMatrix3(normalMat).normalize();
          if(n.dot(hitNormal)<-.35)continue;
        }
        selected.push({i,weight:1});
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
    // Build adjacency from the candidate zone only, walking triangles in
    // chunks; the old 320,000-vertex and 45,000-selection hard stops are gone.
    const connected=yield* buildSurfacePatch(this.parts,hit,this.start,radius);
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
    for(const part of this.parts){
      const source=part.originalGeometry;
      const sourcePosition=source.getAttribute('position');
      // Large patches are driven by GPU vertex displacement. Original
      // geometry buffers are not modified, and the CPU spring updates only
      // a vec3 uniform rather than all the vertex positions each frame.
      if(part.selected.length>=3000 && supportsGpuPull(part.mesh)){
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
        markWeightUpdateRanges(cached.attribute,cached.weightedIndices,
          part.selected,sourcePosition.count);
        let cleared=0;
        for(const id of cached.weightedIndices){
          cached.weight[id]=0;
          if((++cleared%4096)===0)yield;
        }
        cached.weightedIndices.length=0;
        let n=0;
        for(const item of part.selected){
          if((++n%4096)===0)yield;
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
      if(sourcePosition.isInterleavedBufferAttribute){
        const packed=new Float32Array(sourcePosition.count*3);
        for(let i=0;i<sourcePosition.count;i++){
          if((i%2048)===0)yield;
          packed[i*3]=sourcePosition.getX(i);
          packed[i*3+1]=sourcePosition.getY(i);
          packed[i*3+2]=sourcePosition.getZ(i);
        }
        original=packed;
        working=new THREE.BufferAttribute(packed.slice(),3);
      }else{
        original=sourcePosition.array;
        working=sourcePosition.clone();
      }
      const geometry=editableGeometry(source,working);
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
    return true;
  }
  advancePreparation(budgetMs=3.5){
    if(!this.preparing||!this.preparation)return;
    if(++this.preparationFrames===18){
      this.notify('고밀도 표면을 나누어 계산하고 있습니다. 잡은 손가락을 유지하세요.',2200);
    }
    const start=performance.now();
    let count=0;
    try{
      while(this.preparation&&count++<128){
        const result=this.preparation.next();
        if(result.done){
          this.preparation=null;this.preparing=false;
          if(!result.value)this.cleanup();
          return;
        }
        if(performance.now()-start>=budgetMs)return;
      }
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
    try{this.canvas.releasePointerCapture?.(e.pointerId);}catch(_){}
    this.release();
  }
  release(){
    this.dragging=false;this.pointerId=null;
    this.target.set(0,0,0);
    if(this.preparing){
      // A short tap may finish before dense geometry preparation. Cancel the
      // unneeded work instead of continuing expensive scanning off-screen.
      this.abort();
    }
  }
  update(dt){
    if(this.indexBuilder&&!this.isActive()&&++this.warmupFrames>18){
      this.advanceIndex(1.2);
    }
    if(this.preparing){
      this.advancePreparation(3.5);
      if(this.preparing)return;
    }
    if(!this.parts.length)return;
    const step=Math.max(.001,Math.min(.05,dt||.016));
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
        if(part.workingGeometry.getAttribute('normal')&&part.working.count<30000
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
    this.preparation=null;this.preparing=false;this.sweep=null;this.appliedDelta=null;
    this.hitReady=false;this.lastPointer=null;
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
    if(this.pointerId!==null){
      try{this.canvas.releasePointerCapture?.(this.pointerId);}catch(_){}
    }
    this.cleanup();
  }
}

const _tmpDir=new THREE.Vector3();
const _spring=new THREE.Vector3();
const _axisX=new THREE.Vector3(1,0,0);
const _axisY=new THREE.Vector3(0,1,0);
const _axisZ=new THREE.Vector3(0,0,1);
