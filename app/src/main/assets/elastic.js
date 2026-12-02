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
    totalTriangles+=faceCount;
    for(let f=0;f<faceCount;f++){
      if((f % 2048)===0)yield;
      const a=index?index.getX(f*3):f*3;
      const b=index?index.getX(f*3+1):f*3+1;
      const c=index?index.getX(f*3+2):f*3+2;
      const ids=[nodeByIndex.get(a),nodeByIndex.get(b),nodeByIndex.get(c)];
      // An edge may cross the outer brush boundary; the nodes outside the
      // working set are treated as fixed anchors during deformation.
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
  // Min-heap Dijkstra from the three vertices of the ray-hit face.
  const startPart=parts.find(p=>p.mesh===hit.object);
  if(!startPart)return 0;
  const startIds=[hit.face.a,hit.face.b,hit.face.c]
    .map(i=>startPart.surfaceIds.get(i)).filter(i=>i!==undefined);
  if(startIds.length===0)return 0;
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
  for(const id of new Set(startIds)){
    const dist=nodes[id].pos.distanceTo(origin);
    if(dist<nodes[id].distance){nodes[id].distance=dist;push(id,dist);}
  }
  let heapSteps=0;
  while(heap.length){
    if((++heapSteps % 1024)===0)yield;
    const top=pop(),node=nodes[top.id];
    if(top.dist>node.distance+1e-7)continue;
    if(top.dist>radius)break;
    for(const [other,length] of node.neighbors){
      const d=top.dist+length;
      if(d<radius && d<nodes[other].distance){
        nodes[other].distance=d;push(other,d);
      }
    }
  }
  let affected=0;
  for(const part of parts){
    const kept=[];
    let count=0;
    for(const item of part.selected){
      if((++count % 1024)===0)yield;
      const nodeId=part.surfaceIds.get(item.i);
      const d=nodeId===undefined?Infinity:nodes[nodeId].distance/radius;
      if(d>=1)continue;
      const t=Math.max(0,Math.min(1,(d-.38)/.62));
      const smooth=t*t*t*(t*(t*6-15)+10);
      item.weight=1-smooth;
      if(item.weight>.0001)kept.push(item);
    }
    part.selected=kept;
    affected+=kept.length;
    delete part.surfaceIds;
  }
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

export class ElasticPull {
  constructor(canvas,camera,controls,getModel,notify){
    this.canvas=canvas;this.camera=camera;this.controls=controls;
    this.getModel=getModel;this.notify=notify;
    this.enabled=false;this.dragging=false;this.pointerId=null;
    this.radiusRatio=0.38;this.strength=1;
    this.parts=[];this.delta=new THREE.Vector3();this.target=new THREE.Vector3();
    this.velocity=new THREE.Vector3();this.raycaster=new THREE.Raycaster();
    this.ndc=new THREE.Vector2();
    this.start=new THREE.Vector3();this.plane=new THREE.Plane();
    this.brushRadius=1;this.affected=0;
    for(const event of ['pointerdown','pointermove','pointerup','pointercancel']){
      const fn=event==='pointerdown'?this.press.bind(this):event==='pointermove'?this.move.bind(this):this.end.bind(this);
      canvas.addEventListener(event,fn,true); // Capture before OrbitControls.
    }
  }
  setEnabled(value){
    this.enabled=!!value;
    if(!this.enabled && this.dragging) this.release();
  }
  setRadius(value){this.radiusRatio=Math.max(.08,Math.min(.80,Number(value)||.38));}
  setStrength(value){this.strength=Math.max(.25,Math.min(2,Number(value)||1));}
  isActive(){return this.dragging || this.parts.length>0;}
  stopEvent(e){e.preventDefault();e.stopImmediatePropagation();}
  pointerRay(e){
    const r=this.canvas.getBoundingClientRect();
    if(!r.width||!r.height)return null;
    this.ndc.set((e.clientX-r.left)/r.width*2-1,1-(e.clientY-r.top)/r.height*2);
    this.raycaster.setFromCamera(this.ndc,this.camera);
    return this.raycaster.ray;
  }
  press(e){
    if(!this.enabled || !e.isPrimary || this.dragging || this.parts.length || e.button!==0)return;
    const model=this.getModel();
    if(!model || !this.pointerRay(e))return;
    model.updateMatrixWorld(true);
    const hits=this.raycaster.intersectObject(model,true);
    const hit=hits.find(h=>h.object?.isMesh && h.object.visible && h.face);
    if(!hit)return; // Missed the model: keep ordinary orbit controls.
    this.stopEvent(e);
    // Finger-sized screen-space brush. Unlike whole-model percentages, its
    // size stays local even when a full-body character is imported.
    this.camera.getWorldDirection(_tmpDir);
    const depth=Math.max(.0001,hit.point.clone().sub(this.camera.position).dot(_tmpDir));
    const screenH=Math.max(1,this.canvas.getBoundingClientRect().height);
    const fov=this.camera.isPerspectiveCamera?THREE.MathUtils.degToRad(this.camera.fov):Math.PI/3;
    const worldPerPx=this.camera.isOrthographicCamera?(this.camera.top-this.camera.bottom)/screenH:2*depth*Math.tan(fov/2)/screenH;
    this.brushRadius=Math.max(worldPerPx*65*(this.radiusRatio/.38),1e-7);
    this.start.copy(hit.point);
    // All dragging happens on a camera-facing plane through the surface hit.
    this.camera.getWorldDirection(_tmpDir);
    this.plane.setFromNormalAndCoplanarPoint(_tmpDir,this.start);
    const hitNormal=hit.face.normal.clone().transformDirection(
      new THREE.Matrix4().extractRotation(hit.object.matrixWorld)).normalize();
    const radius=this.brushRadius, rSq=radius*radius;
    let scanned=0, candidates=0;
    this.parts=[];

    model.traverse(mesh=>{
      if(!mesh.isMesh||!mesh.visible||!mesh.geometry?.attributes?.position)return;
      const geo=mesh.geometry,pos=geo.getAttribute('position');
      const meshBox=new THREE.Box3().setFromObject(mesh);
      if(meshBox.distanceToPoint(this.start)>radius)return;
      scanned+=pos.count;
      if(scanned>320000)return;
      const invWorld3=new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert();
      const selected=[];
      const normal=geo.getAttribute('normal');
      const normalMat=new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
      const test=new THREE.Vector3(), v=new THREE.Vector3(), n=new THREE.Vector3();
      const skin=mesh.isSkinnedMesh && typeof mesh.applyBoneTransform==='function';
      for(let i=0;i<pos.count;i++){
        // getVertexPosition includes the current morph and skin pose if available.
        mesh.getVertexPosition(i,v);
        test.copy(v).applyMatrix4(mesh.matrixWorld).sub(this.start);
        const dsq=test.lengthSq();
        if(dsq>=rSq)continue;
        if(test.dot(hitNormal)<-radius*.45)continue; // Don't pull through the back.
        if(normal){
          n.fromBufferAttribute(normal,i).applyMatrix3(normalMat).normalize();
          if(n.dot(hitNormal)<-.35)continue;
        }
        const d=Math.sqrt(dsq)/radius;
        // A rounded, broad contact patch instead of a pointed tent peak:
        // the central 42% of the patch moves as a *coherent area*.
        // Only its outer annulus is stretched; quintic smootherstep
        // keeps both the contact/core and rim slopes continuous.
        const contactRadius=0.42;
        const edge=Math.max(0,Math.min(1,(d-contactRadius)/(1-contactRadius)));
        const smooth=edge*edge*edge*(edge*(edge*6-15)+10);
        const weight=1-smooth;
        if(weight<.0001)continue;
        selected.push({i,weight});
      }
      if(selected.length===0)return;
      candidates+=selected.length;
      const originalGeometry=mesh.geometry;
      const workingGeometry=originalGeometry.clone();
      mesh.geometry=workingGeometry;
      const original=workingGeometry.attributes.position.array.slice();
      const working=workingGeometry.attributes.position;
      const part={mesh,originalGeometry,workingGeometry,original,working,selected,
        invWorld3,skin,oldFrustumCulled:mesh.frustumCulled};
      // Precompute the inverse linear skinning map for each selected vertex
      // so an on-screen displacement also works on multi-mesh rigged models.
      if(skin){
        const base=new THREE.Vector3(),p=new THREE.Vector3(),q=new THREE.Vector3();
        const mx=new THREE.Matrix3();
        const worldLinear=new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld);
        for(const item of selected){
          base.fromBufferAttribute(working,item.i);
          const a=mesh.applyBoneTransform(item.i,base.clone());
          const bx=mesh.applyBoneTransform(item.i,base.clone().add(_axisX)).sub(a);
          const by=mesh.applyBoneTransform(item.i,base.clone().add(_axisY)).sub(a);
          const bz=mesh.applyBoneTransform(item.i,base.clone().add(_axisZ)).sub(a);
          mx.set(bx.x,by.x,bz.x,bx.y,by.y,bz.y,bx.z,by.z,bz.z);
          mx.premultiply(worldLinear);
          if(Math.abs(mx.determinant())>1e-10)item.inverse=mx.clone().invert();
          else item.inverse=invWorld3;
        }
      }
      mesh.frustumCulled=false;
      this.parts.push(part);
    });
    if(scanned>320000 || candidates>45000 || candidates===0){
      this.cleanup();
      this.notify(scanned>320000?'정점이 너무 많은 모델입니다. 탄성 변형을 건너뜁니다.':'변형할 표면 영역을 찾지 못했습니다. 확대하거나 당기는 범위를 넓혀보세요.');
      return;
    }
    const connected=buildSurfacePatch(this.parts,hit,this.start,this.brushRadius);
    for(const part of [...this.parts]){
      if(part.selected.length)continue;
      part.mesh.geometry=part.originalGeometry;
      part.mesh.frustumCulled=part.oldFrustumCulled;
      part.workingGeometry.dispose();
    }
    this.parts=this.parts.filter(part=>part.selected.length);
    if(!connected){
      this.cleanup();
      this.notify('인접한 표면을 찾지 못했습니다. 확대하거나 범위를 넓혀보세요.');
      return;
    }
    this.affected=connected;
    this.dragging=true;this.pointerId=e.pointerId;
    this.target.set(0,0,0);this.delta.set(0,0,0);this.velocity.set(0,0,0);
    try{this.canvas.setPointerCapture(e.pointerId);}catch(_){}
  }
  move(e){
    if(!this.dragging||e.pointerId!==this.pointerId)return;
    this.stopEvent(e);
    const ray=this.pointerRay(e);
    if(!ray)return;
    const p=ray.intersectPlane(this.plane,new THREE.Vector3());
    if(!p)return;
    // A smooth contact plateau still has a finite deformation gradient at its rim.
    // With smootherstep over 58% of the radius, max |dw/dr| = 1.875/(.58R).
    // Restrict tangential pull to 0.24R (gradient < 0.78), avoiding the
    // triangle foldovers reproducible with the old 0.72R cap.
    // Strength changes the response to the finger, not the safe travel limit.
    this.target.copy(p).sub(this.start).multiplyScalar(this.strength);
    const limit=this.brushRadius*.24;
    if(this.target.length()>limit)this.target.setLength(limit);
  }
  end(e){
    if(!this.dragging||e.pointerId!==this.pointerId)return;
    this.stopEvent(e);
    try{this.canvas.releasePointerCapture(e.pointerId);}catch(_){}
    this.release();
  }
  release(){
    this.dragging=false;this.pointerId=null;this.target.set(0,0,0);
  }
  update(dt){
    if(!this.parts.length)return;
    const step=Math.max(.001,Math.min(.05,dt||.016));
    // Damped spring: a little inertia while dragging; release returns to zero.
    this.velocity.addScaledVector(_spring.copy(this.target).sub(this.delta),110*step);
    this.velocity.multiplyScalar(Math.exp(-16*step));
    this.delta.addScaledVector(this.velocity,step);
    if(!this.dragging && this.delta.length()<this.brushRadius*.0004
      && this.velocity.length()<this.brushRadius*.006){
      this.cleanup();return;
    }
    for(const part of this.parts){
      const arr=part.working.array;
      const original=part.original;
      const local=part.deltaLocal||new THREE.Vector3();
      part.deltaLocal=local;
      if(!part.skin)local.copy(this.delta).applyMatrix3(part.invWorld3);
      for(const item of part.selected){
        const index=item.i*3, weight=item.weight;
        if(part.skin)local.copy(this.delta).applyMatrix3(item.inverse);
        arr[index]=original[index]+local.x*weight;
        arr[index+1]=original[index+1]+local.y*weight;
        arr[index+2]=original[index+2]+local.z*weight;
      }
      part.working.needsUpdate=true;
      // Recompute normals for indexed AND nonindexed surfaces: GLB/OBJ files
      // frequently split vertices along UV/material seams.
      if(part.workingGeometry.getAttribute('normal'))part.workingGeometry.computeVertexNormals();
      part.workingGeometry.computeBoundingSphere();
    }
  }
  cleanup(){
    for(const p of this.parts){
      p.mesh.geometry=p.originalGeometry;
      p.mesh.frustumCulled=p.oldFrustumCulled;
      p.workingGeometry.dispose();
    }
    this.parts=[];this.affected=0;
    this.delta.set(0,0,0);this.target.set(0,0,0);this.velocity.set(0,0,0);
    this.dragging=false;this.pointerId=null;
  }
  abort(){
    if(this.pointerId!==null){
      try{this.canvas.releasePointerCapture(this.pointerId);}catch(_){}
    }
    this.cleanup();
  }
}
const _tmpDir=new THREE.Vector3();
const _spring=new THREE.Vector3();
const _axisX=new THREE.Vector3(1,0,0);
const _axisY=new THREE.Vector3(0,1,0);
const _axisZ=new THREE.Vector3(0,0,1);
