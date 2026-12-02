// Temporary elastic surface pulling: the source model is never overwritten.
// Influence is based on world-space proximity, spanning nearby mesh objects.
// This is a visual inspection tool, not a soft-body physical simulation.
import * as THREE from 'three';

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
  setRadius(value){this.radiusRatio=Math.max(.08,Math.min(.65,Number(value)||.38));}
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
    const box=new THREE.Box3().setFromObject(model);
    this.brushRadius=Math.max(box.getSize(new THREE.Vector3()).length()*.5*this.radiusRatio,1e-5);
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
      scanned+=pos.count;
      if(scanned>320000)return;
      const meshBox=new THREE.Box3().setFromObject(mesh);
      if(meshBox.distanceToPoint(this.start)>radius)return;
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
      this.notify(scanned>320000?'정점이 너무 많은 모델입니다. 탄성 변형을 건너뜁니다.':'변형할 표면 영역을 찾지 못했습니다.');
      return;
    }
    this.affected=candidates;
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
